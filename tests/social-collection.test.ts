import { it, vi, expect, describe, afterEach } from "vitest";

import { CandidateKind } from "../src/enums.js";

import type { FeedItem, Candidate } from "../src/types.js";

const fetchAllFeeds = vi.fn<() => Promise<FeedItem[]>>();
vi.mock("../src/feeds/index.js", async (original) => ({
  ...(await original<typeof import("../src/feeds/index.js")>()),
  fetchAllFeeds: () => fetchAllFeeds(),
}));
vi.mock("../src/llm/filterRelevant.js", () => ({
  filterRelevant: async (items: FeedItem[]) => ({ kept: items, decisions: [] }),
}));
vi.mock("../src/auditEmit.js", () => ({ emitRelevanceDecisions: async () => {} }));

const { runCollection } = await import("../src/server/runCollection.js");
const { CandidateStore } = await import("../src/store/index.js");

const article = "https://vendor.example/blog/agent-tools";
const rss: FeedItem = {
  dedupKey: article,
  url: article,
  title: "A practical guide to agent tools",
  snippet: "The original guide.",
  feedTitle: "Vendor engineering",
  imageUrl: null,
  imageUrls: [],
  publishedAt: Date.now(),
};
const x = {
  ...rss,
  dedupKey: "x:101",
  url: "https://x.com/OpenAIDevs/status/101",
  title: "New guide for developers",
  snippet: "Extra context from the author.",
  feedTitle: "X · @OpenAIDevs",
  externalUrls: [`${article}?utm_source=x`],
};
const reddit = {
  ...rss,
  dedupKey: "reddit:201",
  url: "https://www.reddit.com/r/ClaudeCode/comments/201/tools/",
  title: "A useful guide with examples",
  feedTitle: "ClaudeCode",
  externalUrls: [article],
};

afterEach(() => fetchAllFeeds.mockReset());

describe("social sources in the regular collection", () => {
  it("recognizes the same X status across handle casing, Twitter host and share parameters", async () => {
    const store = new CandidateStore(":memory:");
    fetchAllFeeds.mockResolvedValue([
      { ...x, externalUrls: ["https://twitter.com/OpenAIDevs/status/999?s=20"] },
      {
        ...x,
        dedupKey: "x:102",
        url: "https://x.com/OpenAIDevs/status/102",
        externalUrls: ["https://x.com/openaidevs/status/999"],
      },
    ]);
    expect(
      (
        await runCollection(
          store,
          async (candidate) => {
            store.queueForDigest(candidate.id);
          },
          0,
        )
      ).fresh,
    ).toBe(1);
    store.close();
  });
  it("keeps different case-sensitive video identifiers as separate stories", async () => {
    const store = new CandidateStore(":memory:");
    fetchAllFeeds.mockResolvedValue([
      { ...x, externalUrls: ["https://www.youtube.com/watch?v=AbCdEfG1234"] },
      {
        ...x,
        dedupKey: "x:102",
        url: "https://x.com/OpenAIDevs/status/102",
        externalUrls: ["https://www.youtube.com/watch?v=aBcDeFg1234"],
      },
    ]);
    const result = await runCollection(
      store,
      async (candidate) => {
        store.queueForDigest(candidate.id);
      },
      0,
    );
    expect(result.fresh).toBe(2);
    store.close();
  });
  it("joins a repeat already covered by a published Telegram story without changing its HTML", async () => {
    const store = new CandidateStore(":memory:");
    const html = `<b>Agent tools</b> <a href="${article}">Original guide</a>`;
    const id = store.insertCollected({
      ...rss,
      dedupKey: "tg:channel/1",
      url: "https://t.me/channel/1",
      kind: CandidateKind.Channel,
      html,
    })!;
    store.setPublished(id, "digest-1");
    fetchAllFeeds.mockResolvedValue([x]);
    const process = vi.fn(async () => {});
    expect((await runCollection(store, process, 0)).fresh).toBe(0);
    expect(process).not.toHaveBeenCalled();
    expect(store.get(id)!.sourceHtml).toBe(html);
    expect(store.getFeedItem(store.get(id)!).relatedSources?.map((source) => source.url)).toContain(
      x.url,
    );
    store.close();
  });
  it("keeps RSS, X and Reddit about one linked material as one candidate with three attributions", async () => {
    const store = new CandidateStore(":memory:");
    fetchAllFeeds.mockResolvedValue([x, rss, reddit]);
    const process = vi.fn(async (candidate: Candidate) => {
      store.queueForDigest(candidate.id);
    });
    const result = await runCollection(store, process, 0);
    expect(result.fresh).toBe(1);
    expect(process).toHaveBeenCalledTimes(1);
    const queued = store.listDigestQueue();
    expect(queued).toHaveLength(1);
    expect(queued[0]!.sourceUrl).toBe(article);
    const raw = store.getFeedItem(queued[0]!);
    expect(raw.snippet).toBe(rss.snippet);
    expect(raw.relatedSources?.map((source) => source.url)).toEqual(
      expect.arrayContaining([x.url, reddit.url]),
    );
    expect(
      raw.relatedSources?.some((source) => source.snippet === "Extra context from the author."),
    ).toBe(true);
    expect(store.isSeen(x.dedupKey)).toBe(true);
    expect(store.isSeen(reddit.dedupKey)).toBe(true);
    store.close();
  });

  it("attaches a later source to a queued story and remembers it on subsequent sweeps", async () => {
    const store = new CandidateStore(":memory:");
    fetchAllFeeds.mockResolvedValueOnce([rss]).mockResolvedValue([x, reddit]);
    const process = vi.fn(async (candidate: Candidate) => {
      store.queueForDigest(candidate.id);
    });
    await runCollection(store, process, 0);
    expect((await runCollection(store, process, 0)).fresh).toBe(0);
    expect((await runCollection(store, process, 0)).fresh).toBe(0);
    expect(store.listDigestQueue()).toHaveLength(1);
    const raw = store.getFeedItem(store.listDigestQueue()[0]!);
    expect(raw.relatedSources?.filter((source) => source.url === x.url)).toHaveLength(1);
    expect(raw.relatedSources?.map((source) => source.url)).toContain(reddit.url);
    expect(process).toHaveBeenCalledTimes(1);
    store.close();
  });

  it("remembers additional evidence for a published topic without publishing or rewriting it again", async () => {
    const store = new CandidateStore(":memory:");
    const id = store.insertCollected(rss, true)!;
    store.setPublished(id, "post-1");
    const before = store.get(id)!;
    fetchAllFeeds.mockResolvedValue([x]);
    const process = vi.fn(async () => {});
    expect((await runCollection(store, process, 0)).fresh).toBe(0);
    expect(process).not.toHaveBeenCalled();
    expect(store.get(id)).toMatchObject({
      state: before.state,
      blogPostId: "post-1",
      updatedAt: before.updatedAt,
    });
    expect(store.getFeedItem(store.get(id)!).relatedSources?.map((source) => source.url)).toContain(
      x.url,
    );
    expect(store.isSeen(x.dedupKey)).toBe(true);
    store.close();
  });

  it("does not merge different posts by a shared profile, pricing page, or repository home", async () => {
    const store = new CandidateStore(":memory:");
    const links = [
      "https://x.com/OpenAIDevs",
      "https://vendor.example/pricing",
      "https://github.com/org/project",
    ];
    fetchAllFeeds.mockResolvedValue([
      { ...x, externalUrls: links },
      {
        ...x,
        dedupKey: "x:102",
        url: "https://x.com/OpenAIDevs/status/102",
        title: "Another feature",
        externalUrls: links,
      },
    ]);
    const result = await runCollection(
      store,
      async (candidate) => {
        store.queueForDigest(candidate.id);
      },
      0,
    );
    expect(result.fresh).toBe(2);
    expect(store.listDigestQueue()).toHaveLength(2);
    store.close();
  });
});

it("admits more cheap news without expanding individual processing and merges identical article URLs", async () => {
  const { CONFIG } = await import("../src/config.js");
  const original = {
    DIGEST_POSTS: CONFIG.DIGEST_POSTS,
    DIGEST_EDITORIAL: CONFIG.DIGEST_EDITORIAL,
    MAX_PER_RUN: CONFIG.MAX_PER_RUN,
  };
  const store = new CandidateStore(":memory:");
  try {
    Object.assign(CONFIG, { DIGEST_POSTS: "on", DIGEST_EDITORIAL: "on", MAX_PER_RUN: 1 });
    fetchAllFeeds.mockResolvedValue([
      rss,
      { ...rss, url: `${article}?utm_source=a`, dedupKey: "mirror" },
      { ...rss, title: "Разбор, 64 теста", url: `${article}/b`, dedupKey: "b" },
      {
        ...rss,
        title: "OpenAI released GPT-5",
        snippet: "OpenAI launches a new model",
        url: `${article}/gpt`,
        dedupKey: "release",
      },
    ]);
    const seen: string[] = [];
    await runCollection(
      store,
      async (c) => {
        seen.push(c.dedupKey);
        store.queueForDigest(c.id);
      },
      0,
    );
    expect(seen).toEqual(["b", article]);
  } finally {
    store.close();
    Object.assign(CONFIG, original);
  }
});
