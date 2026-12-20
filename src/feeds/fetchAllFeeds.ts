import { logMemory } from "../logMemory.js";
import { readCapped } from "./fetchHtml.js";
import { mapLimited } from "../mapLimited.js";
import { resolveFeeds } from "./defaultFeeds.js";
import { fetchOgImage } from "./scrapeOgImage.js";
import { mapFeed, rssParser, parseFeedUrl } from "./parseFeed.js";
import { createRedditReader } from "../socialSources/readRedditMentions.js";
import { fetchSocialSources } from "../socialSources/fetchSocialSources.js";
import { isRedditUrl, isSocialSourceUrl } from "../socialSources/storyLinks.js";
import { DEEPMIND_FEED_URL, LATENT_SPACE_FEED_URL } from "./defaultFeedUrls.js";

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

export async function fetchAllFeeds(
  feeds?: string[],
  deferredImages?: Set<string>,
): Promise<FeedItem[]> {
  const { readLatent, readMentions } = createRedditReader(10_000);
  const social =
    feeds === undefined
      ? fetchSocialSources(undefined, Date.now(), readMentions)
      : Promise.resolve([]);
  const urls = feeds ?? resolveFeeds();
  const started = Date.now();
  logMemory("rss-start", { feeds: urls.length });
  const groups = await mapLimited(urls, 4, async (url) => {
    try {
      if (isRedditUrl(url)) {
        console.warn(
          "[feeds] Reddit закрыл RSS. Для ссылок на обсуждения укажите REDDIT_SOURCE_COMMUNITIES",
        );
        return [];
      }
      if (url === LATENT_SPACE_FEED_URL || url === "https://www.latent.space/feed")
        return mapFeed(await readLatent());
      if (url === DEEPMIND_FEED_URL) return await readDeepMind();
      return mapFeed(await parseFeedUrl(url));
    } catch (error) {
      console.warn(`[feeds] failed to parse ${url}: ${String(error)}`);
      return [];
    }
  });
  const items = groups.flat();
  logMemory("rss-parsed", { items: items.length, elapsedMs: Date.now() - started });
  const eligible = groups.flatMap((group, index) =>
    urls[index] === DEEPMIND_FEED_URL ? [] : group,
  );
  if (deferredImages) {
    for (const item of eligible) if (!item.imageUrl) deferredImages.add(item.dedupKey);
  } else {
    await loadFeedImages(eligible);
  }
  return [...items, ...(await social)];
}

/** Keys survive story merging, which copies the original RSS item. */
export async function loadFeedImages(items: FeedItem[], pending?: Set<string>) {
  const started = Date.now();
  const missing = items.filter(
    (item) =>
      !item.imageUrl && !isSocialSourceUrl(item.url) && (!pending || pending.has(item.dedupKey)),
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
