import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { rmSync, mkdtempSync } from "node:fs";
import { it, expect, afterEach, beforeEach } from "vitest";

import { CandidateState } from "../src/enums.js";
import { CandidateStore } from "../src/store/index.js";

import type { DigestPost } from "../src/schemas/digestPostSchema.js";

let dir: string;
let path: string;
let store: CandidateStore;
const day = "2026-12-19";
const next = "2026-12-20";
function batch(prefix = "a") {
  const sources = [1, 2, 3, 4, 5].map((i) => ({
    url: `https://example.com/${prefix}${i}`,
    headline: `Title ${i}`,
  }));
  const ids = sources.map(({ url, headline }) => {
    const id = store.insertCollected({
      url,
      title: headline,
      dedupKey: url,
      imageUrl: null,
      imageUrls: [],
      snippet: "sample",
      feedTitle: "Feed",
      publishedAt: null,
    })!;
    store.queueForDigest(id);
    return id;
  });
  const selected = [sources[4]!, sources[0]!, sources[2]!];
  const post: DigestPost = {
    title: "Daily",
    intro: "Summary",
    sections: { hot: selected.slice(0, 1), news: [], materials: [], cases: selected.slice(1) },
  };
  return { ids, post, selected };
}
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "digest-issues-"));
  path = join(dir, "test.db");
  store = new CandidateStore(path);
});
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

it("persists only confirmed entries in reading order and keeps history after pruning", () => {
  const { ids, post, selected } = batch();
  const issues = store.digestIssues;
  const id = issues.begin(day, ids, post)!;
  expect(issues.open()).toEqual([]);
  expect(issues.recent()).toEqual([]);
  expect(issues.confirm(id, "blog")).toBe(true);
  expect(issues.reject(id)).toBe(false);
  expect(issues.uncertain(id)).toBe(false);
  expect(issues.recent()).toEqual(selected);
  expect(store.get(ids[1]!)?.state).toBe(CandidateState.Skipped);
  expect(store.isPublishedUrl("https://example.com/a2")).toBe(false);
  expect(store.isPublishedUrl("https://example.com/a5")).toBe(true);
  const db = new Database(path);
  db.exec("UPDATE candidates SET updated_at=datetime('now','-91 days')");
  db.close();
  expect(store.pruneOld(90)).toBe(5);
  expect(issues.recent()).toEqual(selected);
});

it("protects disjoint claims for the same day and leaves partial claims untouched", () => {
  const a = batch();
  const b = batch("b");
  const issues = store.digestIssues;
  const id = issues.begin(day, a.ids, a.post)!;
  expect(issues.begin(day, b.ids, b.post)).toBeNull();
  expect(issues.begin(next, [...b.ids, a.ids[0]!], b.post)).toBeNull();
  store.requeueDigestBatch(a.ids);
  expect(store.get(a.ids[0]!)?.state).toBe(CandidateState.Publishing);
  expect(store.listDigestQueue()).toHaveLength(5);
  expect(issues.reject(id)).toBe(true);
  expect(issues.begin(day, b.ids, b.post)).not.toBeNull();
});

it("recovers a lost response as a single issue and guards against old item buttons", () => {
  const { ids, post } = batch();
  const id = store.digestIssues.begin(day, ids, post)!;
  store.close();
  store = new CandidateStore(path);
  const issues = store.digestIssues;
  expect(issues.open()).toEqual([{ id, ids, post, day }]);
  expect(issues.blocked(day)).toBe(true);
  for (const candidate of ids) {
    expect(issues.contains(candidate)).toBe(true);
    expect(store.claimForPublishing(candidate)).toBe(false);
    expect(store.skipCandidate(candidate)).toBe(false);
  }
  expect(issues.reject(id)).toBe(true);
  expect(store.listDigestQueue()).toHaveLength(5);
  expect(issues.confirm(id, "stale")).toBe(false);
  expect(issues.blocked(day)).toBe(false);
  expect(issues.begin(day, ids, post)).not.toBeNull();
});

it("does not roll the date back on late confirmation or reassign a published post", () => {
  const a = batch();
  const b = batch("b");
  const issues = store.digestIssues;
  const id = issues.begin(day, a.ids, a.post)!;
  expect(issues.uncertain(id)).toBe(true);
  expect(issues.confirm(issues.begin(next, b.ids, b.post)!, "new")).toBe(true);
  expect(() => issues.confirm(id, "new")).toThrow();
  expect(issues.open()).toHaveLength(1);
  expect(issues.confirm(id, "old")).toBe(true);
  expect(store.getDigestLastDate()).toBe(next);
  expect(issues.blocked(day)).toBe(true);
  expect(issues.open()).toHaveLength(0);
});

it("rolls back a failed local commit after a successful POST and honors legacy day", () => {
  const { ids, post } = batch();
  store.setDigestLastDate(day);
  const issues = store.digestIssues;
  expect(issues.begin(day, ids, post)).toBeNull();
  const id = issues.begin(next, ids, post)!;
  const db = new Database(path);
  db.exec(
    "CREATE TRIGGER fail_date BEFORE UPDATE ON settings BEGIN SELECT RAISE(ABORT,'date write failed'); END",
  );
  db.close();
  expect(() => issues.confirm(id, "post")).toThrow("date write failed");
  expect(issues.blocked(next)).toBe(true);
  expect(issues.recent()).toEqual([]);
  expect(store.get(ids[0]!)?.state).toBe(CandidateState.Publishing);
  expect(issues.uncertain(id, "post")).toBe(true);
  expect(issues.reject(id)).toBe(false);
  expect(issues.confirm(id, "wrong")).toBe(false);
  expect(issues.open()[0]?.receipt).toBe("post");
  expect(store.get(ids[0]!)?.state).toBe(CandidateState.NeedsVerification);
});
