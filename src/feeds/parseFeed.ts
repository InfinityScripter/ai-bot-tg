import Parser from "rss-parser";

import { collectImageUrls } from "./collectImages.js";
import { ARTICLE_BODY_CHAR_LIMIT } from "./ingestArticle.js";
import { truncate, stripHtml, dedupKeyFor } from "../utils.js";
import { extractTrialLinks } from "../socialSources/extractTrialLinks.js";

import type { RssItem } from "./types.js";
import type { FeedItem } from "../types.js";

function makeParser(signal?: AbortSignal) {
  return new Parser<Record<string, unknown>, RssItem>({
    requestOptions: { signal },
    timeout: 10_000,
    headers: { "Accept-Encoding": "identity" },
    customFields: {
      item: [
        ["content:encoded", "contentEncoded"],
        ["media:content", "mediaContent", { keepArray: true }],
        ["media:thumbnail", "mediaThumbnail", { keepArray: true }],
      ],
    },
  });
}

// Social sources supply their own XML without an HTTP request.
export const rssParser = makeParser();

// rss-parser rejects on timeout without closing the request. Abort its
// transport too, including any redirects, before reusing this worker.
export async function parseFeedUrl(url: string) {
  const controller = new AbortController();
  try {
    return await makeParser(controller.signal).parseURL(url);
  } finally {
    controller.abort();
  }
}

/** Picks the best available cover image URL from an item, or null. */
function extractImageUrl(item: Parser.Item & RssItem): string | null {
  // 1) RSS <enclosure> with an image type (or no type — many feeds omit it).
  const enc = item.enclosure;
  if (enc?.url && (!enc.type || enc.type.startsWith("image/"))) {
    return enc.url;
  }
  // 2) Media RSS <media:content> / <media:thumbnail>.
  const media = [...(item.mediaContent ?? []), ...(item.mediaThumbnail ?? [])];
  for (const node of media) {
    const url = node?.$?.url;
    if (url && (!node.$?.medium || node.$.medium === "image")) return url;
  }
  return null;
}

/** Maps a single parsed feed into normalized FeedItems, dropping unusable ones. */
export function mapFeed(feed: Parser.Output<RssItem>): FeedItem[] {
  const feedTitle = feed.title ?? "";
  const items: FeedItem[] = [];
  for (const item of feed.items) {
    const dedupKey = dedupKeyFor(item.guid, item.link);
    if (!dedupKey) continue; // no stable identifier — skip
    const title = (item.title ?? "").trim();
    if (!title) continue;
    // Prefer the full body (<content:encoded>), then plain content, then the
    // short snippet. Cap generously so the LLM sees the whole article; the mock
    // path trims its own display copy separately.
    const snippet = truncate(
      stripHtml(item.contentEncoded || item.content || item.contentSnippet || ""),
      ARTICLE_BODY_CHAR_LIMIT,
    );
    const imageUrl = extractImageUrl(item);
    // rss-parser normalizes the date to item.isoDate; fall back to pubDate.
    const dateStr = item.isoDate || item.pubDate;
    const parsed = dateStr ? Date.parse(dateStr) : NaN;
    const publishedAt = Number.isNaN(parsed) ? null : parsed;
    items.push({
      dedupKey,
      url: item.link ?? dedupKey,
      title,
      snippet,
      feedTitle,
      imageUrl,
      externalUrls: extractTrialLinks(
        item.contentEncoded || item.content || item.contentSnippet || "",
      ),
      publishedAt,
      // Cover first, then every <img> in the article body (<content:encoded>).
      imageUrls: collectImageUrls(imageUrl, item.contentEncoded || item.content || ""),
    });
  }
  return items;
}
