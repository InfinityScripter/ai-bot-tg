import type Database from "better-sqlite3";

import { CandidateState } from "../enums.js";
import { markSeenKeys, setPublished } from "./candidateMutations.js";

import type { ChannelQueue } from "./channelQueue.js";

interface Reserved {
  candidate_id: number;
  fallback_position: number | null;
  link_keys: string;
}

export class ChannelRecovery {
  private readonly db: Database.Database;

  private readonly queue: ChannelQueue;

  constructor(db: Database.Database, queue: ChannelQueue) {
    this.db = db;
    this.queue = queue;
  }

  park(slot: string, messageId: number, format: "rich" | "text") {
    this.db
      .transaction(() => {
        const updated = this.db
          .prepare(
            "UPDATE channel_issues SET status='uncertain',message_id=? WHERE slot=? AND status='sending'",
          )
          .run(messageId, slot);
        if (updated.changes)
          this.db
            .prepare("INSERT INTO channel_receipts(slot,format) VALUES(?,?)")
            .run(slot, format);
      })
      .immediate();
  }

  open() {
    return this.db
      .prepare(
        `SELECT min(p.id) AS id, p.slot, i.message_id,r.format, count(*) AS total,
      count(p.fallback_position) AS fallback, group_concat(c.source_url,char(10)) AS urls
      FROM channel_pending p JOIN channel_issues i ON i.slot=p.slot
      LEFT JOIN channel_receipts r ON r.slot=i.slot JOIN candidates c ON c.id=p.candidate_id WHERE i.status='uncertain' GROUP BY p.slot`,
      )
      .all() as {
      id: number;
      slot: string;
      total: number;
      fallback: number;
      urls: string;
      message_id: number | null;
      format: "rich" | "text" | null;
    }[];
  }

  resolve(id: number, mode: "absent" | "rich" | "text", messageId?: number) {
    return this.db
      .transaction(() => {
        const issue = this.open().find((item) => item.id === id);
        if (!issue) return false;
        if (issue.format && (mode !== issue.format || messageId !== issue.message_id)) return false;
        const { slot } = issue;
        const rows = this.db
          .prepare("SELECT * FROM channel_pending WHERE slot=? ORDER BY id")
          .all(slot) as Reserved[];
        const selected =
          mode === "rich"
            ? rows
            : rows
                .filter((row) => row.fallback_position !== null)
                .sort((a, b) => a.fallback_position! - b.fallback_position!);
        if (
          mode !== "absent" &&
          (!messageId || !Number.isSafeInteger(messageId) || messageId < 1 || !selected.length)
        )
          return false;
        const restore = this.db.prepare(
          "UPDATE candidates SET state=?,error=NULL WHERE id=? AND kind='channel' AND state IN (?,?)",
        );
        for (const row of rows) {
          if (
            !restore.run(
              CandidateState.Publishing,
              row.candidate_id,
              CandidateState.NeedsVerification,
              CandidateState.Publishing,
            ).changes
          )
            throw new Error("Состав выпуска изменился.");
        }
        this.db.prepare("UPDATE channel_issues SET status='sending' WHERE slot=?").run(slot);
        const ids = rows.map((row) => row.candidate_id);
        if (mode === "absent") {
          this.queue.reject(slot, ids);
          return true;
        }
        const last = this.queue.lastSlot();
        const delivered = selected.map((row) => row.candidate_id);
        this.queue.settle(slot, messageId!, delivered, () => {
          if (last && last !== slot) this.queue.setLastSlot(last);
          this.queue.requeue(ids.filter((candidate) => !delivered.includes(candidate)));
          for (const row of selected) {
            setPublished(this.db, row.candidate_id, `tg:${messageId}`);
            markSeenKeys(this.db, JSON.parse(row.link_keys) as string[]);
          }
        });
        return true;
      })
      .immediate();
  }
}
