import type Database from "better-sqlite3";

import { mapRow } from "./candidateSchema.js";
import { markSeenKeys } from "./candidateMutations.js";
import { CandidateKind, CandidateState } from "../enums.js";

import type { CandidateRow } from "./types.js";
import type { FeedItem, StorySource } from "../types.js";

/** Pending news and published stories; unpublished channel drafts remain independent. */
export function listRecentStories(db: Database.Database, days = 14) {
  const rows = db
    .prepare(
      `SELECT * FROM candidates WHERE updated_at >= datetime('now', ?)
    AND state != ? AND (kind != ? OR state = ?) AND dedup_key NOT LIKE 'manual:%'
    AND dedup_key NOT LIKE 'whenreset:%' ORDER BY id DESC`,
    )
    .all(
      `-${days} days`,
      CandidateState.Skipped,
      CandidateKind.Channel,
      CandidateState.Published,
    ) as CandidateRow[];
  return rows.map(mapRow);
}

/** The secondary text is bounded; the exact links and its original attribution survive. */
export function toStorySource(item: FeedItem): StorySource {
  return {
    dedupKey: item.dedupKey,
    url: item.url,
    title: item.title,
    feedTitle: item.feedTitle,
    snippet: item.snippet.slice(0, 2000),
    externalUrls: item.externalUrls ?? [],
  };
}

export function mergeStorySource(db: Database.Database, id: number, item: FeedItem): void {
  db.transaction(() => {
    const row = db.prepare("SELECT * FROM candidates WHERE id = ?").get(id) as
      | CandidateRow
      | undefined;
    if (!row) throw new Error("Тема для дополнительного источника не найдена");
    const candidate = mapRow(row);
    const sources = candidate.relatedSources ?? [];
    for (const source of [toStorySource(item), ...(item.relatedSources ?? [])]) {
      if (
        source.dedupKey !== candidate.dedupKey &&
        !sources.some((other) => other.dedupKey === source.dedupKey)
      )
        sources.push(source);
    }
    // Never reset a queue's age or touch a published/approved rewrite.
    db.prepare("UPDATE candidates SET related_sources = ? WHERE id = ?").run(
      JSON.stringify(sources),
      id,
    );
    markSeenKeys(
      db,
      sources.map((source) => source.dedupKey),
    );
  })();
}
