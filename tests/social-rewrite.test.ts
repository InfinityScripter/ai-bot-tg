import { it, vi, expect, afterEach } from "vitest";

import { CandidateStore } from "../src/store/index.js";
import { finalizeRewrite } from "../src/llm/rewriteToPost.js";
import { enrichItemBody } from "../src/feeds/fetchArticleBody.js";
import { buildRewriteUserContent, buildReleaseUserContent } from "../src/llm/prompts.js";
import { isReleaseItem, buildConfirmReleaseUserContent } from "../src/llm/detectRelease.js";

import type { FeedItem, StorySource } from "../src/types.js";

const primary: FeedItem = {
  dedupKey: "primary",
  url: "https://vendor.example/blog/model",
  title: "Qwen model card",
  snippet: "Model documentation and weights.",
  feedTitle: "Engineering",
  imageUrl: null,
  imageUrls: [],
  publishedAt: Date.now(),
};
const source: StorySource = {
  dedupKey: "x:123",
  url: "https://x.com/ollama/status/123",
  title: "Introducing the new Qwen model",
  snippet: "Only social source mentions the rollout is gradual.",
  feedTitle: "X · @ollama",
  externalUrls: [primary.url],
};
afterEach(() => vi.unstubAllGlobals());

it.each([50, 800])(
  "keeps %i characters of secondary text separate from article enrichment and passes them to rewrite/extraction",
  async (length) => {
    const fetch = vi.fn(
      async () =>
        new Response(
          `<article><p>${"A detailed primary article about the model. ".repeat(50)}</p></article>`,
          { headers: { "content-type": "text/html" } },
        ),
    );
    vi.stubGlobal("fetch", fetch);
    const store = new CandidateStore(":memory:");
    try {
      const secondary = { ...source, snippet: source.snippet + "x".repeat(length) };
      const id = store.insertCollected({ ...primary, relatedSources: [secondary] }, true)!;
      const item = await enrichItemBody(store.getFeedItem(store.get(id)!));
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(item.snippet).toContain("A detailed primary article");
      expect(buildRewriteUserContent(item)).toContain("rollout is gradual");
      expect(buildReleaseUserContent(item)).toContain(source.url);
      const post = finalizeRewrite(
        JSON.stringify({
          title: "Qwen model",
          description: "Model guide",
          content: `See [the author](${source.url}).`,
          tags: [],
          metaTitle: "Qwen model",
          metaDescription: "Model guide",
        }),
        item,
      );
      expect(post.content).toContain(source.url);
    } finally {
      store.close();
    }
  },
);

it.each([
  "https://x.com/ollama/status/123",
  "https://www.reddit.com/r/ClaudeCode/comments/123/topic/",
])("preserves structured social text instead of scraping %s", async (url) => {
  const fetch = vi.fn(
    async () =>
      new Response(`<p>${"Log in to read more. ".repeat(100)}</p>`, {
        headers: { "content-type": "text/html" },
      }),
  );
  vi.stubGlobal("fetch", fetch);
  const item = { ...primary, url, snippet: "The actual public source text" };
  expect((await enrichItemBody(item)).snippet).toBe(item.snippet);
  expect(fetch).not.toHaveBeenCalled();
});

it("detects and confirms release evidence carried by a secondary source", () => {
  const item = { ...primary, relatedSources: [source] };
  expect(isReleaseItem(primary)).toBe(false);
  expect(isReleaseItem(item)).toBe(true);
  expect(buildConfirmReleaseUserContent(item)).toContain(source.title);
  expect(buildConfirmReleaseUserContent(item)).toContain(source.url);
});
