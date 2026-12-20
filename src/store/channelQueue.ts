import type Database from "better-sqlite3";

import { mapRow } from "./candidateSchema.js";
import { isSeenSince } from "./candidateQueries.js";
import { ChannelRecovery } from "./channelRecovery.js";
import { CandidateKind, CandidateState } from "../enums.js";
import { getRawSetting, setRawSetting } from "./storeSettings.js";
import { markSeenKeys, insertCollected } from "./candidateMutations.js";

import type { FeedItem } from "../types.js";
import type { QueuedPost, CandidateRow } from "./types.js";

/** The settings row with the last issue slot that went out, e.g. "2026-10-01/morning". */
const LAST_SLOT_KEY = "channel_digest_last_slot";

const placeholders = (values: (string | number)[]) => values.map(() => "?").join(", ");

/**
 * The channel digest queue: kind='channel' rows in 'digest_queued', filled by
 * the hourly sweep and drained by the twice-daily issue. Every statement
 * filters on kind, so the RSS digest's rows in the same state are never
 * touched (and the RSS digest filters channel rows out on its side).
 */
export class ChannelQueue {
  private readonly db: Database.Database;

  readonly recovery: ChannelRecovery;

  constructor(db: Database.Database) {
    this.db = db;
    this.recovery = new ChannelRecovery(db, this);
  }

  /**
   * Queues a fresh post: insertCollected's dedup (a live row or a pruned
   * seen key returns null), then digest_queued with the post's time and
   * score, in one transaction.
   */
  add(item: FeedItem, viewScore: number): number | null {
    const queue = this.db.transaction((): number | null => {
      const id = insertCollected(this.db, { ...item, kind: CandidateKind.Channel });
      if (id === null) return null;
      this.db
        .prepare(`UPDATE candidates SET state = ?, published_at = ?, view_score = ? WHERE id = ?`)
        .run(CandidateState.DigestQueued, item.publishedAt, viewScore, id);
      return id;
    });
    return queue();
  }

  /** The latest score of a queued post; false when the post is not (or no longer) queued. */
  refreshScore(dedupKey: string, viewScore: number): boolean {
    const info = this.db
      .prepare(
        `UPDATE candidates SET view_score = ?
          WHERE dedup_key = ? AND kind = 'channel' AND state = ?`,
      )
      .run(viewScore, dedupKey, CandidateState.DigestQueued);
    return info.changes === 1;
  }

  list(): QueuedPost[] {
    const rows = this.db
      .prepare(`SELECT * FROM candidates WHERE kind = 'channel' AND state = ? ORDER BY id`)
      .all(CandidateState.DigestQueued) as (CandidateRow & { view_score: number | null })[];
    return rows.map((row) => ({ candidate: mapRow(row), viewScore: row.view_score ?? 0 }));
  }

  /** Queued posts published more than `maxAgeMs` before `now` → skipped; returns how many. */
  expire(now: number, maxAgeMs: number): number {
    return this.db
      .prepare(
        `UPDATE candidates SET state = ?, updated_at = datetime('now')
          WHERE kind = 'channel' AND state = ? AND (published_at IS NULL OR published_at < ?)`,
      )
      .run(CandidateState.Skipped, CandidateState.DigestQueued, now - maxAgeMs).changes;
  }

  /** digest_queued → skipped with a reason; a row claimed or published meanwhile stays as it is. */
  skipQueued(id: number, reason: string): boolean {
    return (
      this.db
        .prepare(
          `UPDATE candidates SET state = ?, error = ?, updated_at = datetime('now')
            WHERE id = ? AND kind = 'channel' AND state = ?`,
        )
        .run(CandidateState.Skipped, reason, id, CandidateState.DigestQueued).changes === 1
    );
  }

  /**
   * digest_queued → publishing for all the given channel rows or none: if any
   * of them is not queued (a concurrent publisher holds it, or it expired),
   * nothing changes and 0 is returned. Otherwise returns ids.length.
   */
  claim(ids: number[]): number {
    if (ids.length === 0) return 0;
    const claimAll = this.db.transaction((): number => {
      const { n } = this.db
        .prepare(
          `SELECT COUNT(*) AS n FROM candidates
            WHERE kind = 'channel' AND state = ? AND id IN (${placeholders(ids)})`,
        )
        .get(CandidateState.DigestQueued, ...ids) as { n: number };
      if (n !== ids.length) return 0;
      this.db
        .prepare(
          `UPDATE candidates SET state = ?, updated_at = datetime('now')
            WHERE kind = 'channel' AND state = ? AND id IN (${placeholders(ids)})`,
        )
        .run(CandidateState.Publishing, CandidateState.DigestQueued, ...ids);
      return ids.length;
    });
    return claimAll();
  }

  /** publishing → digest_queued after a send that surely did not post (4xx, 429, 403). */
  requeue(ids: number[]): void {
    if (ids.length === 0) return;
    this.db
      .prepare(
        `UPDATE candidates SET state = ?, updated_at = datetime('now')
          WHERE kind = 'channel' AND state = ? AND id IN (${placeholders(ids)})`,
      )
      .run(CandidateState.DigestQueued, CandidateState.Publishing, ...ids);
  }

  /** A lost Telegram response must not reopen an announcement after a restart. */
  beginAnnouncement(key: string): void {
    markSeenKeys(this.db, [`sending:${key}`]);
  }

  settleAnnouncement(key: string, delivered: boolean): void {
    this.db
      .transaction(() => {
        if (delivered) markSeenKeys(this.db, [key]);
        this.db.prepare("DELETE FROM seen_keys WHERE dedup_key=?").run(`sending:${key}`);
      })
      .immediate();
  }

  /** An unresolved issue keeps its reservation. Cross-posts use the channel memory window. */
  hasPendingKey(keys: string[], days: number): boolean {
    if (keys.some((key) => isSeenSince(this.db, `sending:${key}`, days))) return true;
    return (
      this.db
        .prepare(
          `SELECT 1 FROM channel_pending p, json_each(p.link_keys) k
       WHERE k.value IN (${placeholders(keys)}) LIMIT 1`,
        )
        .get(...keys) !== undefined
    );
  }

  /** Reserve a slot before Telegram I/O. A crash must not free it for another batch. */
  reserve(slot: string, ids: number[], fallback: number[] = [], links: string[][] = []): boolean {
    return this.db
      .transaction(() => {
        if (
          !ids.length ||
          this.lastSlot() === slot ||
          this.db.prepare("SELECT 1 FROM channel_issues WHERE slot=?").get(slot)
        )
          return false;
        if (this.claim(ids) !== ids.length) return false;
        this.db.prepare("INSERT INTO channel_issues(slot,status) VALUES(?,'sending')").run(slot);
        const add = this.db.prepare(
          "INSERT INTO channel_pending(slot,candidate_id,fallback_position,link_keys) VALUES(?,?,?,?)",
        );
        ids.forEach((id, index) => {
          const position = fallback.indexOf(id);
          add.run(slot, id, position < 0 ? null : position, JSON.stringify(links[index] ?? []));
        });
        return true;
      })
      .immediate();
  }

  reject(slot: string, ids: number[]): void {
    this.db
      .transaction(() => {
        const removed = this.db
          .prepare("DELETE FROM channel_issues WHERE slot=? AND status='sending'")
          .run(slot);
        if (removed.changes) {
          this.db.prepare("DELETE FROM settings WHERE key=? AND value=?").run(LAST_SLOT_KEY, slot);
          this.requeue(ids);
        }
      })
      .immediate();
  }

  /** The synchronous callback writes candidate states and link keys in this transaction. */
  settle(slot: string, messageId: number | null, delivered: number[], record: () => void): void {
    this.db
      .transaction(() => {
        const changed = this.db
          .prepare(
            `UPDATE channel_issues SET status=?,message_id=?
        WHERE slot=? AND status='sending'`,
          )
          .run(messageId === null ? "uncertain" : "published", messageId, slot);
        if (!changed.changes) throw new Error("Потерян резерв выпуска");
        if (messageId !== null)
          this.db.prepare("DELETE FROM channel_pending WHERE slot=?").run(slot);
        this.setLastSlot(slot);
        const insert = this.db
          .prepare(`INSERT INTO channel_members(slot,candidate_id,dedup_key,url,position)
        SELECT ?,id,dedup_key,source_url,? FROM candidates WHERE id=? AND kind='channel' AND state=?`);
        delivered.forEach((id, index) => {
          if (!insert.run(slot, index, id, CandidateState.Publishing).changes)
            throw new Error("Состав выпуска изменился");
        });
        record();
      })
      .immediate();
  }

  delivered(slot: string): number[] {
    const rows = this.db
      .prepare("SELECT candidate_id FROM channel_members WHERE slot=? ORDER BY position")
      .all(slot) as { candidate_id: number }[];
    return rows.map((row) => row.candidate_id);
  }

  lastSlot(): string | null {
    return getRawSetting(this.db, LAST_SLOT_KEY);
  }

  setLastSlot(slot: string): void {
    setRawSetting(this.db, LAST_SLOT_KEY, slot);
  }
}
