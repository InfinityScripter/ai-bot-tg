import { readCapped } from "./fetchHtml.js";
import { resolveFeeds } from "./defaultFeeds.js";
import { fetchOgImage } from "./scrapeOgImage.js";
import { mapFeed, rssParser } from "./parseFeed.js";
import { DEEPMIND_FEED_URL } from "./defaultFeedUrls.js";
import { fetchSocialSources } from "../socialSources/fetchSocialSources.js";

import type { FeedItem } from "../types.js";

// DeepMind sometimes returns gzip even for Accept-Encoding: identity. Native
// fetch decompresses it, so the byte limit applies to the actual XML.
async function readDeepMind(): Promise<FeedItem[]> {
  const response = await fetch(DEEPMIND_FEED_URL, {
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
    headers: { "User-Agent": "blog-newsbot/1.0", Accept: "application/rss+xml,application/xml" },
  });
  const type = response.headers.get("content-type") ?? "";
  if (response.status !== 200 || !/^(?:application\/(?:rss\+)?xml|text\/xml)(?:;|$)/i.test(type)) {
    await response.body?.cancel();
    throw new Error(`DeepMind RSS: HTTP ${response.status}, expected XML`);
  }
  const maxBytes = 1024 * 1024;
  const xml = await readCapped(response, maxBytes + 1);
  if (Buffer.byteLength(xml) > maxBytes) throw new Error("DeepMind RSS exceeds 1 MiB");
  return mapFeed(await rssParser.parseString(xml));
}

async function fetchFeed(url: string): Promise<FeedItem[]> {
  // Use embedded images for this archive to avoid fetching dozens of old pages every sweep.
  if (url === DEEPMIND_FEED_URL) return readDeepMind();

  const items = mapFeed(await rssParser.parseURL(url));
  await Promise.all(
    items.map(async (item) => {
      if (!item.imageUrl) item.imageUrl = await fetchOgImage(item.url);
    }),
  );
  return items;
}

/**
 * Fetches every configured feed and returns combined normalised items.
 * Each feed is isolated — a failing feed is logged and skipped.
 */
export async function fetchAllFeeds(feeds?: string[]): Promise<FeedItem[]> {
  // Explicit feed lists remain RSS-only (callers/tests asking for just those URLs).
  const social = feeds === undefined ? fetchSocialSources() : Promise.resolve([]);
  const urls = feeds ?? resolveFeeds();
  const results = await Promise.allSettled(urls.map(fetchFeed));

  const items: FeedItem[] = [];
  results.forEach((result, idx) => {
    if (result.status === "fulfilled") {
      items.push(...result.value);
    } else {
      // eslint-disable-next-line no-console
      console.warn(`[feeds] failed to parse ${urls[idx]}: ${String(result.reason)}`);
    }
  });

  return [...items, ...(await social)];
}
