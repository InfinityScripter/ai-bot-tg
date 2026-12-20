import type Database from "better-sqlite3";

import { mapRow } from "./candidateSchema.js";
import { parseReleaseBundle } from "./parseExtraction.js";
import { CandidateKind, CandidateState } from "../enums.js";
import { releaseKey, isFollowUp, headlineReleaseKey } from "../llm/releaseIdentity.js";

import type { Candidate } from "../types.js";
import type { CandidateRow } from "./types.js";

function list(db: Database.Database, sql: string, ...states: CandidateState[]): Candidate[] {
  return (db.prepare(sql).all(...states) as CandidateRow[]).map(mapRow);
}

export function listByState(db: Database.Database, state: CandidateState): Candidate[] {
  return list(db, "SELECT * FROM candidates WHERE state = ? ORDER BY id", state);
}

export function listRecoveredAutomatic(db: Database.Database): Candidate[] {
  return list(
    db,
    "SELECT * FROM candidates WHERE state = ? AND auto_publish = 1 ORDER BY id",
    CandidateState.Collected,
  );
}

/** The RSS daily-digest queue, newest first (channel posts wait for their own issue). */
export function listDigestQueue(db: Database.Database): Candidate[] {
  return list(
    db,
    "SELECT * FROM candidates WHERE state = ? AND kind != 'channel' ORDER BY id DESC",
    CandidateState.DigestQueued,
  );
}

export function listAutomaticFailures(db: Database.Database): Candidate[] {
  return list(
    db,
    `SELECT * FROM candidates
      WHERE auto_publish = 1 AND failure_notice_pending = 1 AND state IN (?, ?) ORDER BY id`,
    CandidateState.RewriteFailed,
    CandidateState.PendingReview,
  );
}

export const RELEASE_LOOKBACK_DAYS = 14;

export function announcementKey(title: string): string | null {
  return isFollowUp(title) ? null : headlineReleaseKey(title, true);
}

export function candidateReleaseKey(candidate: Candidate): string | null {
  const title = candidate.sourceTitle ?? "";
  if (candidate.kind === CandidateKind.News) return announcementKey(title);
  const card = parseReleaseBundle(candidate.rewriteJson)?.release;
  return card ? releaseKey(card) : headlineReleaseKey(title);
}

/** Count only selected digest members; a skipped or rejected launch is still eligible. */
export function listRecentReleases(db: Database.Database, days: number): Candidate[] {
  return (
    db
      .prepare(
        `SELECT * FROM candidates
          WHERE state IN (?, ?, ?) AND updated_at >= datetime('now', ?)
          AND (kind = 'release' OR (kind = 'news' AND EXISTS (
            SELECT 1 FROM digest_members m JOIN digest_issues i ON m.issue_id=i.id
            WHERE m.candidate_id=candidates.id AND m.position IS NOT NULL AND i.status!='failed'
          )))`,
      )
      .all(
        CandidateState.Published,
        CandidateState.Publishing,
        CandidateState.NeedsVerification,
        `-${days} days`,
      ) as CandidateRow[]
  )
    .map(mapRow)
    .filter(
      (c) => c.kind === CandidateKind.Release || announcementKey(c.sourceTitle ?? "") !== null,
    );
}

/** True when a published candidate's source_url is this URL (trailing slash ignored). */
export function isPublishedUrl(db: Database.Database, url: string): boolean {
  const bare = url.trim().replace(/\/+$/, "");
  const row = db
    .prepare(
      `SELECT 1 FROM candidates WHERE state = ? AND (source_url = ? OR source_url = ?) LIMIT 1`,
    )
    .get(CandidateState.Published, bare, `${bare}/`);
  return row !== undefined;
}

/** True if this key was recorded in seen_keys within the last `days` days. */
export function isSeenSince(db: Database.Database, key: string, days: number): boolean {
  const row = db
    .prepare("SELECT 1 FROM seen_keys WHERE dedup_key = ? AND seen_at >= datetime('now', ?)")
    .get(key, `-${days} days`);
  return row !== undefined;
}
