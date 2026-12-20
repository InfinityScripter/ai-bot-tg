import { truncate } from "../utils.js";
import { TrialSourceKind } from "./types.js";
import { isRedditUrl } from "./storyLinks.js";
import { readTrialUrl } from "./readTrialUrl.js";
import { fetchXTimeline } from "./fetchXTimeline.js";
import { extractTrialLinks } from "./extractTrialLinks.js";
import { mapFeed, rssParser } from "../feeds/parseFeed.js";
import { createRedditReader } from "./readRedditMentions.js";
import { parseTelegramChannel } from "../feeds/parseTelegramChannel.js";

import type { TrialRead, TrialSource, TrialResult, TrialOptions } from "./types.js";

export async function fetchTrialSource(
  source: TrialSource,
  options: TrialOptions,
): Promise<TrialResult> {
  const started = Date.now();
  try {
    let read: TrialRead;
    if (source.kind === TrialSourceKind.X) {
      read = await fetchXTimeline(source, options);
    } else if (source.kind === TrialSourceKind.Reddit) {
      const community = source.handle?.toLowerCase();
      if (!community || !/^[a-z0-9_]{2,21}$/.test(community))
        throw new Error("Некорректное сообщество Reddit");
      const readMentions =
        options.readMentions ?? createRedditReader(options.timeoutMs).readMentions;
      const { mentions, warnings } = await readMentions();
      const items = mentions.filter((item) => item.community.toLowerCase() === community);
      read = { items, readCount: items.length, hasMore: true, warnings };
    } else {
      if (isRedditUrl(source.url)) throw new Error("Reddit закрыл RSS");
      const raw = await readTrialUrl(source.url, options.timeoutMs);
      if (source.kind === TrialSourceKind.Telegram) {
        const posts = parseTelegramChannel(raw);
        if (!posts.length) throw new Error("На странице не распознаны посты Telegram");
        read = {
          readCount: posts.length,
          hasMore: true,
          items: posts.map((post) => ({
            dedupKey: post.url,
            url: post.url,
            title: truncate(post.text.replace(/\s+/g, " "), 180),
            snippet: post.text,
            feedTitle: post.channel,
            publishedAt: post.publishedAt,
            imageUrl: post.imageUrls[0] ?? null,
            imageUrls: post.imageUrls,
            externalUrls: extractTrialLinks(post.text, post.links),
          })),
        };
      } else {
        const feed = await rssParser.parseString(raw);
        read = {
          readCount: feed.items.length,
          hasMore: true,
          items: feed.items.flatMap((entry) =>
            mapFeed({ ...feed, items: [entry] }).map((item) => ({
              ...item,
              externalUrls: extractTrialLinks(
                entry.contentEncoded || entry.content || entry.contentSnippet || "",
              ),
            })),
          ),
        };
      }
    }
    const seen = new Set<string>();
    const items = read.items
      .filter((item) => {
        if (
          item.publishedAt === null ||
          !Number.isFinite(item.publishedAt) ||
          item.publishedAt < options.since ||
          item.publishedAt > options.now ||
          seen.has(item.dedupKey)
        )
          return false;
        seen.add(item.dedupKey);
        return true;
      })
      .sort((a, b) => b.publishedAt! - a.publishedAt!)
      .slice(0, options.limit);
    return { ...read, items, source, elapsedMs: Date.now() - started };
  } catch (error) {
    return {
      source,
      items: [],
      readCount: 0,
      hasMore: false,
      elapsedMs: Date.now() - started,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}
