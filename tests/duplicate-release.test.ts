import { it, vi, expect, describe, afterEach } from "vitest";

import { CONFIG } from "../src/config.js";

import type { FeedItem, RewriteResult, ReleaseResult } from "../src/types.js";

const rewriteToPost = vi.fn();
vi.mock("../src/llm/rewriteToPost.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/llm/rewriteToPost.js")>();
  return { ...actual, rewriteToPost: (...a: unknown[]) => rewriteToPost(...a) };
});
const extractRelease = vi.fn();
vi.mock("../src/llm/extractRelease.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/llm/extractRelease.js")>();
  return { ...actual, extractRelease: (...a: unknown[]) => extractRelease(...a) };
});

const { createBot } = await import("../src/bot/index.js");
const { releaseKey, NoModelInSourceError } = await import("../src/llm/index.js");
const { CandidateStore } = await import("../src/store/index.js");
const { headlineReleaseKey } = await import("../src/llm/releaseIdentity.js");
import { CandidateKind, CandidateState } from "../src/enums.js";

const POST: RewriteResult = {
  title: "GPT-6.1 Sol стоит пятую часть Astra",
  description: "Описание",
  content: "Развёрнутый текст поста о новой модели с деталями. ".repeat(12),
  tags: ["новости"],
  metaTitle: "GPT-6.1 Sol",
  metaDescription: "Описание",
};

function card(model: string, version: string): ReleaseResult {
  return {
    vendor: "OpenAI",
    model,
    version,
    releasedAt: "2026-09-29",
    sourceUrl: "https://example.com",
    contextTokens: null,
    priceIn: null,
    priceOut: null,
    changes: ["Дешевле"],
    sourceName: null,
  };
}

function item(key: string): FeedItem {
  return {
    dedupKey: key,
    url: `https://${key}.example/sol`,
    title: "dots, GPT-6.1 Sol и тариф $500",
    snippet: "Подробный текст. ".repeat(20),
    feedTitle: key,
    imageUrl: null,
    imageUrls: [],
    publishedAt: Date.now(),
    kind: CandidateKind.Release,
  };
}

/** A store where TechCrunch's GPT-6.1 Sol post is already published. */
function storeWithPublishedSol() {
  const store = new CandidateStore(":memory:");
  const id = store.insertCollected(item("techcrunch"), true)!;
  store.attachRelease(id, { post: POST, release: card("GPT", "6.1 Sol") });
  store.setPublished(id, "post-1");
  return store;
}

function makeBot(store: InstanceType<typeof CandidateStore>) {
  const bundle = createBot(store, async () => {});
  const texts: string[] = [];
  bundle.bot.api.config.use((_prev, method, payload) => {
    const { text } = payload as { text?: string };
    if (text) texts.push(text);
    return Promise.resolve({
      ok: true,
      result: method === "sendMessage" ? { message_id: 42 } : true,
    } as never);
  });
  return { ...bundle, texts };
}

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("releaseKey", () => {
  it("is the same however an outlet splits the model name", () => {
    expect(releaseKey(card("GPT", "6.1 Sol"))).toBe(releaseKey(card("GPT-6.1", "Sol")));
    expect(releaseKey({ ...card("GPT", "6.1 Sol"), vendor: "Open AI" })).toBe(
      releaseKey(card("GPT", "6.1 Sol")),
    );
  });

  it("preserves version components and recognises unambiguous aliases", () => {
    expect(releaseKey(card("GPT", "1.10"))).not.toBe(releaseKey(card("GPT", "11.0")));
    expect(releaseKey(card("Claude Sonnet", "4.5"))).toBe(releaseKey(card("Claude", "4.5 Sonnet")));
    expect(releaseKey(card("Gemini 4", "4 Neon"))).toBe(releaseKey(card("Gemini", "4 Neon")));
    expect(releaseKey({ ...card("Gemini", "4 Neon"), vendor: "Google DeepMind" })).toBe(
      releaseKey({ ...card("Gemini 4", "Neon"), vendor: "Google" }),
    );
    expect(releaseKey(card("Qwen", "4-Max-Preview"))).not.toBe(releaseKey(card("Qwen", "4-Max")));
  });

  it.each([
    ["DeepMind unveils Genie 4 world model", "Genie", "4"],
    ["Google announces Lyria 4 music AI", "Lyria", "4"],
    ["Google представила Gemini Omni 1.2\u00a0Flash", "Gemini Omni", "1.2 Flash"],
    ["Вышла Gemini Transcribe 1.1", "Gemini Transcribe", "1.1"],
    ["Google выпустила Gemini Live Duplex 1", "Gemini Live Duplex", "1"],
    ["Introducing Gemini Live 1", "Gemini Live", "1"],
    ["Introducing Gemini Live 2", "Gemini Live", "2"],
    ["Introducing Gemini 4 Live", "Gemini", "4 Live"],
    ["Introducing Gemini 4 Omni", "Gemini", "4 Omni"],
    ["Introducing Gemini 4 Omni Flash", "Gemini", "4 Omni Flash"],
    ["Introducing Gemini 4 Omni Flash Lite", "Gemini", "4 Omni Flash Lite"],
  ])("matches a versioned title to the structured card: %s", (title, model, version) => {
    const expected = releaseKey({ vendor: "Google DeepMind", model, version });
    expect(headlineReleaseKey(title, true)).toBe(expected);
    expect(headlineReleaseKey(title)).toBe(expected);
  });

  it.each(["Google представила Gemini Live", "Lyria", "Genie", "Gemini Transcribe"])(
    "does not infer a version from a family name: %s",
    (title) => expect(headlineReleaseKey(title)).toBeNull(),
  );

  it("differs for another version", () => {
    expect(releaseKey(card("GPT", "6.1 Sol"))).not.toBe(releaseKey(card("GPT", "6 Sol")));
  });
});

describe("automatic release publish — duplicates", () => {
  it("does not publish a model the bot already published; the article leaves the release lane", async () => {
    const store = storeWithPublishedSol();
    const id = store.insertCollected(item("habr"), true)!;
    rewriteToPost.mockResolvedValue(POST);
    extractRelease.mockResolvedValue(card("GPT-6.1", "Sol"));
    const blog = vi.fn();
    vi.stubGlobal("fetch", blog);
    const { autoPublishCandidate, texts } = makeBot(store);

    await autoPublishCandidate(store.get(id)!);

    // The only request is the article-body fetch before the rewrite; nothing hits the blog API.
    expect(blog.mock.calls.map(([url]) => String(url)).filter((u) => u.includes("/api/"))).toEqual(
      [],
    );
    const row = store.get(id)!;
    expect(row.kind).toBe(CandidateKind.News);
    // Repeated announcements must not reappear in the daily digest either.
    expect(row.state).toBe(CandidateState.Skipped);
    expect(row.autoPublish).toBe(false);
    expect(store.listAutomaticFailures()).toHaveLength(0);
    expect(texts.at(-1)).toContain("уже опубликован");
    store.close();
  });

  it.each([
    [
      "Google выпустила Gemini Helium",
      "Gemini Helium is available today, replacing Gemini 4 Hydrogen",
    ],
    [
      "Google выпустила Nano Banana 3",
      "Google unveils Nano Banana 3 image model supporting transparency",
    ],
    ["OpenAI выпустила GPT-6.3 Astra", "[AINews] GPT-6.3 Astra: pricing"],
    ["Introducing Gemini 4 Neon", "Google представляет Gemini 4 Neon"],
    ["DeepMind unveils Genie 4 world model", "Google’s Genie 4 world model adds audio"],
    ["Google announces Lyria 4 music AI", "Google представила Lyria 4"],
  ])("recognises previously published articles without metadata: %s", async (before, again) => {
    const store = new CandidateStore(":memory:");
    const old = CONFIG.DIGEST_POSTS;
    try {
      CONFIG.DIGEST_POSTS = "on";
      const first = store.insertCollected({ ...item("original"), title: before }, true)!;
      store.attachRelease(first, { post: POST, release: null });
      store.setPublished(first, "p1");
      const second = store.insertCollected({ ...item("other"), title: again }, true)!;
      rewriteToPost.mockResolvedValue(POST);
      extractRelease.mockRejectedValue(new Error("invalid metadata"));
      const blog = vi.fn();
      vi.stubGlobal("fetch", blog);
      await makeBot(store).autoPublishCandidate(store.get(second)!);
      expect(store.get(second)?.state).toBe(CandidateState.Skipped);
      expect(store.listDigestQueue()).toHaveLength(0);
      expect(blog.mock.calls.some(([url]) => String(url).includes("/api/"))).toBe(false);
      expect(store.get(first)?.relatedSources?.[0]?.url).toBe(item("other").url);
    } finally {
      CONFIG.DIGEST_POSTS = old;
      store.close();
    }
  });

  it("keeps a confirmed repeat out of an enabled digest and retains independent tests", async () => {
    const store = storeWithPublishedSol();
    const old = CONFIG.DIGEST_POSTS;
    try {
      CONFIG.DIGEST_POSTS = "on";
      rewriteToPost.mockResolvedValue(POST);
      extractRelease.mockResolvedValue(card("GPT", "6.1 Sol"));
      vi.stubGlobal("fetch", vi.fn());
      const bot = makeBot(store);
      const again = store.insertCollected(
        { ...item("other"), title: "OpenAI выпустила GPT-6.1 Sol" },
        true,
      )!;
      await bot.autoPublishCandidate(store.get(again)!);
      expect(store.get(again)?.state).toBe(CandidateState.Skipped);
      const test = store.insertCollected(
        { ...item("experiment"), title: "Как я проверил GPT-6.1 Sol на своих задачах" },
        true,
      )!;
      await bot.autoPublishCandidate(store.get(test)!);
      expect(store.listDigestQueue().map((c) => c.id)).toEqual([test]);
    } finally {
      CONFIG.DIGEST_POSTS = old;
      store.close();
    }
  });

  it.each(["sent", "seen", "disabled", "failed", "lost", "record-error"])(
    "keeps blog publication independent of Telegram coverage (%s)",
    async (mode) => {
      const blog = await import("../src/blog/index.js");
      const store = new CandidateStore(":memory:");
      const key = "tg-launch:openai|gpt 6.2 terra";
      const id = store.insertCollected(item("announce"), true)!;
      rewriteToPost.mockResolvedValue(POST);
      extractRelease.mockResolvedValue(card("GPT", "6.2 Terra"));
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string) =>
          String(url).includes("/api/post/new")
            ? new Response(JSON.stringify({ post: { id: "live" } }), { status: 201 })
            : new Response(JSON.stringify({ data: { release: { id: "rel" } } }), { status: 201 }),
        ),
      );
      if (mode === "seen") store.markSeenKeys([key]);
      const send = vi
        .spyOn(blog, "crossPostToChannel")
        .mockImplementation(async (_api, _content, _id, _signal, beforeSend) => {
          if (mode === "disabled") return false;
          beforeSend?.();
          if (mode === "failed")
            throw Object.assign(new Error("delivery rejected"), { error_code: 403 });
          if (mode === "lost") throw new Error("response lost");
          return true;
        });
      if (mode === "record-error")
        vi.spyOn(store.channelQueue, "settleAnnouncement").mockImplementation(() => {
          throw new Error("storage");
        });
      const { autoPublishCandidate, texts } = makeBot(store);
      try {
        await autoPublishCandidate(store.get(id)!);
        expect(store.get(id)?.state).toBe(CandidateState.Published);
        expect(send).toHaveBeenCalledTimes(mode === "seen" ? 0 : 1);
        expect(store.isSeenSince(key, 3)).toBe(mode === "sent" || mode === "seen");
        const { coverageOf } = await import("../src/channelDigest/launchCoverage.js");
        const state = coverageOf(store, [key]);
        expect(state).toBe(
          ["lost", "record-error"].includes(mode)
            ? "pending"
            : ["seen", "sent"].includes(mode)
              ? "seen"
              : "clear",
        );
        if (mode === "lost") expect(texts.join(" ")).toContain("Проверьте канал");
        if (mode === "record-error") {
          expect(texts.join(" ")).toContain("уже в канале");
          expect(texts.join(" ")).not.toContain("не запостился");
        }
      } finally {
        vi.restoreAllMocks();
        store.close();
      }
    },
  );

  it("publishes a release of another model", async () => {
    const store = storeWithPublishedSol();
    const id = store.insertCollected(item("verge"), true)!;
    rewriteToPost.mockResolvedValue(POST);
    extractRelease.mockResolvedValue(card("GPT", "6.2 Terra"));
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        String(url).includes("/api/post/new")
          ? new Response(JSON.stringify({ post: { id: "post-2" } }), { status: 201 })
          : new Response(JSON.stringify({ data: { release: { id: "rel-2" } } }), { status: 201 }),
      ),
    );
    const { autoPublishCandidate } = makeBot(store);

    await autoPublishCandidate(store.get(id)!);

    expect(store.get(id)!.state).toBe(CandidateState.Published);
    store.close();
  });
});

describe("automatic release publish — no model in the source", () => {
  function blogApi() {
    return vi.fn(async (url: string) =>
      String(url).includes("/api/post/new")
        ? new Response(JSON.stringify({ post: { id: "post-2" } }), { status: 201 })
        : new Response("<html></html>", { status: 200 }),
    );
  }

  it("sends a newsletter the model took for a release to the news lane, not a post", async () => {
    const store = new CandidateStore(":memory:");
    const id = store.insertCollected(item("latentspace"), true)!;
    rewriteToPost.mockResolvedValue(POST);
    extractRelease.mockRejectedValue(new NoModelInSourceError("нет модели"));
    const blog = blogApi();
    vi.stubGlobal("fetch", blog);
    const { autoPublishCandidate, texts } = makeBot(store);

    await autoPublishCandidate(store.get(id)!);

    expect(blog.mock.calls.map(([url]) => String(url)).filter((u) => u.includes("/api/"))).toEqual(
      [],
    );
    const row = store.get(id)!;
    expect(row.kind).toBe(CandidateKind.News);
    expect(row.state).toBe(CandidateState.Skipped);
    expect(store.listAutomaticFailures()).toHaveLength(0);
    expect(texts.at(-1)).toContain("не релиз");
    store.close();
  });

  it("still publishes the post alone when the card failed for another reason", async () => {
    const store = new CandidateStore(":memory:");
    const id = store.insertCollected(item("techcrunch"), true)!;
    rewriteToPost.mockResolvedValue(POST);
    extractRelease.mockRejectedValue(new Error("The operation was aborted due to timeout"));
    vi.stubGlobal("fetch", blogApi());
    const { autoPublishCandidate } = makeBot(store);

    await autoPublishCandidate(store.get(id)!);

    expect(store.get(id)!.state).toBe(CandidateState.Published);
    store.close();
  });
});

describe("divertReleaseToNews", () => {
  it("queues the row as news for the digest and drops the stored bundle", () => {
    const store = new CandidateStore(":memory:");
    const id = store.insertCollected(item("habr"), true)!;
    store.attachRelease(id, { post: POST, release: card("GPT", "6.1 Sol") });

    store.divertReleaseToNews(id, CandidateState.DigestQueued);

    expect(store.listDigestQueue().map((c) => c.id)).toEqual([id]);
    expect(store.get(id)).toMatchObject({ kind: CandidateKind.News, rewriteJson: null });
    store.close();
  });
});

it("routes a benchmark that arrived first to news, leaving the launch slot free", async () => {
  const store = new CandidateStore(":memory:");
  const old = CONFIG.DIGEST_POSTS;
  try {
    CONFIG.DIGEST_POSTS = "on";
    const first = store.insertCollected(
      {
        ...item("benchmark"),
        title: "GPT-6.3 Astra обошла Claude Fable 5.2 в Terminal-Bench 4.1",
      },
      true,
    )!;
    rewriteToPost.mockResolvedValue(POST);
    extractRelease.mockResolvedValue(card("GPT", "6.3 Astra"));
    const blog = vi.fn();
    vi.stubGlobal("fetch", blog);
    await makeBot(store).autoPublishCandidate(store.get(first)!);
    expect(store.listDigestQueue().map((c) => c.id)).toEqual([first]);
    expect(store.listRecentReleases(14)).toEqual([]);
    expect(blog.mock.calls.some(([url]) => String(url).includes("/api/"))).toBe(false);
  } finally {
    CONFIG.DIGEST_POSTS = old;
    store.close();
  }
});
