import { readTrialUrl } from "./readTrialUrl.js";
import { rssParser } from "../feeds/parseFeed.js";
import { LATENT_SPACE_FEED_URL } from "../feeds/defaultFeedUrls.js";
import { newsletterMentions, hackerNewsMentions } from "./redditMentions.js";

import type { RedditMention, RedditSnapshot } from "./types.js";

const DAILY_CLAUDE = "https://buttondown.com/thedailyclaude/rss";
const HN_STORIES =
  "https://hn.algolia.com/api/v1/search_by_date?query=reddit.com&tags=story&restrictSearchableAttributes=url&hitsPerPage=100";

/** One lazy snapshot per run. Share the Latent Space request with ordinary RSS
 * and keep the raw newsletters out of the social cache. */
export function createRedditReader(timeoutMs: number) {
  async function newsletter(url: string) {
    const xml = await readTrialUrl(url, timeoutMs, "error");
    try {
      return await rssParser.parseString(xml);
    } catch {
      throw new Error("Не удалось прочитать RSS обзора");
    }
  }
  let latent: ReturnType<typeof newsletter> | undefined;
  function readLatent() {
    latent ??= newsletter(LATENT_SPACE_FEED_URL);
    return latent;
  }
  let batch: Promise<RedditSnapshot> | undefined;
  async function collect(): Promise<RedditSnapshot> {
    const providers = [
      {
        name: "Latent Space",
        load: async () => newsletterMentions(await readLatent(), "Latent Space"),
      },
      {
        name: "The Daily Claude",
        load: async () => newsletterMentions(await newsletter(DAILY_CLAUDE), "The Daily Claude"),
      },
      {
        name: "Hacker News",
        load: async () => hackerNewsMentions(await readTrialUrl(HN_STORIES, timeoutMs, "error")),
      },
    ];
    const results = await Promise.allSettled(providers.map((p) => p.load()));
    const warnings: string[] = [];
    const mentions = new Map<string, RedditMention>();
    for (const [index, result] of results.entries()) {
      if (result.status === "rejected" || !result.value.length) {
        const reason =
          result.status === "rejected"
            ? String(result.reason).slice(0, 120)
            : "нет ссылок на обсуждения";
        warnings.push(`${providers[index]!.name} — ${reason}`);
        continue;
      }
      for (const item of result.value) {
        // A later roundup citing an old topic must not make it fresh again.
        const old = mentions.get(item.dedupKey);
        if (!old || item.publishedAt < old.publishedAt) mentions.set(item.dedupKey, item);
      }
    }
    if (!mentions.size) throw new Error(warnings.join(", "));
    return { mentions: [...mentions.values()], warnings };
  }
  function readMentions() {
    batch ??= collect();
    return batch;
  }
  return { readLatent, readMentions };
}
