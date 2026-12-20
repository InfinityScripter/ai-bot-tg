import { CandidateState } from "../enums.js";
import { GateFailure } from "../llm/qualityGate.js";
import { isFollowUp } from "../llm/releaseIdentity.js";
import {
  announcementKey,
  candidateReleaseKey,
  RELEASE_LOOKBACK_DAYS,
} from "../store/candidateQueries.js";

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

/** Automatic publication is serial. No awaits between this check and the publishing claim. */
export function assertNewRelease(store: CandidateStore, candidate: Candidate): void {
  if (store.getRelease(candidate)?.noModel)
    throw new ReleaseToNewsError("В статье нет конкретной модели, это не релиз");
  if (isFollowUp(candidate.sourceTitle ?? ""))
    throw new ReleaseToNewsError("Самостоятельный тест или обновление модели");
  const key = candidateReleaseKey(candidate);
  if (!key) throw new GateFailure("Не удалось определить версию модели. Проверьте релиз вручную.");
  const match = store
    .listRecentReleases(RELEASE_LOOKBACK_DAYS)
    .find((other) => other.id !== candidate.id && candidateReleaseKey(other) === key);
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
  const known = new Set(store.listRecentReleases(RELEASE_LOOKBACK_DAYS).map(candidateReleaseKey));
  for (const entry of recent) known.add(announcementKey(entry.headline));
  return ({ candidate }: { candidate: Candidate }) => {
    const title = candidate.sourceTitle ?? "";
    const key = announcementKey(title);
    if (!key) return true;
    if (known.has(key)) return false;
    known.add(key);
    return true;
  };
}
