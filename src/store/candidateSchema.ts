/**
 * Persistence-layer constants and row mapping for the candidate store: the
 * SQLite schema, the additive migrations, the settings keys and the raw-row →
 * domain `Candidate` mapper. Kept beside CandidateStore.ts so the store class
 * stays focused on behaviour, not DDL.
 */

import type { z } from "zod";
import type Database from "better-sqlite3";

import { CandidateKind, CandidateState } from "../enums.js";
import { StoryUrlsSchema, StorySourcesSchema } from "../schemas/storySourceSchema.js";

import type { Candidate } from "../types.js";
import type { CandidateRow } from "./types.js";

export const ACTIVE_ISSUE_MEMBER = `EXISTS (
  SELECT 1 FROM digest_members m JOIN digest_issues i ON m.issue_id=i.id
  WHERE m.candidate_id=candidates.id AND i.status IN ('sending','uncertain')
  UNION ALL SELECT 1 FROM channel_pending p WHERE p.candidate_id=candidates.id
)`;

export const SCHEMA = `
  CREATE TABLE IF NOT EXISTS channel_issues (
    slot TEXT PRIMARY KEY,
    status TEXT NOT NULL CHECK(status IN ('sending','uncertain','published')),
    message_id INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS channel_receipts (
    slot TEXT PRIMARY KEY REFERENCES channel_issues(slot) ON DELETE CASCADE,
    format TEXT NOT NULL CHECK(format IN ('rich','text'))
  );
  CREATE TABLE IF NOT EXISTS channel_pending (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    slot TEXT NOT NULL REFERENCES channel_issues(slot) ON DELETE CASCADE,
    candidate_id INTEGER NOT NULL UNIQUE,
    fallback_position INTEGER,
    link_keys TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS channel_pending_slot ON channel_pending(slot);
  CREATE TABLE IF NOT EXISTS channel_members (
    slot TEXT NOT NULL REFERENCES channel_issues(slot),
    candidate_id INTEGER NOT NULL,
    dedup_key TEXT NOT NULL,
    url TEXT NOT NULL,
    position INTEGER NOT NULL,
    PRIMARY KEY(slot,candidate_id),
    UNIQUE(slot,position)
  );
  CREATE TABLE IF NOT EXISTS digest_issues (
    id INTEGER PRIMARY KEY,
    day TEXT NOT NULL,
    request_key TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('sending','uncertain','published','failed')),
    post_json TEXT NOT NULL,
    post_id TEXT UNIQUE,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE UNIQUE INDEX IF NOT EXISTS digest_active_day ON digest_issues(day) WHERE status!='failed';
  CREATE TABLE IF NOT EXISTS digest_members (
    issue_id INTEGER NOT NULL REFERENCES digest_issues(id),
    candidate_id INTEGER NOT NULL,
    dedup_key TEXT NOT NULL,
    url TEXT NOT NULL,
    position INTEGER,
    PRIMARY KEY(issue_id,candidate_id),
    UNIQUE(issue_id,position)
  );
  CREATE INDEX IF NOT EXISTS digest_candidate ON digest_members(candidate_id);
  CREATE TABLE IF NOT EXISTS candidates (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    dedup_key     TEXT UNIQUE NOT NULL,
    source_url    TEXT NOT NULL,
    source_title  TEXT,
    feed_title    TEXT,
    image_url     TEXT,
    snippet       TEXT,
    image_urls    TEXT,
    source_html   TEXT,
    kind          TEXT NOT NULL DEFAULT 'news',
    auto_publish  INTEGER NOT NULL DEFAULT 0,
    state         TEXT NOT NULL,
    rewrite_json  TEXT,
    tg_message_id INTEGER,
    blog_post_id  TEXT,
    error         TEXT,
    created_at    TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS settings (
    key        TEXT PRIMARY KEY,
    value      TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS seen_keys (
    dedup_key TEXT PRIMARY KEY,
    seen_at   TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS bot_reply_claims (
    chat_id INTEGER NOT NULL,
    trigger_message_id INTEGER NOT NULL,
    side TEXT NOT NULL CHECK (side IN ('hope', 'avatar')),
    PRIMARY KEY (chat_id, trigger_message_id, side)
  );
  CREATE TABLE IF NOT EXISTS bot_reply_triggers (
    chat_id INTEGER PRIMARY KEY,
    trigger_message_id INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_candidates_state ON candidates(state);
`;

// Lightweight additive migrations for pre-existing DBs (ignore if present).
// snippet + image_urls hold the RAW feed item so a rewrite can run later
// (on a /publish-time button tap), not only inline at collection.
export const MIGRATIONS = [
  `ALTER TABLE candidates ADD COLUMN image_url TEXT`,
  `ALTER TABLE candidates ADD COLUMN snippet TEXT`,
  `ALTER TABLE candidates ADD COLUMN image_urls TEXT`,
  // 'release' candidates reuse the same table + rewrite_json column, discriminated
  // by kind. NOT NULL DEFAULT 'news' back-fills every existing row in one statement
  // (SQLite-safe on ADD COLUMN); no second migration or column needed.
  `ALTER TABLE candidates ADD COLUMN kind TEXT NOT NULL DEFAULT 'news'`,
  `ALTER TABLE candidates ADD COLUMN auto_publish INTEGER NOT NULL DEFAULT 0`,
  // 1 while an automatic failure card is owed to the owner (set before the
  // card is shown, cleared once Telegram accepted it). DEFAULT 0 marks every
  // pre-existing failure as already shown, so adding the column cannot replay
  // months of old cards on the next boot.
  `ALTER TABLE candidates ADD COLUMN failure_notice_pending INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE candidates ADD COLUMN source_html TEXT`,
  // Channel digest queue (2026-10-01): the post's own publish time (ms) for the
  // 24 h age-out, and views ÷ the median of its channel page, refreshed by
  // every sweep while the post waits. News also use published_at to break ranking ties.
  `ALTER TABLE candidates ADD COLUMN published_at INTEGER`,
  `ALTER TABLE candidates ADD COLUMN view_score REAL`,
  `ALTER TABLE candidates ADD COLUMN external_urls TEXT`,
  `ALTER TABLE candidates ADD COLUMN related_sources TEXT`,
];

/**
 * Applies MIGRATIONS to an open database. ALTER ADD COLUMN throws if the column
 * already exists, which is the "already migrated" case — safe to ignore.
 */
export function applyMigrations(db: Database.Database): void {
  for (const sql of MIGRATIONS) {
    try {
      db.exec(sql);
    } catch (err) {
      if (err instanceof Error && /duplicate column name/i.test(err.message)) continue;
      throw err;
    }
  }
}
// The UNIQUE constraint on dedup_key already creates an index; state-запросы
// (listByState / countsByState / claim / prune) кроет idx_candidates_state
// из SCHEMA — CREATE INDEX IF NOT EXISTS безопасен для существующих БД.

/** The single settings row holding the active provider/model override. */
export const MODEL_OVERRIDE_KEY = "model_override";

/** The single settings row holding the runtime mock ("без LLM") override. */
export const MOCK_OVERRIDE_KEY = "mock_override";

/**
 * The settings row holding the YYYY-MM-DD (in CRON_TZ) of the last published
 * daily digest post — the idempotency guard that keeps cron + a manual
 * /digestpost from posting two digests in one day.
 */
export const DIGEST_LAST_DATE_KEY = "digest_post_last_date";

/** Narrows a stored `kind` string to the enum; anything unexpected → News. */
function toKind(value: string): CandidateKind {
  return (Object.values(CandidateKind) as string[]).includes(value)
    ? (value as CandidateKind)
    : CandidateKind.News;
}

function storyColumn<T>(raw: string | null | undefined, schema: z.ZodType<T>, empty: T): T {
  if (!raw) return empty;
  try {
    return schema.parse(JSON.parse(raw));
  } catch {
    console.warn("[store] Invalid stored story metadata; keeping the primary material");
    return empty;
  }
}

export function mapRow(row: CandidateRow): Candidate {
  return {
    id: row.id,
    dedupKey: row.dedup_key,
    sourceUrl: row.source_url,
    sourceTitle: row.source_title,
    feedTitle: row.feed_title,
    imageUrl: row.image_url,
    snippet: row.snippet,
    imageUrls: row.image_urls,
    sourceHtml: row.source_html,
    externalUrls: storyColumn(row.external_urls, StoryUrlsSchema, []),
    relatedSources: storyColumn(row.related_sources, StorySourcesSchema, []),
    kind: toKind(row.kind),
    autoPublish: row.auto_publish === 1,
    state: row.state as CandidateState,
    rewriteJson: row.rewrite_json,
    tgMessageId: row.tg_message_id,
    blogPostId: row.blog_post_id,
    error: row.error,
    publishedAt: row.published_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
