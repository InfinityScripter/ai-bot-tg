import { extractTrialLinks } from "../socialSources/extractTrialLinks.js";

import type { FeedItem, Candidate } from "../types.js";

/** Primary material for rewriting and story matching; metadata never changes its text. */
export function feedItemFromCandidate(candidate: Candidate): FeedItem {
  let imageUrls: string[] = [];
  if (candidate.imageUrls) {
    try {
      const parsed = JSON.parse(candidate.imageUrls) as unknown;
      if (Array.isArray(parsed))
        imageUrls = parsed.filter((u): u is string => typeof u === "string");
    } catch {
      /* corrupt JSON — fall back to [] */
    }
  }
  return {
    dedupKey: candidate.dedupKey,
    url: candidate.sourceUrl,
    title: candidate.sourceTitle ?? "",
    snippet: candidate.snippet ?? "",
    externalUrls: [
      ...new Set([
        ...(candidate.externalUrls ?? []),
        ...extractTrialLinks(candidate.sourceHtml ?? ""),
      ]),
    ],
    relatedSources: candidate.relatedSources ?? [],
    ...(candidate.sourceHtml === null ? {} : { html: candidate.sourceHtml }),
    feedTitle: candidate.feedTitle ?? "",
    imageUrl: candidate.imageUrl,
    imageUrls,
    publishedAt: candidate.publishedAt ?? null,
    kind: candidate.kind,
  };
}
