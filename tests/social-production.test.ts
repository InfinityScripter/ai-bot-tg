import { it, vi, expect, afterEach } from "vitest";

import type { TrialSource, TrialOptions } from "../src/socialSources/types.js";

const read = vi.fn(async (source: TrialSource, options: TrialOptions) => ({
  source,
  elapsedMs: 1,
  readCount: 1,
  hasMore: false,
  items: [
    {
      dedupKey: source.id,
      url: source.url,
      title: "An update",
      snippet: "Text",
      feedTitle: source.id,
      imageUrl: null,
      imageUrls: [],
      externalUrls: [],
      publishedAt: options.now,
    },
  ],
}));
vi.mock("../src/socialSources/fetchTrialSource.js", () => ({
  fetchTrialSource: (...args: Parameters<typeof read>) => read(...args),
}));
const { DEFAULT_X_ACCOUNTS, DEFAULT_REDDIT_COMMUNITIES, socialSourcesFor } =
  await import("../src/socialSources/defaultSocialSources.js");
const { fetchSocialSources } = await import("../src/socialSources/fetchSocialSources.js");

afterEach(() => {
  read.mockClear();
});

it("enables exactly the agreed accounts and communities, with no XDA or duplicate LocalLLaMA", () => {
  const sources = socialSourcesFor(
    DEFAULT_X_ACCOUNTS.join(","),
    DEFAULT_REDDIT_COMMUNITIES.join(","),
  );
  expect(sources.map((source) => source.id)).toEqual([
    "x/OpenAIDevs",
    "x/ollama",
    "x/vllm_project",
    "x/build",
    "x/cline",
    "reddit/ClaudeCode",
    "reddit/ClaudeAI",
    "reddit/LocalLLaMA",
  ]);
  expect(socialSourcesFor("", "")).toEqual([]);
  expect(
    socialSourcesFor("@cursor_ai,build,BUILD", "ClaudeCode,claudecode").map((s) => s.id),
  ).toEqual(["x/build", "reddit/ClaudeCode"]);
  expect(sources.some((s) => s.url.endsWith(".rss"))).toBe(false);
});

it("reuses a short-lived snapshot but fetches again after the cooldown", async () => {
  const sources = socialSourcesFor("cache_test", "");
  const now = Date.now();
  expect(await fetchSocialSources(sources, now)).toHaveLength(1);
  expect(await fetchSocialSources(sources, now + 60_000)).toHaveLength(1);
  expect(read).toHaveBeenCalledTimes(1);
  await fetchSocialSources(sources, now + 16 * 60_000);
  expect(read).toHaveBeenCalledTimes(2);
});

it("isolates and cools down a failed account while retaining healthy items", async () => {
  const sources = socialSourcesFor("down_test,healthy_test", "");
  read.mockImplementationOnce(async (source) => ({
    source,
    elapsedMs: 1,
    readCount: 0,
    hasMore: false,
    items: [],
    error: "HTTP 429",
  }));
  const now = Date.now();
  expect((await fetchSocialSources(sources, now)).map((item) => item.dedupKey)).toEqual([
    "x/healthy_test",
  ]);
  await fetchSocialSources(sources, now + 60_000);
  expect(read).toHaveBeenCalledTimes(2);
});

it("waits for one X account before requesting the next while reading Reddit independently", async () => {
  const sources = socialSourcesFor("queue_first,queue_second,queue_third", "queue_reddit");
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  read.mockImplementationOnce(async (source) => {
    await gate;
    return { source, elapsedMs: 1, readCount: 0, hasMore: false, items: [] };
  });
  const result = fetchSocialSources(sources, Date.now());
  const started = read.mock.calls.map(([source]) => source.id);
  release();
  await result;
  expect(started).toEqual(["x/queue_first", "reddit/queue_reddit"]);
  expect(read.mock.calls.map(([source]) => source.id)).toEqual([
    "x/queue_first",
    "reddit/queue_reddit",
    "x/queue_second",
    "x/queue_third",
  ]);
});
