import { extractTrialLinks } from "./extractTrialLinks.js";
import { decodeEntityRefs } from "../feeds/ingestArticle.js";
import { isRedditUrl, mentionPublisher } from "./storyLinks.js";
import { truncate, stripHtml, canonicalizeStoryUrl } from "../utils.js";
import { visibleText, sanitizeTelegramHtml } from "../feeds/telegramHtml.js";
import { HnStorySchema, HnStoriesSchema } from "../schemas/hnMentionsSchema.js";

import type { RedditMention } from "./types.js";
import type { rssParser } from "../feeds/parseFeed.js";

// Use the original Atom ID across publishers, slugs and individual comment links.
// Never follow an embedded link. The timestamp is the date of the public mention.
function mention(
  url: string,
  title: string,
  {
    publishedAt,
    publisher,
    issueUrl,
    body = "",
    externalUrls = [],
  }: {
    publishedAt: number;
    publisher: string;
    issueUrl: string;
    body?: string;
    externalUrls?: string[];
  },
): RedditMention[] {
  const match =
    /^https:\/\/(?:(?:www|old)\.)?reddit\.com\/r\/([a-z0-9_]{2,21})\/comments\/([a-z0-9]{3,15})(?:\/[a-z0-9_%~-]*){0,2}\/?(?:[?#][^\s]*)?$/i.exec(
      url,
    );
  if (!match || !title.trim() || !Number.isFinite(publishedAt)) return [];
  const community = match[1]!;
  const id = match[2]!.toLowerCase();
  return [
    {
      community,
      dedupKey: `t3_${id}`,
      url: `https://www.reddit.com/r/${community}/comments/${id}/`,
      title: truncate(title, 180),
      snippet: truncate(
        `[Ссылка на обсуждение из ${publisher}. Дата относится к обзору.] ${body || title}`,
        1500,
      ),
      feedTitle: `r/${community} · ${publisher}`,
      publishedAt,
      imageUrl: null,
      imageUrls: [],
      externalUrls: [issueUrl, ...externalUrls],
    },
  ];
}

export function newsletterMentions(
  feed: Awaited<ReturnType<typeof rssParser.parseString>>,
  publisher: string,
) {
  const mentions: RedditMention[] = [];
  for (const entry of feed.items) {
    const issueUrl = canonicalizeStoryUrl(entry.link ?? "");
    if (mentionPublisher(issueUrl) !== publisher) continue;
    const publishedAt = Date.parse(entry.isoDate || entry.pubDate || "");
    if (!Number.isFinite(publishedAt)) continue;
    const html = entry.contentEncoded || entry.content || "";
    if (typeof html !== "string") continue;
    const context = { publishedAt, publisher, issueUrl };
    // Keep an editorial description and its primary links only when the same
    // paragraph refers to exactly one discussion. Never attach a whole roundup.
    // The Daily Claude places its blurb in the immediately following sibling.
    // Join only that marker; a later card or general intro stays separate.
    const cards =
      publisher === "The Daily Claude"
        ? html.replace(/<\/div>\s*<div\b[^<>]*\sclass=["']dc-muted["'][^<>]*>/gi, " ")
        : html;
    for (const block of cards.split(/<\/?(?:p|li|div|tr|hr|h[1-6])\b[^<>]*>/gi)) {
      if (!/reddit\.com\/r\//i.test(block)) continue;
      const clean = sanitizeTelegramHtml(block);
      const links = [...clean.matchAll(/<a href="([^"]+)">([\s\S]*?)<\/a>/g)].filter((m) =>
        /reddit\.com\/r\//i.test(m[1]!),
      );
      const description =
        links.length === 1
          ? {
              body: decodeEntityRefs(stripHtml(clean)).replace(/\(Activity: [\d,]+\):?\s*/gi, ""),
              externalUrls: extractTrialLinks(clean).filter(
                (u) => !isRedditUrl(u) && !mentionPublisher(u),
              ),
            }
          : {};
      for (const link of links) {
        const title = visibleText(link[2]!).replace(/\s+/g, " ").trim();
        mentions.push(
          ...mention(decodeEntityRefs(link[1]!), title, { ...context, ...description }),
        );
      }
    }
  }
  return mentions;
}

export function hackerNewsMentions(raw: string) {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error("Hacker News вернул некорректный JSON");
  }
  const batch = HnStoriesSchema.safeParse(data);
  if (!batch.success) throw new Error("Не распознана выдача Hacker News");
  return batch.data.hits.flatMap((hit) => {
    const row = HnStorySchema.safeParse(hit);
    return row.success
      ? mention(row.data.url, decodeEntityRefs(stripHtml(row.data.title)), {
          publishedAt: row.data.created_at_i * 1000,
          publisher: "Hacker News",
          issueUrl: `https://news.ycombinator.com/item?id=${row.data.objectID}`,
        })
      : [];
  });
}
