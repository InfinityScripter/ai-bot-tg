import { CONFIG } from "../config.js";
import { TrialSourceKind } from "./types.js";
import { mapLimited } from "../mapLimited.js";
import { fetchTrialSource } from "./fetchTrialSource.js";
import { createRedditReader } from "./readRedditMentions.js";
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
  readMentions = createRedditReader(15_000).readMentions,
) {
  const warnings = new Set<string>();
  async function read(source: TrialSource): Promise<TrialResult> {
    const xThreads = CONFIG.DIGEST_X_THREADS === "on";
    const key = `${xThreads}:${source.id}:${source.url}`;
    const previous = cache.get(key);
    if (previous && now >= previous.at && now - previous.at < COOLDOWN_MS) return previous.result;
    const result = await fetchTrialSource(source, {
      now,
      xThreads,
      readMentions,
      since: now - WINDOW_MS,
      limit: 50,
      timeoutMs: 15_000,
    });
    cache.set(key, { at: now, result });
    for (const warning of result.warnings ?? []) {
      const prefix = source.kind === TrialSourceKind.Reddit ? "reddit" : source.id;
      warnings.add(`[social-sources] ${prefix}: ${warning}`);
    }
    if (result.error) console.warn(`[social-sources] ${source.id}: ${result.error}`);
    else {
      const note = source.kind === TrialSourceKind.Reddit ? " (упоминания в обзорах)" : "";
      console.log(
        `[social-sources] ${source.id}: ${result.items.length}/${result.readCount}${note}`,
      );
    }
    return result;
  }
  const x = sources.filter((source) => source.kind === TrialSourceKind.X);
  const reddit = sources.filter((source) => source.kind === TrialSourceKind.Reddit);
  const [xResults, redditResults] = await Promise.all([
    mapLimited(x, 3, read),
    Promise.all(reddit.map(read)),
  ]);
  for (const warning of warnings) console.warn(warning);
  return [...xResults, ...redditResults].flatMap(({ items }) =>
    items.filter(
      (item) =>
        item.publishedAt !== null && item.publishedAt >= now - WINDOW_MS && item.publishedAt <= now,
    ),
  );
}
