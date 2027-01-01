import { CandidateKind } from "../enums.js";
import { LINK_MEMORY_DAYS } from "../server/selectChannelPost.js";
import { blogReleaseKey, BLOG_STORY_PREFIX } from "./queueBlogStory.js";
import { headlineReleaseKey, isIndependentUpdate } from "../llm/releaseIdentity.js";
import { announcementKey, candidateReleaseKey } from "../store/candidateQueries.js";

import type { Candidate } from "../types.js";
import type { CandidateStore } from "../store/index.js";

const PREFIX = "tg-launch:";

/**
 * Channel feeds use line one as the title. A test in the body is a separate story,
 * except in our own article, which always describes its sources' tests.
 */
export function channelLaunchKey(candidate: Candidate): string | null {
  const release = blogReleaseKey(candidate);
  if (release) return PREFIX + release;
  const title = candidate.sourceTitle ?? "";
  let key: string | null;
  if (candidate.kind === CandidateKind.Release) {
    key = candidateReleaseKey(candidate);
  } else if (candidate.kind === CandidateKind.Channel) {
    key = announcementKey(title);
    const ownStory = candidate.dedupKey.startsWith(BLOG_STORY_PREFIX);
    if (!key || (!ownStory && isIndependentUpdate(candidate.snippet ?? ""))) return null;
    // Keep joint launches and first-person reports. A feature such as "and API" is not a second model.
    if (/(?:^|\s)(?:я|мы|I|we)\s/iu.test(title)) return null;
    const [first, ...others] = title.split(/\s+(?:и|and|&|\+)\s+/iu);
    if (
      others.length &&
      announcementKey(first ?? "") &&
      others.some(
        (part) =>
          headlineReleaseKey(part) ||
          /^(?:sol|astra|terra|luna|opus|sonnet|haiku|fable|flash|pro|mini|nano)\b/i.test(part),
      )
    )
      return null;
  } else return null;
  return key ? PREFIX + key : null;
}

export type LaunchCoverage = "clear" | "seen" | "pending";

export function coverageOf(store: CandidateStore, keys: string[]): LaunchCoverage {
  if (keys.some((key) => store.isSeenSince(key, LINK_MEMORY_DAYS))) return "seen";
  return keys.length && store.channelQueue.hasPendingKey(keys) ? "pending" : "clear";
}

const deliveries = new WeakMap<CandidateStore, Promise<unknown>>();

/**
 * A scheduled issue and an approved preview can run concurrently in the bot.
 * Serialize the check and delivery for launches only. A failed operation still
 * rejects to its caller, without poisoning the next independent send.
 */
export function withLaunchCheck<T>(
  store: CandidateStore,
  keys: string[],
  run: (status: LaunchCoverage) => Promise<T>,
): Promise<T> {
  const launches = keys.filter((key) => key.startsWith(PREFIX));
  if (!launches.length) return run("clear");
  const previous = deliveries.get(store) ?? Promise.resolve();
  const next = previous.then(() => run(coverageOf(store, launches)));
  deliveries.set(
    store,
    next.catch(() => undefined),
  );
  return next;
}
