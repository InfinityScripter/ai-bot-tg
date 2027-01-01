import type { Bot, Context } from "grammy";

import { vi, it, expect, afterEach, beforeEach } from "vitest";

import { CONFIG } from "../src/config.js";
import * as blog from "../src/blog/index.js";
import { CandidateStore } from "../src/store/index.js";
import * as builder from "../src/llm/buildDigestPost.js";
import { resolveIssue } from "../src/bot/digestRecovery.js";
import { selectBatch } from "../src/bot/editorialSelection.js";
import { toDigestRewrite } from "../src/llm/renderDigestPost.js";
import { createDigestPostFlow } from "../src/bot/digestPostFlow.js";

const news = ["a", "b", "c", "d"].map((slug) => ({
  headline: slug,
  url: `https://example.org/${slug}`,
}));
const post = {
  title: "Статья",
  intro: "Уникальное вступление",
  sections: { hot: news.slice(0, 1), news: news.slice(1, 3), materials: [], cases: [] },
  references: { [news[0]!.url]: [{ url: "https://example.org/issue", label: "GitHub" }] },
};
let store: CandidateStore;
const sendMessage = vi.fn().mockResolvedValue({ message_id: 1 });
const bot = { api: { sendMessage } } as unknown as Bot;
function context(data: string, match = "") {
  return {
    from: { id: CONFIG.OWNER_TELEGRAM_ID },
    chat: { type: "private" },
    callbackQuery: { data },
    match,
    answerCallbackQuery: vi.fn().mockResolvedValue(true),
    editMessageReplyMarkup: vi.fn().mockResolvedValue(true),
    reply: vi.fn().mockResolvedValue(true),
  } as unknown as Context;
}
beforeEach(() => {
  sendMessage.mockResolvedValue({ message_id: 1 });
  store = new CandidateStore(":memory:");
  for (const { url, headline } of news) {
    const id = store.insertCollected({
      dedupKey: url,
      url,
      title: headline,
      snippet: "Текст",
      feedTitle: "Автор",
      publishedAt: null,
      imageUrl: null,
      imageUrls: [],
    })!;
    store.queueForDigest(id);
  }
  vi.spyOn(builder, "buildDigestPost").mockResolvedValue(post);
  vi.spyOn(blog, "fetchAutoPublishFlags").mockResolvedValue({
    news: false,
    releases: false,
    channels: false,
  });
});
afterEach(() => {
  store.close();
  sendMessage.mockClear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
it("binds preview to one owner and day, rejects stale buttons and duplicate clicks", async () => {
  const flow = createDigestPostFlow(bot, store);
  const publish = vi.spyOn(blog, "publishToBlog").mockResolvedValue({ postId: "blog" });
  const button = () =>
    sendMessage.mock.calls.at(-1)![2].reply_markup.inline_keyboard[0][0].callback_data;
  await flow.runDigestPost();
  expect(sendMessage.mock.calls[0]![1].split(post.intro)).toHaveLength(2);
  const old = button();
  await flow.runDigestPost();
  const current = button();
  await flow.onDigestPostCallback(context(old));
  await flow.onDigestPostCallback({ ...context(current), from: { id: 0 } } as unknown as Context);
  expect(publish).not.toHaveBeenCalled();
  await Promise.all([
    flow.onDigestPostCallback(context(current)),
    flow.onDigestPostCallback(context(current)),
  ]);
  expect(publish).toHaveBeenCalledTimes(1);
  expect(publish.mock.calls[0]![0].content).not.toContain(post.intro);
});
it("does not use yesterday's preview", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const flow = createDigestPostFlow(bot, store);
  const publish = vi.spyOn(blog, "publishToBlog").mockResolvedValue({ postId: "blog" });
  await flow.runDigestPost();
  const data = sendMessage.mock.calls[0]![2].reply_markup.inline_keyboard[0][0].callback_data;
  vi.setSystemTime(Date.now() + 86400000);
  await flow.onDigestPostCallback(context(data));
  expect(publish).not.toHaveBeenCalled();
});
it("verifies the entire body before resolving a lost response and never retries the POST", async () => {
  vi.mocked(blog.fetchAutoPublishFlags).mockResolvedValue({
    news: true,
    releases: false,
    channels: false,
  });
  const publish = vi
    .spyOn(blog, "publishToBlog")
    .mockRejectedValue(new blog.PublishError("timeout", true));
  const flow = createDigestPostFlow(bot, store);
  await flow.runDigestPost();
  await flow.runDigestPost();
  const issue = store.digestIssues.open()[0]!;
  const ctx = context("", `${issue.id} abc`);
  const result = { ...toDigestRewrite(post), publish: "published", _id: "abc" };
  const details = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ post: { ...result, content: "wrong" } }))
    .mockResolvedValueOnce(Response.json({ post: result }));
  vi.stubGlobal("fetch", details);
  await resolveIssue(ctx, store);
  expect(store.digestIssues.open()).toHaveLength(1);
  await resolveIssue(ctx, store);
  expect(store.digestIssues.open()).toHaveLength(0);
  expect(store.isPublishedUrl(news[0]!.url)).toBe(true);
  expect(publish).toHaveBeenCalledOnce();
  const queued = store.channelQueue.list().map(({ candidate }) => candidate);
  expect(queued.map(({ sourceTitle }) => sourceTitle)).toEqual(["b", "c", "a"]);
  expect(queued[2]?.sourceHtml).toContain('<a href="https://example.org/issue">GitHub</a>');
});
it("keeps feedback separate from aggregate metrics and rejects stale votes", async () => {
  const { editorial } = store;
  expect(editorial.update(1, "lead")).toBe(true);
  expect(editorial.update(1, null, "проверить")).toBe(true);
  expect(editorial.update(1, "keep")).toBe(true);
  expect(editorial.feedback(1)).toMatchObject({ vote: "keep", comment: "проверить" });
  const original = CONFIG.DIGEST_EDITORIAL;
  try {
    CONFIG.DIGEST_EDITORIAL = "on";
    expect((await selectBatch(store.listDigestQueue(), store))[0]?.id).toBe(1);
  } finally {
    CONFIG.DIGEST_EDITORIAL = original;
  }
  const id = store.digestIssues.begin("2026-12-01", [1, 2, 3, 4], post)!;
  expect(editorial.update(1, "repeat")).toBe(false);
  store.digestIssues.confirm(id, "blog");
  expect(editorial.followups("2026-12-08")[0]?.post_id).toBe("blog");
  expect(editorial.measure("blog", "telegram", 24, 200, null, null)).toBe(true);
  expect(editorial.metrics()[0]?.rate).toBeNull();
  expect(editorial.measure("blog", "telegram", 24, 200, 3, null)).toBe(true);
  expect(editorial.metrics()[0]).toMatchObject({ n: 1, rate: 15, clicks: null });
});

it("breaks editorial ties by source time and keeps legacy queue order when disabled", async () => {
  const original = CONFIG.DIGEST_EDITORIAL;
  try {
    const newest = Date.parse("2026-12-19T15:00:00Z");
    for (let i = 0; i < 40; i += 1) {
      const url = `https://news.example/${i}`;
      const id = store.insertCollected({
        dedupKey: url,
        url,
        title: "Заметка",
        snippet: "Текст",
        feedTitle: "Автор",
        publishedAt: newest - i * 60000,
        imageUrl: null,
        imageUrls: [],
      })!;
      store.queueForDigest(id);
    }
    const queue = store.listDigestQueue();
    CONFIG.DIGEST_EDITORIAL = "off";
    expect((await selectBatch(queue, store))[0]?.id).toBe(44);
    CONFIG.DIGEST_EDITORIAL = "on";
    const selected = await selectBatch(queue, store);
    expect(selected.map((c) => c.id)).toEqual(Array.from({ length: 15 }, (_, i) => i + 5));
    expect(selected[0]?.publishedAt).toBe(newest);
    expect((await selectBatch(queue.slice(-4), store)).map((c) => c.id)).toEqual([4, 3, 2, 1]);
  } finally {
    CONFIG.DIGEST_EDITORIAL = original;
  }
});

it.each(["dull", "research", "repeat"] as const)(
  "blocks a late %s vote before claiming a preview",
  async (vote) => {
    const original = CONFIG.DIGEST_EDITORIAL;
    try {
      CONFIG.DIGEST_EDITORIAL = "on";
      const flow = createDigestPostFlow(bot, store);
      const publish = vi.spyOn(blog, "publishToBlog").mockResolvedValue({ postId: "blog" });
      await flow.runDigestPost();
      const data = sendMessage.mock.calls[0]![2].reply_markup.inline_keyboard[0][0].callback_data;
      expect(store.editorial.update(1, vote)).toBe(true);
      await flow.onDigestPostCallback(context(data));
      expect(publish).not.toHaveBeenCalled();
      expect(store.digestIssues.open()).toHaveLength(0);
      expect(store.listDigestQueue()).toHaveLength(4);
      expect(store.editorial.update(1, "keep")).toBe(true);
      await flow.runDigestPost();
      expect(store.editorial.update(4, vote)).toBe(true);
      await flow.onDigestPostCallback(
        context(sendMessage.mock.calls.at(-1)![2].reply_markup.inline_keyboard[0][0].callback_data),
      );
      expect(publish).toHaveBeenCalledOnce();
    } finally {
      CONFIG.DIGEST_EDITORIAL = original;
    }
  },
);

it("keeps tests and new versions but excludes repeat launch headlines from other feeds", async () => {
  const old = CONFIG.DIGEST_EDITORIAL;
  try {
    CONFIG.DIGEST_EDITORIAL = "on";
    const base = store.listDigestQueue()[0]!;
    const titles = [
      "Google выпустила Gemini Helium",
      "Gemini Helium is available today, replacing Gemini 4 Hydrogen",
      "Проверяем Gemini Helium на своих задачах",
      "Google представила Nano Banana 3",
      "Introducing Nano Banana 3",
      "Google представила Nano Banana 3 Pro",
      "Google выпустила инструкцию для Gemini Helium",
    ];
    const queue = titles.map((sourceTitle, i) => ({
      ...base,
      id: 100 + i,
      sourceTitle,
      sourceUrl: `https://example.org/article/${i}`,
    }));
    vi.spyOn(store, "listRecentReleases").mockReturnValue([queue[0]!]);
    const selected = (await selectBatch(queue.slice(1), store)).map((c) => c.sourceTitle);
    expect(selected).toEqual(expect.arrayContaining([titles[2], titles[5], titles[6]]));
    expect(selected).not.toContain(titles[1]);
    expect(selected.filter((t) => t === titles[3] || t === titles[4])).toHaveLength(1);
  } finally {
    CONFIG.DIGEST_EDITORIAL = old;
  }
});
