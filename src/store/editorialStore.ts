import type Database from "better-sqlite3";

export const votes = {
  lead: "В главное",
  keep: "Оставить",
  dull: "Скучно",
  repeat: "Повтор",
  research: "Изучить",
} as const;

export function isEditorialVeto(vote: keyof typeof votes | null | undefined): boolean {
  return vote === "dull" || vote === "repeat" || vote === "research";
}

export class EditorialStore {
  private readonly db: Database.Database;

  constructor(db: Database.Database) {
    this.db = db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS editorial_experiments(
        task TEXT NOT NULL, method TEXT NOT NULL, result TEXT NOT NULL, cost TEXT NOT NULL,
        confirmed_at TEXT DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS editorial_feedback(
        candidate_id INTEGER PRIMARY KEY, source TEXT NOT NULL, url TEXT NOT NULL,
        vote TEXT, comment TEXT, updated_at TEXT DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS editorial_metrics(
        post_id TEXT NOT NULL, source TEXT NOT NULL, hours INTEGER NOT NULL,
        views INTEGER NOT NULL, forwards INTEGER, clicks INTEGER,
        PRIMARY KEY(post_id,source,hours)
      );
    `);
  }

  recordExperiment(task: string, method: string, result: string, cost: string) {
    this.db
      .prepare("INSERT INTO editorial_experiments(task,method,result,cost) VALUES(?,?,?,?)")
      .run(task, method, result, cost);
  }

  lastExperiment() {
    return this.db
      .prepare("SELECT * FROM editorial_experiments ORDER BY rowid DESC LIMIT 1")
      .get() as { task: string; method: string; result: string; cost: string } | undefined;
  }

  update(id: number, vote: keyof typeof votes | null, comment: string | null = null) {
    return (
      this.db
        .prepare(
          `INSERT INTO editorial_feedback(candidate_id,source,url,vote,comment)
      SELECT id,coalesce(feed_title,''),source_url,?,? FROM candidates
      WHERE id=? AND kind='news' AND state='digest_queued'
      ON CONFLICT(candidate_id) DO UPDATE SET vote=coalesce(excluded.vote,vote),
        comment=coalesce(excluded.comment,comment),updated_at=CURRENT_TIMESTAMP`,
        )
        .run(vote, comment, id).changes === 1
    );
  }

  feedback(id: number) {
    return this.db
      .prepare("SELECT vote,comment FROM editorial_feedback WHERE candidate_id=?")
      .get(id) as { vote: keyof typeof votes | null; comment: string | null } | undefined;
  }

  sources() {
    return this.db
      .prepare(
        `SELECT source, count(*) AS n,
      sum(CASE WHEN vote IN ('lead','keep') THEN 1 ELSE 0 END) AS kept
      FROM editorial_feedback WHERE vote IS NOT NULL GROUP BY source ORDER BY n DESC LIMIT 10`,
      )
      .all() as { source: string; n: number; kept: number }[];
  }

  followups(day: string) {
    return this.db
      .prepare(
        `SELECT day,post_id,json_extract(post_json,'$.title') AS title
      FROM digest_issues WHERE status='published' AND day IN
      (date(?,'-7 days'),date(?,'-30 days'),date(?,'-90 days')) ORDER BY day DESC`,
      )
      .all(day, day, day) as { day: string; post_id: string; title: string }[];
  }

  measure(
    postId: string,
    source: string,
    hours: number,
    views: number,
    forwards: number | null,
    clicks: number | null,
  ) {
    if (
      !source ||
      ![1, 6, 24].includes(hours) ||
      ![views, forwards, clicks].every(
        (value) => value === null || (Number.isSafeInteger(value) && value >= 0),
      )
    )
      return false;
    return (
      this.db
        .prepare(
          `INSERT INTO editorial_metrics(post_id,source,hours,views,forwards,clicks)
      SELECT post_id,?,?,?,?,? FROM digest_issues WHERE post_id=? AND status='published'
      ON CONFLICT(post_id,source,hours) DO UPDATE SET views=excluded.views,
        forwards=excluded.forwards,clicks=excluded.clicks`,
        )
        .run(source, hours, views, forwards, clicks, postId).changes === 1
    );
  }

  metrics() {
    return this.db
      .prepare(
        `SELECT source,hours,count(*) AS n,sum(views) AS views, sum(clicks) AS clicks,
      round(1000.0*sum(forwards)/nullif(sum(CASE WHEN forwards IS NOT NULL THEN views END),0),1) AS rate
      FROM editorial_metrics GROUP BY source,hours ORDER BY n DESC LIMIT 12`,
      )
      .all() as {
      source: string;
      hours: number;
      n: number;
      views: number;
      clicks: number | null;
      rate: number | null;
    }[];
  }
}
