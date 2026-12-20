import { it, expect, afterEach, beforeEach } from "vitest";

import { CandidateStore } from "../src/store/index.js";
import { CandidateKind, CandidateState } from "../src/enums.js";
import { assertNewRelease } from "../src/bot/duplicateRelease.js";

let store: CandidateStore;
beforeEach(() => {
  store = new CandidateStore(":memory:");
});
afterEach(() => store.close());

const title = "OpenAI выпустила GPT-6.3 Astra";
const day = "2026-12-19";

function insert(slug: string, headline: string, kind = CandidateKind.News) {
  const url = `https://example.com/${slug}`;
  const id = store.insertCollected({
    dedupKey: url,
    url,
    title: headline,
    snippet: "",
    feedTitle: "News",
    imageUrl: null,
    imageUrls: [],
    publishedAt: null,
    kind,
  })!;
  if (kind === CandidateKind.News) store.queueForDigest(id);
  return { id, headline, url };
}

function prepare(headline = title) {
  const news = [insert("story", headline), insert("tool", "Tool"), insert("case", "Case")];
  const omitted = insert("dropped", "Google выпустила Gemini Helium");
  const post = {
    title: "Issue",
    intro: "Intro",
    sections: { hot: [], news, cases: [], materials: [] },
  };
  const ids = [...news, omitted].map((c) => c.id);
  const release = insert("standalone", "OpenAI launches GPT-6.3 Astra", CandidateKind.Release);
  return { post, ids, release, omitted };
}

it.each(["sending", "uncertain", "published", "failed"])(
  "checks real digest members during %s",
  (status) => {
    const { post, ids, release } = prepare();
    const issue = store.digestIssues.begin(day, ids, post)!;
    if (status === "uncertain") store.digestIssues.uncertain(issue);
    if (status === "published") store.digestIssues.confirm(issue, "blog-id");
    if (status === "failed") store.digestIssues.reject(issue);
    const check = () => assertNewRelease(store, store.get(release.id)!);
    if (status === "failed") expect(check).not.toThrow();
    else if (status === "published") {
      expect(check).toThrow(/уже опубликован/);
      expect(store.get(ids[0]!)?.relatedSources?.[0]?.url).toBe(release.url);
    } else expect(check).toThrow(/сверки/);
    const dropped = insert("second", "Introducing Gemini Helium", CandidateKind.Release);
    expect(() => assertNewRelease(store, store.get(dropped.id)!)).not.toThrow();
  },
);

it("rechecks the selected model after the preview without claiming the rest of the batch", () => {
  const { post, ids, release } = prepare();
  store.setPublished(release.id, "late-post");
  expect(store.digestIssues.begin(day, ids, post)).toBeNull();
  expect(store.listDigestQueue()).toHaveLength(4);
  expect(store.digestIssues.blocked(day)).toBe(false);
  expect(store.get(ids[0]!)?.state).toBe(CandidateState.DigestQueued);
});

it("never blocks an actual release because the digest contained a benchmark", () => {
  const { post, ids, release } = prepare("Сравнили GPT-6.3 Astra с GPT-6.2");
  const issue = store.digestIssues.begin(day, ids, post)!;
  store.digestIssues.confirm(issue, "blog-id");
  expect(() => assertNewRelease(store, store.get(release.id)!)).not.toThrow();
});
