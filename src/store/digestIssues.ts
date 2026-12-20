import type Database from "better-sqlite3";

import { CandidateState } from "../enums.js";
import { getRawSetting, setRawSetting } from "./storeSettings.js";
import { isEditorialVeto, type EditorialStore } from "./editorialStore.js";
import { ACTIVE_ISSUE_MEMBER, DIGEST_LAST_DATE_KEY } from "./candidateSchema.js";
import { setState, setPublished, claimDigestBatch } from "./candidateMutations.js";
import {
  announcementKey,
  listRecentReleases,
  candidateReleaseKey,
  RELEASE_LOOKBACK_DAYS,
} from "./candidateQueries.js";

import type { DigestPost, DigestEntry } from "../schemas/digestPostSchema.js";

export function skipCandidate(db: Database.Database, id: number): boolean {
  return (
    db
      .prepare(
        `UPDATE candidates SET state=?, error=NULL, updated_at=datetime('now')
    WHERE id=? AND state IN (?,?,?,?) AND NOT ${ACTIVE_ISSUE_MEMBER}`,
      )
      .run(
        CandidateState.Skipped,
        id,
        CandidateState.Collected,
        CandidateState.PendingReview,
        CandidateState.RewriteFailed,
        CandidateState.NeedsVerification,
      ).changes === 1
  );
}

interface Issue {
  id: number;
  day: string;
  post_json: string;
  post_id: string | null;
}

function entries(post: DigestPost): DigestEntry[] {
  const { hot, news, materials, cases } = post.sections;
  return [...hot, ...news, ...materials, ...cases];
}

/** Blog only. A null position records a considered but omitted candidate.
 * The immutable post JSON keeps the exact wording even after candidate pruning. */
export class DigestIssues {
  private readonly db: Database.Database;

  constructor(db: Database.Database) {
    this.db = db;
  }

  blocked(day: string): boolean {
    return (
      getRawSetting(this.db, DIGEST_LAST_DATE_KEY) === day ||
      !!this.db.prepare("SELECT 1 FROM digest_issues WHERE day=? AND status!='failed'").get(day)
    );
  }

  contains(id: number): boolean {
    return !!this.db
      .prepare(`SELECT 1 FROM candidates WHERE id=? AND ${ACTIVE_ISSUE_MEMBER}`)
      .get(id);
  }

  begin(day: string, ids: number[], post: DigestPost, editorial?: EditorialStore): number | null {
    return this.db
      .transaction(() => {
        if (!ids.length || this.blocked(day)) return null;
        const urls = entries(post).map((e) => e.url);
        const positions = new Map(urls.map((url, i) => [url, i]));
        if (!urls.length || positions.size !== urls.length) return null;
        // A release may have been published while the owner was reviewing the draft.
        const known = new Set(
          listRecentReleases(this.db, RELEASE_LOOKBACK_DAYS).map(candidateReleaseKey),
        );
        const read = this.db.prepare(`SELECT id,source_url,dedup_key,source_title FROM candidates
        WHERE id=? AND state=? AND kind!='channel'`);
        const members = [];
        for (const id of ids) {
          const c = read.get(id, CandidateState.DigestQueued) as
            | { id: number; source_url: string; dedup_key: string; source_title: string | null }
            | undefined;
          if (!c) return null;
          const position = positions.get(c.source_url) ?? null;
          // Votes may change while the model runs or a preview waits for approval.
          if (position !== null && isEditorialVeto(editorial?.feedback(id)?.vote)) return null;
          const key = position === null ? null : announcementKey(c.source_title ?? "");
          if (key && known.has(key)) return null;
          if (key) known.add(key);
          members.push({ ...c, position });
          positions.delete(c.source_url);
        }
        if (positions.size || new Set(ids).size !== ids.length) return null;
        if (claimDigestBatch(this.db, ids) !== ids.length) throw new Error("Очередь изменилась");
        const issueId = Number(
          this.db
            .prepare(
              `INSERT INTO digest_issues(day,request_key,status,post_json)
        VALUES(?,?,'sending',?)`,
            )
            .run(day, `digest-${day}`, JSON.stringify(post)).lastInsertRowid,
        );
        const insert = this.db
          .prepare(`INSERT INTO digest_members(issue_id,candidate_id,dedup_key,url,position)
        VALUES(?,?,?,?,?)`);
        for (const row of members)
          insert.run(issueId, row.id, row.dedup_key, row.source_url, row.position);
        return issueId;
      })
      .immediate();
  }

  private members(id: number) {
    return this.db
      .prepare("SELECT candidate_id,position FROM digest_members WHERE issue_id=? ORDER BY rowid")
      .all(id) as { candidate_id: number; position: number | null }[];
  }

  open() {
    const rows = this.db
      .prepare("SELECT id,day,post_json,post_id FROM digest_issues WHERE status='uncertain'")
      .all() as Issue[];
    return rows.map(({ id, day, post_json, post_id }) => ({
      ...(post_id ? { receipt: post_id } : {}),
      id,
      day,
      post: JSON.parse(post_json) as DigestPost,
      ids: this.members(id).map((m) => m.candidate_id),
    }));
  }

  uncertain(id: number, receipt?: string): boolean {
    return this.db
      .transaction(() => {
        const result = this.db
          .prepare(
            "UPDATE digest_issues SET status='uncertain',post_id=? WHERE id=? AND status='sending'",
          )
          .run(receipt ?? null, id);
        if (!result.changes) return false;
        for (const m of this.members(id))
          setState(this.db, m.candidate_id, CandidateState.NeedsVerification);
        return true;
      })
      .immediate();
  }

  confirm(id: number, postId: string): boolean {
    if (!postId.trim()) return false;
    return this.finish(id, postId);
  }

  reject(id: number): boolean {
    return this.finish(id, null);
  }

  private finish(id: number, postId: string | null): boolean {
    return this.db
      .transaction(() => {
        const row = this.db
          .prepare(
            `UPDATE digest_issues SET status=?,post_id=? WHERE id=?
        AND status IN ('sending','uncertain') AND (post_id IS NULL OR post_id=?) RETURNING day`,
          )
          .get(postId ? "published" : "failed", postId, id, postId) as { day: string } | undefined;
        if (!row) return false;
        for (const { candidate_id: candidateId, position } of this.members(id)) {
          if (!postId) setState(this.db, candidateId, CandidateState.DigestQueued);
          else if (position === null)
            setState(this.db, candidateId, CandidateState.Skipped, "Не вошло в дайджест");
          else setPublished(this.db, candidateId, postId);
        }
        if (postId && row.day > (getRawSetting(this.db, DIGEST_LAST_DATE_KEY) ?? ""))
          setRawSetting(this.db, DIGEST_LAST_DATE_KEY, row.day);
        return true;
      })
      .immediate();
  }

  recent(): DigestEntry[] {
    const rows = this.db
      .prepare(
        `SELECT post_json FROM digest_issues
      WHERE status='published' AND created_at>=datetime('now','-3 days') ORDER BY day DESC LIMIT 3`,
      )
      .all() as Pick<Issue, "post_json">[];
    return rows.flatMap((row) => entries(JSON.parse(row.post_json) as DigestPost)).slice(0, 30);
  }
}
