import { CONFIG } from "../config.js";
import { TrialSourceKind } from "./types.js";
import { fetchTrialSource } from "./fetchTrialSource.js";
import { socialSourcesFor } from "./defaultSocialSources.js";

import type { TrialSource, TrialResult } from "./types.js";

// Daily collection and release watch share the reader. Cache failures too, so
// a rate-limited source isn't hammered by every watcher tick or manual /fetch.
const cache = new Map<string, { at: number; result: TrialResult }>();
const COOLDOWN_MS = 15 * 60_000;
const WINDOW_MS = 24 * 60 * 60_000;

export async function fetchSocialSources(
  sources: TrialSource[] = socialSourcesFor(
    CONFIG.X_SOURCE_ACCOUNTS,
    CONFIG.REDDIT_SOURCE_COMMUNITIES,
  ),
  now: number = Date.now(),
) {
  async function read(source: TrialSource): Promise<TrialResult> {
    const xThreads = CONFIG.DIGEST_X_THREADS === "on";
    const key = `${xThreads}:${source.id}:${source.url}`;
    const previous = cache.get(key);
    if (previous && now >= previous.at && now - previous.at < COOLDOWN_MS) return previous.result;
    const result = await fetchTrialSource(source, {
      now,
      xThreads,
      since: now - WINDOW_MS,
      limit: 50,
      timeoutMs: 15_000,
    });
    cache.set(key, { at: now, result });
    if (result.error) console.warn(`[social-sources] ${source.id}: ${result.error}`);
    else console.log(`[social-sources] ${source.id}: ${result.items.length}/${result.readCount}`);
    return result;
  }
  const x = sources.filter((source) => source.kind === TrialSourceKind.X);
  const reddit = sources.filter((source) => source.kind === TrialSourceKind.Reddit);
  const redditRead = async () => {
    const results: TrialResult[] = [];
    for (const source of reddit) {
      results.push(await read(source));
      if (reddit.indexOf(source) < reddit.length - 1)
        await new Promise((done) => setTimeout(done, 2000));
    }
    return results;
  };
  const [xResults, redditResults] = await Promise.all([Promise.all(x.map(read)), redditRead()]);
  return [...xResults, ...redditResults].flatMap(({ items }) =>
    items.filter(
      (item) =>
        item.publishedAt !== null && item.publishedAt >= now - WINDOW_MS && item.publishedAt <= now,
    ),
  );
}
