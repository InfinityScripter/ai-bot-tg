import { it, vi, expect, describe, afterEach } from "vitest";

import { TrialSourceKind } from "../src/socialSources/types.js";
import { fetchXTimeline } from "../src/socialSources/fetchXTimeline.js";
import { fetchTrialSource } from "../src/socialSources/fetchTrialSource.js";
import { compareTrialItems } from "../src/socialSources/compareTrialItems.js";
import { extractTrialLinks } from "../src/socialSources/extractTrialLinks.js";

const now = Date.parse("2026-10-16T12:00:00Z");
const options = { now, since: now - 7 * 86400_000, limit: 30, timeoutMs: 1000 };
const source = {
  id: "x/OpenAIDevs",
  kind: TrialSourceKind.X,
  handle: "OpenAIDevs",
  url: "https://x.com/OpenAIDevs",
  purpose: "Инструменты разработки и Codex",
};
const post = {
  type: "status",
  id: "2110855363616763922",
  url: "https://x.com/OpenAIDevs/status/2110855363616763922",
  text: "Codex update https://developers.openai.com/codex/new?utm_source=x",
  created_timestamp: (now - 3600_000) / 1000,
  author: { screen_name: "OpenAIDevs" },
  replying_to: null,
  reposted_by: null,
  raw_text: { facets: [{ type: "url", replacement: "https://developers.openai.com/codex/new" }] },
};

afterEach(() => vi.unstubAllGlobals());

describe("public X collection", () => {
  it("resolves the account, reads its timeline and keeps original posts with dates and links", async () => {
    const request = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ code: 200, user: { id: "123", screen_name: "OpenAIDevs" } })),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            code: 200,
            results: [
              post,
              { ...post, id: "2", replying_to: { screen_name: "someone" } },
              { ...post, id: "3", reposted_by: { screen_name: "OpenAIDevs" } },
              { ...post, id: "4", author: { screen_name: "someone" } },
              { type: "tombstone" },
            ],
            cursor: { bottom: "next-page" },
          }),
        ),
      );
    vi.stubGlobal("fetch", request);

    const result = await fetchXTimeline(source, options);

    expect(result.readCount).toBe(5);
    expect(result.items).toHaveLength(1);
    expect(result.hasMore).toBe(true);
    expect(result.items[0]).toMatchObject({
      url: post.url,
      publishedAt: now - 3600_000,
      snippet: expect.stringContaining("Codex update"),
      externalUrls: expect.arrayContaining(["https://developers.openai.com/codex/new"]),
    });
    expect(request.mock.calls[1]?.[0]).toBe(
      "https://api.fxtwitter.com/2/profile/id:123/statuses?count=30",
    );
    for (const [, init] of request.mock.calls) expect(init.method).toBe("GET");
  });

  it("does not treat a JSON error inside HTTP 200 as an empty healthy feed", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response('{"code":500}')));
    const result = await fetchTrialSource(source, options);
    expect(result.error).toBeTruthy();
    expect(result.items).toEqual([]);
  });

  it("rejects an unexpected profile rather than attributing its posts to our account", async () => {
    const request = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ code: 200, user: { id: "123", screen_name: "someone" } })),
      );
    vi.stubGlobal("fetch", request);
    await expect(fetchXTimeline(source, options)).rejects.toThrow();
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("reports a rate limit without retrying or publishing", async () => {
    const request = vi.fn().mockResolvedValue(new Response("", { status: 429 }));
    vi.stubGlobal("fetch", request);
    const result = await fetchTrialSource(source, options);
    expect(result.error).toContain("429");
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("drops stale, future and duplicate posts even when a pinned post leads the timeline", async () => {
    const request = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ code: 200, user: { id: "123", screen_name: "OpenAIDevs" } })),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            code: 200,
            results: [
              { ...post, created_timestamp: (options.since - 1) / 1000 },
              { ...post, created_timestamp: (now + 86400_000) / 1000 },
              post,
              post,
            ],
          }),
        ),
      );
    vi.stubGlobal("fetch", request);
    const result = await fetchTrialSource(source, options);
    expect(result.error).toBeUndefined();
    expect(result.items).toHaveLength(1);
    expect(result.items[0]?.publishedAt).toBe(now - 3600_000);
  });
});

describe("RSS trials", () => {
  it("reads Reddit Atom and retains the linked primary material", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          `<feed xmlns="http://www.w3.org/2005/Atom"><title>LocalLLaMA</title><entry>
          <id>t3_test</id><title>New local model</title><link href="https://www.reddit.com/r/LocalLLaMA/comments/test/"/>
          <published>2026-10-16T10:00:00Z</published>
          <content type="html">&lt;p&gt;Model benchmarks&lt;/p&gt;&lt;a href="https://huggingface.co/models/new"&gt;model&lt;/a&gt;</content>
          </entry></feed>`,
          { headers: { "content-type": "application/atom+xml" } },
        ),
      ),
    );
    const result = await fetchTrialSource(
      {
        ...source,
        kind: TrialSourceKind.Reddit,
        id: "reddit/LocalLLaMA",
        url: "https://www.reddit.com/r/LocalLLaMA/.rss",
      },
      options,
    );
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({
      title: "New local model",
      snippet: expect.stringContaining("Model benchmarks"),
      externalUrls: ["https://huggingface.co/models/new"],
    });
  });

  it("does not accept an HTML challenge as a successful empty RSS feed", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response("<html>Verify you are human</html>")),
    );
    const result = await fetchTrialSource({ ...source, kind: TrialSourceKind.Reddit }, options);
    expect(result.error).toBeTruthy();
  });
});

describe("comparison with existing sources", () => {
  it("preserves exact hrefs and facet URLs, including balanced parentheses and punctuation", () => {
    expect(
      extractTrialLinks(
        '<a href="https://en.wikipedia.org/wiki/Transformer_(deep_learning_architecture)">paper</a>',
        ["https://example.com/article!"],
      ),
    ).toEqual([
      "https://example.com/article!",
      "https://en.wikipedia.org/wiki/Transformer_(deep_learning_architecture)",
    ]);
    expect(extractTrialLinks("See (https://example.com/topic_(abc)).")).toEqual([
      "https://example.com/topic_(abc)",
    ]);
  });

  it("does not match different stories merely because they share an author profile or image", () => {
    const item = {
      dedupKey: "a",
      url: "https://www.reddit.com/r/ClaudeCode/comments/a/",
      title: "One",
      snippet: "text",
      feedTitle: "Reddit",
      imageUrl: null,
      imageUrls: [],
      publishedAt: now,
      externalUrls: [
        "https://www.reddit.com/user/same",
        "https://preview.redd.it/shared.png",
        "https://x.com/author",
      ],
    };
    const candidate = { source, items: [item], readCount: 1, elapsedMs: 1, hasMore: false };
    const baseline = {
      ...candidate,
      source: { ...source, id: "baseline" },
      items: [{ ...item, dedupKey: "b", url: "https://www.reddit.com/r/ClaudeCode/comments/b/" }],
    };
    expect(compareTrialItems([candidate], [baseline])[0]?.overlap).toEqual([]);
  });

  it("matches primary links across domains and tracking params, without claiming title-only novelty", () => {
    const item = {
      dedupKey: "x:1",
      url: post.url,
      title: "Model released",
      snippet: "A model",
      feedTitle: "X",
      imageUrl: null,
      imageUrls: [],
      publishedAt: now,
      externalUrls: ["https://vendor.test/news/model?utm_source=x"],
    };
    const result = compareTrialItems(
      [{ source, items: [item], readCount: 1, elapsedMs: 1, hasMore: false }],
      [
        {
          source: { ...source, id: "baseline/rss" },
          items: [
            { ...item, dedupKey: "rss:1", url: "https://vendor.test/news/model", externalUrls: [] },
          ],
          readCount: 1,
          elapsedMs: 1,
          hasMore: false,
        },
      ],
    );
    expect(result[0]?.overlap).toEqual(["baseline/rss"]);
    const different = compareTrialItems(
      [
        {
          source,
          items: [{ ...item, externalUrls: [] }],
          readCount: 1,
          elapsedMs: 1,
          hasMore: false,
        },
      ],
      [
        {
          source: { ...source, id: "baseline/rss" },
          items: [{ ...item, url: "https://different.test/story", externalUrls: [] }],
          readCount: 1,
          elapsedMs: 1,
          hasMore: false,
        },
      ],
    );
    expect(different[0]?.overlap).toEqual([]);
  });
});
