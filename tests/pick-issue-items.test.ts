import { it, expect, describe, afterEach, beforeEach } from "vitest";

import { CandidateKind } from "../src/enums.js";
import { CandidateStore } from "../src/store/index.js";
import { loadExtraction } from "../src/bot/candidateActions.js";
import { coverageOf } from "../src/channelDigest/launchCoverage.js";
import { queueBlogPost, BLOG_POST_SCORE } from "../src/channelDigest/queueBlogStory.js";
import { pickIssueItems, linkKeysOfCandidate } from "../src/channelDigest/pickIssueItems.js";

import type { QueuedPost } from "../src/store/index.js";
import type { SourceChannel } from "../src/feeds/index.js";

const CHANNELS: SourceChannel[] = [
  { name: "pri", priority: true },
  { name: "reg", priority: false },
  { name: "other", priority: false },
];

let store: CandidateStore;

beforeEach(() => {
  store = new CandidateStore(":memory:");
});

afterEach(() => store.close());

function queue(
  channel: string,
  id: number,
  score: number,
  html = "Текст поста",
  title = `Пост ${id}`,
): void {
  store.channelQueue.add(
    {
      dedupKey: `tg:${channel.toLowerCase()}/${id}`,
      url: `https://t.me/${channel}/${id}`,
      title,
      snippet: html,
      html,
      feedTitle: `@${channel}`,
      imageUrl: null,
      imageUrls: [],
      publishedAt: Date.now(),
      kind: CandidateKind.Channel,
    },
    score,
  );
}

const picked = (isCovered: (key: string) => boolean = () => false, max = 7) =>
  pickIssueItems(store.channelQueue.list(), CHANNELS, isCovered, max).map(
    (p) => p.candidate.dedupKey,
  );

describe("pickIssueItems", () => {
  it("puts priority channels first, then the higher view score", () => {
    queue("reg", 1, 9);
    queue("Pri", 1, 0.5);
    queue("other", 1, 3);
    expect(picked()).toEqual(["tg:pri/1", "tg:reg/1", "tg:other/1"]);
  });

  it("opens with a release from the blog and drops a channel post about the same launch", () => {
    const title = "OpenAI представила GPT-6.2 Terra";
    queue("Pri", 1, 5, "Другая новость");
    queue("Pri", 2, 6, "Пересказ анонса", title);
    store.channelQueue.add(
      {
        dedupKey: "blog:post-1",
        url: "https://openai.com/terra",
        title,
        // An article retells the vendor's tests, a channel post like this would count as a review.
        snippet: "Разработчики проверили модель на своих задачах.",
        feedTitle: "OpenAI",
        imageUrl: null,
        imageUrls: [],
        publishedAt: Date.now(),
      },
      BLOG_POST_SCORE,
    );
    expect(picked()).toEqual(["blog:post-1", "tg:pri/1"]);
  });

  it("knows a blog release by its card when the source's title announces no model", () => {
    const id = store.insertCollected({
      dedupKey: "techcrunch",
      url: "https://techcrunch.com/sol",
      title: "dots, GPT-6.1 Sol и тариф $500",
      snippet: "Текст",
      feedTitle: "TechCrunch",
      imageUrl: null,
      imageUrls: [],
      publishedAt: Date.now(),
      kind: CandidateKind.Release,
    })!;
    store.attachRelease(id, {
      post: {
        title: "GPT-6.1 Sol",
        description: "Описание",
        content: "Текст",
        tags: [],
        metaTitle: "GPT-6.1 Sol",
        metaDescription: "Описание",
      },
      release: {
        vendor: "OpenAI",
        model: "GPT",
        version: "6.1 Sol",
        releasedAt: "2026-09-29",
        sourceUrl: "https://openai.com/sol",
        contextTokens: null,
        priceIn: null,
        priceOut: null,
        changes: ["Дешевле"],
        sourceName: null,
      },
    });
    const release = store.get(id)!;
    queueBlogPost(store, release, loadExtraction(store, release)!, "post-1");
    queue("Pri", 1, 5, "Пересказ анонса", "OpenAI выпустила GPT-6.1 Sol");
    expect(picked()).toEqual(["blog-release:post-1:openai|gpt 6.1 sol"]);
  });

  it("holds a story whose link is in an issue with a lost Telegram response", () => {
    queue("Pri", 1, 5, '<a href="https://example.org/issue">Issue</a>');
    const [{ candidate }] = store.channelQueue.list() as [QueuedPost];
    const keys = linkKeysOfCandidate(candidate);
    store.channelQueue.reserve("2027-01-01/morning", [candidate.id], [], [keys]);
    queue("reg", 1, 5, '<a href="https://example.org/issue">Issue</a>');
    expect(picked((key) => coverageOf(store, [key]) !== "clear")).toEqual([]);
  });

  it("takes at most two posts from one channel", () => {
    queue("reg", 1, 4);
    queue("reg", 2, 3);
    queue("reg", 3, 2);
    expect(picked()).toEqual(["tg:reg/1", "tg:reg/2"]);
  });

  it("skips a post that shares an outbound link with a picked one, t.me links aside", () => {
    queue("reg", 1, 5, '<a href="https://ex.com/story">статья</a>');
    queue("other", 1, 3, '<a href="https://ex.com/story/">та же статья</a>');
    queue("other", 2, 2, '<a href="https://t.me/reg/1">пост</a>');
    expect(picked()).toEqual(["tg:reg/1", "tg:other/2"]);
  });

  it("skips a post whose link an earlier issue already covered", () => {
    queue("reg", 1, 5, '<a href="https://ex.com/old">старое</a>');
    queue("reg", 2, 1);
    expect(picked((key) => key === "link:https://ex.com/old")).toEqual(["tg:reg/2"]);
  });

  it("uses explicit launches even across links but keeps a new edition, a test and an integration", () => {
    queue("pri", 1, 3, "Доклад", "Google выпустила Gemini Live 1");
    queue("reg", 2, 8, "Анонс", "Introducing Gemini Live 1");
    queue("reg", 3, 5, "Следующая версия", "Introducing Gemini Live 2");
    queue("other", 4, 4, "Проверила на своей картинке", "Google выпустила Gemini Live 1");
    queue("other", 5, 3, "Обновление", "Мой инструмент теперь поддерживает Gemini Live 1");
    expect(picked()).toEqual(["tg:pri/1", "tg:reg/3", "tg:other/4", "tg:other/5"]);
    expect(picked((k) => k === "tg-launch:google|gemini live 1")).toEqual([
      "tg:reg/3",
      "tg:other/4",
      "tg:other/5",
    ]);
  });

  it("keeps a personal report about multiple models after an announcement", () => {
    queue("pri", 1, 3, "Опыт", "Вышли GPT-6.2 Astra и Sol, и я проверил обе");
    queue("other", 2, 2, "Опыт", "Вышли GPT-6.2 Astra и Sol, и я попросил Астру сделать красиво");
    queue("reg", 3, 5, "Анонс", "OpenAI выпустила GPT-6.2 Astra");
    expect(picked((k) => k === "tg-launch:openai|gpt 6.2 astra")).toEqual([
      "tg:pri/1",
      "tg:other/2",
    ]);
  });

  it("recognizes an API announcement and a vendor comparison but preserves a joint launch", () => {
    queue(
      "pri",
      1,
      3,
      "В таблице компании модель обошла конкурентов.",
      "Alibaba выпустили Qwen4-Max",
    );
    queue("other", 2, 4, "Новый интерфейс", "Google выпустила Gemini Live 1 и API");
    queue("reg", 3, 5, "Две версии", "Google выпустила Gemini Live 1 и Gemini Live 2");
    expect(
      picked((k) => k === "tg-launch:google|gemini live 1" || k === "tg-launch:alibaba|qwen 4 max"),
    ).toEqual(["tg:reg/3"]);
  });

  it("stops at the maximum", () => {
    for (let i = 1; i <= 10; i += 1) queue(`ch${i}`, 1, i);
    expect(picked()).toHaveLength(7);
    expect(picked(() => false, 3)).toEqual(["tg:ch10/1", "tg:ch9/1", "tg:ch8/1"]);
  });
});
