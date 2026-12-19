import { resolveFeeds } from "./defaultFeeds.js";
import { fetchOgImage } from "./scrapeOgImage.js";
import { mapFeed, rssParser } from "./parseFeed.js";
import { fetchSocialSources } from "../socialSources/fetchSocialSources.js";

import type { FeedItem } from "../types.js";

/**
 * Fetches every configured feed and returns combined normalised items.
 * Each feed is isolated — a failing feed is logged and skipped.
 */
export async function fetchAllFeeds(feeds?: string[]): Promise<FeedItem[]> {
  // Explicit feed lists remain RSS-only (callers/tests asking for just those URLs).
  const social = feeds === undefined ? fetchSocialSources() : Promise.resolve([]);
  const urls = feeds ?? resolveFeeds();
  const results = await Promise.allSettled(urls.map((url) => rssParser.parseURL(url)));

  const items: FeedItem[] = [];
  results.forEach((result, idx) => {
    if (result.status === "fulfilled") {
      items.push(...mapFeed(result.value));
    } else {
      // eslint-disable-next-line no-console
      console.warn(`[feeds] failed to parse ${urls[idx]}: ${String(result.reason)}`);
    }
  });

  // og:image fallback: scrape pages that had no feed image.
  await Promise.all(
    items.map(async (item) => {
      if (item.imageUrl) return;
      item.imageUrl = await fetchOgImage(item.url);
    }),
  );

  return [...items, ...(await social)];
}
