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
  author: { screen_name: "OpenAIDevs", id: "1633874951508721686", protected: false },
  replying_to: null,
  reposted_by: null,
  raw_text: { facets: [{ type: "url", replacement: "https://developers.openai.com/codex/new" }] },
};

afterEach(() => vi.unstubAllGlobals());

describe("public X collection", () => {
  it("uses the stable account ID without a profile lookup and keeps original posts with dates and links", async () => {
    const request = vi.fn().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          code: 200,
          results: [
            post,
            { ...post, id: "2", replying_to: { screen_name: "someone" } },
            { ...post, id: "3", reposted_by: { screen_name: "OpenAIDevs" } },
            { ...post, id: "4", author: { screen_name: "someone" } },
            { type: "tombstone" },
            {
              ...post,
              id: "6",
              url: "https://x.com/OpenAIDevs/status/6",
              created_timestamp: options.since / 1000 - 1,
            },
          ],
          cursor: { bottom: "next-page" },
        }),
      ),
    );
    vi.stubGlobal("fetch", request);

    const result = await fetchXTimeline(source, options);

    expect(result.readCount).toBe(6);
    expect(result.items).toHaveLength(1);
    expect(result.hasMore).toBe(true);
    expect(result.items[0]).toMatchObject({
      url: post.url,
      publishedAt: now - 3600_000,
      snippet: expect.stringContaining("Codex update"),
      externalUrls: expect.arrayContaining(["https://developers.openai.com/codex/new"]),
    });
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0]?.[0]).toBe(
      "https://api.fxtwitter.com/2/profile/id:1633874951508721686/statuses?with_replies=1",
    );
    for (const [, init] of request.mock.calls) expect(init.method).toBe("GET");
  });

  it("does not treat a JSON error inside HTTP 200 as an empty healthy feed", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response('{"code":500}')));
    const result = await fetchTrialSource(source, options);
    expect(result.error).toBeTruthy();
    expect(result.items).toEqual([]);
  });

  it.each([
    { ...post.author, id: "123" },
    { ...post.author, protected: true },
    { ...post.author, screen_name: "someone" },
    { screen_name: "OpenAIDevs" },
  ])("rejects an unverified or non-public author %o", async (author) => {
    const request = vi
      .fn()
      .mockResolvedValue(Response.json({ code: 200, results: [{ ...post, author }] }));
    vi.stubGlobal("fetch", request);
    const result = await fetchTrialSource(source, options);
    expect(result.items).toEqual([]);
    expect(result.error).toBeTruthy();
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("joins only in-window self replies and keeps the root when a future duplicate comes last", async () => {
    const reply = {
      ...post,
      id: "2",
      url: "https://x.com/OpenAIDevs/status/2",
      text: "A correction",
      replying_to: { status: post.id, url: post.url, screen_name: "OpenAIDevs" },
    };
    const future = {
      ...reply,
      id: "3",
      url: "https://x.com/OpenAIDevs/status/3",
      text: "Tomorrow",
      created_timestamp: now / 1000 + 60,
    };
    const results = [post, reply, future, { ...post, created_timestamp: future.created_timestamp }];
    const request = vi.fn().mockResolvedValueOnce(Response.json({ code: 200, results }));
    vi.stubGlobal("fetch", request);
    const result = await fetchTrialSource(source, { ...options, xThreads: true });
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0]?.[0]).toMatch(/id:1633874951508721686\/statuses\?with_replies=1$/);
    expect(result.items).toHaveLength(1);
    expect(result.items[0]?.snippet).toContain("A correction");
    expect(result.items[0]?.snippet).not.toContain("Tomorrow");
  });

  it("reads just the replies timeline if originals reach past the window", async () => {
    const old = {
      ...post,
      id: "6",
      url: "https://x.com/OpenAIDevs/status/6",
      created_timestamp: options.since / 1000 - 1,
    };
    const request = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({ code: 200, results: [post, old], cursor: { bottom: "next" } }),
      );
    vi.stubGlobal("fetch", request);
    const result = await fetchTrialSource(source, { ...options, xThreads: true });
    expect(result.items.map((item) => item.url)).toEqual([post.url]);
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0]?.[0]).toContain("with_replies=1");
  });

  it.each([true, false])(
    "backfills displaced originals with thread assembly set to %s",
    async (xThreads) => {
      const pin = {
        ...post,
        id: "6",
        url: "https://x.com/OpenAIDevs/status/6",
        created_timestamp: options.since / 1000 - 1,
      };
      const reply = {
        ...post,
        id: "7",
        url: "https://x.com/OpenAIDevs/status/7",
        text: "A continuation",
        replying_to: { screen_name: "OpenAIDevs", status: post.id, url: post.url },
      };
      const request = vi
        .fn()
        .mockResolvedValueOnce(
          Response.json({
            code: 200,
            results: [pin, reply],
            cursor: { bottom: "next?x=1&host=other+/" },
          }),
        )
        .mockResolvedValueOnce(Response.json({ code: 200, results: [post] }));
      vi.stubGlobal("fetch", request);
      const result = await fetchTrialSource(source, { ...options, xThreads });
      expect(result.items.map((item) => item.url)).toEqual([post.url]);
      if (xThreads) expect(result.items[0]?.snippet).toContain("A continuation");
      else expect(result.items[0]?.snippet).toBe(post.text);
      const url = new URL(request.mock.calls[1]?.[0]);
      expect(url.origin).toBe("https://api.fxtwitter.com");
      expect([...url.searchParams]).toEqual([
        ["with_replies", "1"],
        ["cursor", "next?x=1&host=other+/"],
      ]);
      expect(result.hasMore).toBe(false);
      expect(request).toHaveBeenCalledTimes(2);
    },
  );

  it("uses at most two pages, ignores repeated roots and keeps the remaining cursor visible", async () => {
    const older = {
      ...post,
      id: "736",
      url: "https://x.com/OpenAIDevs/status/736",
      created_timestamp: post.created_timestamp - 2,
    };
    const request = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ code: 200, results: [post], cursor: { bottom: "1" } }))
      .mockResolvedValueOnce(
        Response.json({ code: 200, results: [post, older], cursor: { bottom: "2" } }),
      );
    vi.stubGlobal("fetch", request);
    const result = await fetchTrialSource(source, { ...options, xThreads: true });
    expect(result.items.map((item) => item.url)).toEqual([post.url, older.url]);
    expect(result.hasMore).toBe(true);
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[1]?.[0]).toContain("with_replies=1&cursor=1");
  });

  it("keeps verified posts if the cursor is excessive or the next page has the wrong author", async () => {
    for (const cursor of ["next", "a".repeat(4096)]) {
      const request = vi
        .fn()
        .mockResolvedValueOnce(
          Response.json({ code: 200, results: [post], cursor: { bottom: cursor } }),
        )
        .mockResolvedValueOnce(
          Response.json({
            code: 200,
            results: [{ ...post, author: { ...post.author, id: "0000" } }],
          }),
        );
      vi.stubGlobal("fetch", request);
      const result = await fetchTrialSource(source, { ...options, xThreads: true });
      expect(result.items.map((i) => i.url)).toEqual([post.url]);
      expect(result.warnings?.[0]).toBeTruthy();
      expect(request).toHaveBeenCalledTimes(cursor === "next" ? 2 : 1);
    }
  });

  it("retries the replies timeline after a pause and spends no third request on pagination", async () => {
    const reply = {
      ...post,
      id: "2",
      url: "https://x.com/OpenAIDevs/status/2",
      text: "A correction",
      replying_to: { status: post.id, url: post.url, screen_name: "OpenAIDevs" },
    };
    const request = vi
      .fn()
      .mockResolvedValueOnce(new Response("", { status: 500 }))
      .mockResolvedValueOnce(
        Response.json({
          code: 200,
          results: [post, reply],
          cursor: { bottom: "next" },
        }),
      );
    vi.stubGlobal("fetch", request);
    vi.useFakeTimers();
    try {
      const reading = fetchTrialSource(source, { ...options, xThreads: true, timeoutMs: 15_000 });
      await vi.advanceTimersByTimeAsync(0);
      expect(request).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(15_000);
      const result = await reading;
      expect(result.items.map((item) => item.url)).toEqual([post.url]);
      expect(result.items[0]?.snippet).toContain("A correction");
      expect(result.warnings?.[0]).toContain("500");
      expect(result.hasMore).toBe(true);
      expect(request.mock.calls[0]?.[0]).toContain("with_replies=1");
      expect(request.mock.calls[1]?.[0]).toBe(request.mock.calls[0]?.[0]);
      expect(request).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not start a second request when the shared deadline has passed", async () => {
    vi.useFakeTimers();
    try {
      const request = vi.fn().mockImplementationOnce(async () => {
        vi.setSystemTime(Date.now() + options.timeoutMs + 1);
        return new Response("", { status: 500 });
      });
      vi.stubGlobal("fetch", request);
      const reading = fetchTrialSource(source, { ...options, xThreads: true });
      await vi.advanceTimersByTimeAsync(options.timeoutMs);
      expect((await reading).error).toContain("500");
      expect(request).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("validates a custom public handle directly and does not promote replies", async () => {
    const custom = {
      ...post,
      author: { id: "456", screen_name: "alice", protected: false },
      url: `https://x.com/alice/status/${post.id}`,
      replying_to: { screen_name: "bob" },
    };
    const request = vi.fn().mockResolvedValue(Response.json({ code: 200, results: [custom] }));
    vi.stubGlobal("fetch", request);
    const result = await fetchTrialSource({ ...source, handle: "Alice" }, options);
    expect(result.error).toBeUndefined();
    expect(result.items).toEqual([]);
    expect(request.mock.calls[0]?.[0]).toBe(
      "https://api.fxtwitter.com/2/profile/Alice/statuses?with_replies=1",
    );
  });

  it("keeps the first page when the optional backfill is rate limited", async () => {
    const request = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({ code: 200, results: [post], cursor: { bottom: "more" } }),
      )
      .mockResolvedValueOnce(new Response("", { status: 429 }));
    vi.stubGlobal("fetch", request);
    const result = await fetchTrialSource(source, { ...options, xThreads: true });
    expect(result.items.map((item) => item.url)).toEqual([post.url]);
    expect(result.warnings?.[0]).toContain("429");
    expect(request).toHaveBeenCalledTimes(2);
  });

  it.each([401, 403, 404, 429, 501])(
    "stops on HTTP %i without trying another timeline",
    async (status) => {
      const request = vi.fn().mockResolvedValue(new Response("", { status }));
      vi.stubGlobal("fetch", request);
      const result = await fetchTrialSource(source, { ...options, xThreads: true });
      expect(result.error).toContain(String(status));
      expect(request).toHaveBeenCalledTimes(1);
    },
  );

  it.each([500, 502, 503, 504])(
    "retries HTTP %i without promoting replies when thread assembly is off",
    async (status) => {
      const reply = {
        ...post,
        id: "5",
        url: "https://x.com/OpenAIDevs/status/5",
        text: "A reply",
        replying_to: { screen_name: "someone" },
      };
      const request = vi
        .fn()
        .mockResolvedValueOnce(new Response("", { status }))
        .mockResolvedValueOnce(Response.json({ code: 200, results: [reply, post] }));
      vi.stubGlobal("fetch", request);
      const result = await fetchTrialSource(source, options);
      expect(result.error).toBeUndefined();
      expect(result.warnings?.[0]).toContain(String(status));
      expect(result.items.map((item) => item.url)).toEqual([post.url]);
      expect(request.mock.calls[1]?.[0]).toContain("/statuses?with_replies=1");
      expect(request.mock.calls[0]?.[0]).toBe(request.mock.calls[1]?.[0]);
      expect(request).toHaveBeenCalledTimes(2);
    },
  );

  it("has a bounded second chance on a timeout and reports a hard failure if it also fails", async () => {
    const request = vi
      .fn()
      .mockRejectedValueOnce(new DOMException("slow", "TimeoutError"))
      .mockResolvedValueOnce(new Response("", { status: 500 }));
    vi.stubGlobal("fetch", request);
    const result = await fetchTrialSource(source, options);
    expect(result.error).toContain("500");
    expect(result.error).toContain("Timeout");
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("drops stale, future and duplicate posts even when a pinned post leads the timeline", async () => {
    const request = vi.fn().mockResolvedValueOnce(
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
  it("reads an archived Atom feed and retains the linked primary material", async () => {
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
        kind: TrialSourceKind.Rss,
        id: "archive/LocalLLaMA",
        url: "https://archive.example/local.xml",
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
    const result = await fetchTrialSource({ ...source, kind: TrialSourceKind.Rss }, options);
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
