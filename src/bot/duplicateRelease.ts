import { CandidateState } from "../enums.js";
import { GateFailure } from "../llm/qualityGate.js";
import { releaseKey, isFollowUp, headlineReleaseKey } from "../llm/releaseIdentity.js";

import type { Candidate } from "../types.js";
import type { CandidateStore } from "../store/index.js";

/** Only original reporting can be diverted to the news queue. */
export class ReleaseToNewsError extends Error {
  constructor(
    message: string,
    readonly repeated = false,
  ) {
    super(message);
  }
}

/**
 * How far back a published release blocks a repeat. A launch is covered by
 * outlets over several days (TechCrunch, then The Verge, then Habr), well
 * inside two weeks; a genuinely new version has a different name anyway.
 */
const DUPLICATE_RELEASE_DAYS = 14;

function identity(store: CandidateStore, candidate: Candidate) {
  const release = store.getRelease(candidate)?.release;
  return release ? releaseKey(release) : headlineReleaseKey(candidate.sourceTitle ?? "");
}

/** Automatic publication is serial. No awaits between this check and the publishing claim. */
export function assertNewRelease(store: CandidateStore, candidate: Candidate): void {
  if (store.getRelease(candidate)?.noModel)
    throw new ReleaseToNewsError("В статье нет конкретной модели, это не релиз");
  if (isFollowUp(candidate.sourceTitle ?? ""))
    throw new ReleaseToNewsError("Самостоятельный тест или обновление модели");
  const key = identity(store, candidate);
  if (!key) throw new GateFailure("Не удалось определить версию модели. Проверьте релиз вручную.");
  const match = store
    .listRecentReleases(DUPLICATE_RELEASE_DAYS)
    .find((other) => other.id !== candidate.id && identity(store, other) === key);
  if (!match) return;
  if (match.state !== CandidateState.Published)
    throw new GateFailure(
      "Похожий релиз ещё отправляется или ожидает сверки. Проверьте публикацию.",
    );
  store.mergeStorySource(match.id, store.getFeedItem(candidate));
  throw new ReleaseToNewsError("Релиз уже опубликован, дополнительный источник сохранён", true);
}

/** Match explicit announcements even when the classifier routed them to the news queue. */
export function filterLaunchRepeats(store: CandidateStore, recent: { headline: string }[]) {
  const known = new Set(
    store.listRecentReleases(DUPLICATE_RELEASE_DAYS).map((c) => identity(store, c)),
  );
  for (const entry of recent) known.add(headlineReleaseKey(entry.headline, true));
  return ({ candidate }: { candidate: Candidate }) => {
    const title = candidate.sourceTitle ?? "";
    if (isFollowUp(title)) return true;
    const key = headlineReleaseKey(title, true);
    if (!key) return true;
    if (known.has(key)) return false;
    known.add(key);
    return true;
  };
}
