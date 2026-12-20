import { it, expect, afterEach } from "vitest";

import { CandidateStore } from "../src/store/index.js";
import { isReleaseItem } from "../src/llm/detectRelease.js";
import { buildDigestPost } from "../src/llm/buildDigestPost.js";
import { mergeFeedStories } from "../src/feeds/mergeFeedStories.js";
import { renderDigestMarkdown } from "../src/llm/renderDigestPost.js";

import type { FeedItem } from "../src/types.js";

const start = Date.parse("2026-12-19T21:40:32Z");
const ollama: FeedItem = {
  url: "https://x.com/ollama/status/2134403535123231102",
  dedupKey: "x:2134403535123231102",
  title: "ollama run muse-glimmer-1.5 apache 2.0 license",
  snippet: "[Доступная часть треда] ollama run muse-glimmer-1.5\n30B model for local coding",
  feedTitle: "X · @ollama",
  imageUrl: null,
  imageUrls: [],
  publishedAt: start,
  externalUrls: ["https://ollama.com/library/muse-glimmer-1.5"],
};
const vllm: FeedItem = {
  ...ollama,
  url: "https://x.com/vllm_project/status/2134434815281869118",
  dedupKey: "x:2134434815281869118",
  title: "🎉 Day-0 support for Muse Glimmer 1.5 on @vllm_project!",
  snippet: "Thanks to Meta for releasing the weights. Support for this 30B model.",
  feedTitle: "X · @vllm_project",
  publishedAt: start + 7458000,
  externalUrls: ["https://recipes.vllm.ai/meta-models/Muse-Glimmer-1.5-30B"],
};
let store: CandidateStore;
afterEach(() => store.close());

it("keeps both runtime guides for one model in the same digest item regardless of order", async () => {
  store = new CandidateStore(":memory:");
  store.setMockOverride(true);
  for (const pair of [
    [ollama, vllm],
    [vllm, ollama],
  ]) {
    const merged = mergeFeedStories(pair, store);
    expect(merged).toHaveLength(1);
    expect(merged[0]?.publishedAt).toBe(vllm.publishedAt);
    expect(merged[0]?.relatedSources).toHaveLength(1);
    expect(isReleaseItem(merged[0]!)).toBe(false);
  }
  const [story] = mergeFeedStories([ollama, vllm], store);
  const saved = store.get(store.insertCollected(story!)!)!;
  const text = renderDigestMarkdown(await buildDigestPost([saved], store));
  expect(text).toContain(ollama.url);
  expect(text).toContain(vllm.url);
  expect(text.match(/🔹/g)).toHaveLength(1);
  expect(mergeFeedStories([ollama, vllm], store)).toHaveLength(0);
});

it("joins the second guide across runs without refreshing the stored post or hiding a later update", async () => {
  store = new CandidateStore(":memory:");
  store.setMockOverride(true);
  const id = store.insertCollected(ollama)!;
  expect(mergeFeedStories([{ ...vllm, publishedAt: start + 86400001 }], store)).toHaveLength(1);
  expect(mergeFeedStories([vllm], store)).toEqual([]);
  expect(store.isSeen(vllm.dedupKey)).toBe(true);
  const saved = store.get(id)!;
  expect(saved.publishedAt).toBe(start);
  expect(saved.relatedSources?.map((s) => s.url)).toEqual([vllm.url]);
  const body = renderDigestMarkdown(await buildDigestPost([saved], store));
  expect(body).toContain(ollama.url);
  expect(body).toContain(vllm.url);
});

it("does not group unrelated news, variants, copied claims or updates on another day", () => {
  store = new CandidateStore(":memory:");
  for (const other of [
    { ...vllm, publishedAt: start + 86400001 },
    { ...vllm, publishedAt: null },
    { ...vllm, title: "Benchmark: Muse Glimmer 1.5 on vLLM" },
    { ...vllm, snippet: "30B and 7B models" },
    {
      ...vllm,
      snippet: "7B model",
      externalUrls: ["https://recipes.vllm.ai/meta-models/Muse-Glimmer-1.5-7B"],
    },
    {
      ...vllm,
      title: vllm.title.replace("1.5", "1.50"),
      externalUrls: ["https://recipes.vllm.ai/meta-models/Muse-Glimmer-1.50-30B"],
    },
    { ...vllm, url: "https://x.com/not_vllm/status/45" },
    { ...vllm, externalUrls: ["https://recipes.vllm.ai.example/meta-models/Muse-Glimmer-1.5-30B"] },
    { ...vllm, externalUrls: ["https://recipes.vllm.ai/meta-models/Muse-Glimmer-1.5-30B-AWQ"] },
  ])
    expect(mergeFeedStories([ollama, other], store)).toHaveLength(2);
});
