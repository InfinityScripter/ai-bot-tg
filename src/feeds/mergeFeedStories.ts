import { canonicalizeStoryUrl } from "../utils.js";
import { toStorySource } from "../store/storySources.js";
import { feedItemFromCandidate } from "../store/feedItemFromCandidate.js";
import { storyLinksOf, isSocialSourceUrl } from "../socialSources/storyLinks.js";

import type { FeedItem } from "../types.js";
import type { CandidateStore } from "../store/index.js";

function storyKeysOf(item: FeedItem): string[] {
  const links = storyLinksOf(item);
  const primary = storyLinksOf({ url: item.url, snippet: "" })[0];
  return links.filter((link) => link !== primary).length <= 1 ? links : primary ? [primary] : [];
}

/**
 * Join explicit coverage before spending on classification. Roundups linking
 * several materials are indexed by their own URL only; shared site navigation
 * and a whole repository cannot silently collapse unrelated announcements.
 */
export function mergeFeedStories(items: FeedItem[], store: CandidateStore): FeedItem[] {
  const known = new Map<string, { item: FeedItem; id?: number }>();
  function index(target: { item: FeedItem; id?: number }) {
    const keys = storyKeysOf(target.item);
    for (const source of target.item.relatedSources ?? [])
      keys.push(...storyLinksOf({ url: source.url, snippet: "" }));
    for (const key of keys) if (!known.has(key)) known.set(key, target);
  }
  for (const candidate of store.listRecentStories())
    index({
      id: candidate.id,
      item: feedItemFromCandidate(candidate),
    });
  const output: FeedItem[] = [];
  // Prefer the original article over a social permalink within this batch.
  const ordered = [...items].sort(
    (a, b) => Number(isSocialSourceUrl(a.url)) - Number(isSocialSourceUrl(b.url)),
  );
  for (const item of ordered) {
    if (store.isSeen(item.dedupKey)) continue;
    const keys = storyKeysOf(item);
    const matches = [
      ...new Set(
        keys
          .map((key) => known.get(key))
          .filter(
            (target) =>
              target &&
              ((keys.includes(canonicalizeStoryUrl(item.url)) &&
                canonicalizeStoryUrl(item.url) === canonicalizeStoryUrl(target.item.url)) ||
                isSocialSourceUrl(item.url) ||
                isSocialSourceUrl(target.item.url) ||
                target.item.relatedSources?.some((source) => isSocialSourceUrl(source.url))),
          ),
      ),
    ];
    const target = matches.length === 1 ? matches[0] : undefined;
    if (target) {
      if (target.id !== undefined) store.mergeStorySource(target.id, item);
      // A fresh announcement may link to an older model card. The joined
      // batch stays fresh without changing the original article or stored age.
      if (
        item.publishedAt !== null &&
        (target.item.publishedAt === null || item.publishedAt > target.item.publishedAt)
      )
        target.item.publishedAt = item.publishedAt;
      const sources = target.item.relatedSources ?? [];
      for (const source of [toStorySource(item), ...(item.relatedSources ?? [])]) {
        if (
          source.dedupKey !== target.item.dedupKey &&
          !sources.some((other) => other.dedupKey === source.dedupKey)
        )
          sources.push(source);
      }
      target.item.relatedSources = sources;
      index(target);
      continue;
    }
    const targetItem = { ...item, relatedSources: [...(item.relatedSources ?? [])] };
    output.push(targetItem);
    index({ item: targetItem });
  }
  return output;
}
