import { logMemory } from "../logMemory.js";
import { mapLimited } from "../mapLimited.js";
import { resolveFeeds } from "./defaultFeeds.js";
import { fetchOgImage } from "./scrapeOgImage.js";
import { mapFeed, parseFeedUrl } from "./parseFeed.js";
import { fetchSocialSources } from "../socialSources/fetchSocialSources.js";

import type { FeedItem } from "../types.js";

export async function fetchAllFeeds(
  feeds?: string[],
  deferredImages?: Set<string>,
): Promise<FeedItem[]> {
  const social = feeds === undefined ? fetchSocialSources() : Promise.resolve([]);
  const urls = feeds ?? resolveFeeds();
  const started = Date.now();
  logMemory("rss-start", { feeds: urls.length });
  const groups = await mapLimited(urls, 4, async (url) => {
    try {
      return mapFeed(await parseFeedUrl(url));
    } catch (error) {
      console.warn(`[feeds] failed to parse ${url}: ${String(error)}`);
      return [];
    }
  });
  const items = groups.flat();
  logMemory("rss-parsed", { items: items.length, elapsedMs: Date.now() - started });
  if (deferredImages) {
    for (const item of items) if (!item.imageUrl) deferredImages.add(item.dedupKey);
  } else {
    await loadFeedImages(items);
  }
  return [...items, ...(await social)];
}

/** Keys survive story merging, which copies the original RSS item. */
export async function loadFeedImages(items: FeedItem[], pending?: Set<string>) {
  const started = Date.now();
  const missing = items.filter(
    (item) => !item.imageUrl && (!pending || pending.has(item.dedupKey)),
  );
  await mapLimited(missing, 4, async (item) => {
    item.imageUrl = await fetchOgImage(item.url);
  });
  logMemory("rss-images", {
    selected: items.length,
    lookups: missing.length,
    elapsedMs: Date.now() - started,
  });
}
