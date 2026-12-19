import { tmpdir } from "node:os";
import { join } from "node:path";
import { it, expect } from "vitest";
import Database from "better-sqlite3";
import { rmSync, mkdtempSync } from "node:fs";

import { CandidateStore } from "../src/store/index.js";

import type { FeedItem, StorySource } from "../src/types.js";

const primary: FeedItem = {
  dedupKey: "article:one",
  url: "https://vendor.example/blog/one",
  title: "Agent guide",
  snippet: "Original",
  feedTitle: "Engineering",
  imageUrl: null,
  imageUrls: [],
  publishedAt: Date.now(),
  externalUrls: ["https://arxiv.org/abs/2601.12345"],
};
const secondary: StorySource = {
  dedupKey: "x:42",
  url: "https://x.com/ollama/status/42",
  title: "More details",
  snippet: "Extra detail",
  feedTitle: "X · @ollama",
  externalUrls: [primary.url],
};

it("persists the primary links, secondary evidence and aliases across restart and pruning", () => {
  const dir = mkdtempSync(join(tmpdir(), "social-story-"));
  const path = join(dir, "ledger.db");
  let store = new CandidateStore(path);
  try {
    const id = store.insertCollected({ ...primary, relatedSources: [secondary] }, true)!;
    store.setPublished(id, "post-1");
    store.close();
    store = new CandidateStore(path);
    expect(store.get(id)!.externalUrls).toEqual(primary.externalUrls);
    expect(store.get(id)!.relatedSources).toEqual([secondary]);
    expect(store.isSeen(secondary.dedupKey)).toBe(true);
    const db = new Database(path);
    db.prepare("UPDATE candidates SET updated_at = datetime('now', '-2 days') WHERE id = ?").run(
      id,
    );
    db.close();
    const timestamp = store.get(id)!.updatedAt;
    store.mergeStorySource(id, {
      ...primary,
      ...secondary,
      imageUrl: null,
      imageUrls: [],
      publishedAt: Date.now(),
    });
    expect(store.get(id)!.updatedAt).toBe(timestamp);
    expect(store.pruneOld(1)).toBe(1);
    expect(store.isSeen(primary.dedupKey)).toBe(true);
    expect(store.isSeen(secondary.dedupKey)).toBe(true);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("rolls back source attachment when writing its seen alias fails", () => {
  const dir = mkdtempSync(join(tmpdir(), "social-rollback-"));
  const path = join(dir, "ledger.db");
  const store = new CandidateStore(path);
  try {
    const id = store.insertCollected(primary, true)!;
    const db = new Database(path);
    db.exec(
      "CREATE TRIGGER reject_alias BEFORE INSERT ON seen_keys BEGIN SELECT RAISE(ABORT, 'reject alias'); END",
    );
    db.close();
    expect(() =>
      store.mergeStorySource(id, {
        ...primary,
        ...secondary,
        imageUrl: null,
        imageUrls: [],
        publishedAt: Date.now(),
      }),
    ).toThrow("reject alias");
    expect(store.get(id)!.relatedSources).toEqual([]);
    expect(store.isSeen(secondary.dedupKey)).toBe(false);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
