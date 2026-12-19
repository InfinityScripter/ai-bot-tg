import { CONFIG } from "../config.js";
import { rankCandidates } from "./editorialRanking.js";
import { readFinalists } from "../feeds/readFinalists.js";
import { filterLaunchRepeats } from "./duplicateRelease.js";
import { isEditorialVeto } from "../store/editorialStore.js";

import type { Candidate } from "../types.js";
import type { CandidateStore } from "../store/index.js";

export async function selectBatch(queue: Candidate[], store: CandidateStore) {
  if (CONFIG.DIGEST_EDITORIAL !== "on") return queue.slice(0, CONFIG.DIGEST_MAX_ITEMS);
  const recent = store.digestIssues.recent();
  const selected = rankCandidates(queue, recent)
    .map((item) => ({ ...item, vote: store.editorial.feedback(item.candidate.id)?.vote }))
    .filter((item) => !isEditorialVeto(item.vote))
    .sort(
      (a, b) =>
        Number(b.vote === "lead") - Number(a.vote === "lead") ||
        Number(b.vote === "keep") - Number(a.vote === "keep"),
    )
    .filter(filterLaunchRepeats(store, recent))
    .slice(0, Math.min(CONFIG.DIGEST_MAX_ITEMS, 15))
    .map((item) => item.candidate);
  if (selected.length < CONFIG.DIGEST_MIN_ITEMS)
    throw new Error("После редакторского отбора недостаточно материалов.");
  const hosts = CONFIG.DIGEST_ARTICLE_HOSTS.split(",")
    .map((host) => host.trim())
    .filter(Boolean);
  return hosts.length ? readFinalists(selected, hosts) : selected;
}
