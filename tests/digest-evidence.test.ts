import { it, vi, expect, describe, afterEach } from "vitest";

import { CONFIG } from "../src/config.js";
import { humanizeText } from "../src/llm/humanize.js";
import { CandidateStore } from "../src/store/index.js";
import { digestContext } from "../src/llm/digestPostPrompt.js";
import { buildDigestPost } from "../src/llm/buildDigestPost.js";
import { completeChatJson } from "../src/llm/chatCompletion.js";
import { sameDigestFacts, checkDigestEvidence } from "../src/llm/digestEvidence.js";

import type { Candidate } from "../src/types.js";

vi.mock("../src/llm/humanize.js", () => ({ humanizeText: vi.fn() }));
vi.mock("../src/llm/chatCompletion.js", () => ({ completeChatJson: vi.fn() }));

const candidates = Array.from({ length: 10 }, (_, i) => ({
  sourceUrl: `https://news.example/${i}`,
  sourceTitle: "Тест модели",
  snippet: i === 0 ? "v1.10, $20, +12%, 64 теста." : "Обновление за 500 мс.",
})) as Candidate[];

const post = {
  title: "Обновление модели",
  intro: "Проверили 64 теста.",
  sections: {
    hot: [{ url: candidates[0]!.sourceUrl, headline: "v1.10", note: "Цена $20." }],
    news: candidates
      .slice(1, 3)
      .map((c) => ({ url: c.sourceUrl, headline: "Обновление", note: "За 500 мс." })),
    materials: [],
    cases: [],
  },
};
function approval(length: number) {
  return JSON.stringify({
    title: post.title,
    intro: post.intro,
    checks: Array.from({ length }, (_, i) => ({
      id: i + 1,
      action: "keep",
      support: candidates[i]!.snippet,
    })),
  });
}
const { items } = digestContext(candidates, [], [], false);

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

describe("evidence for the daily post", () => {
  it.each([
    ["$20", "€20"],
    ["Price $20", "Price $20 billion"],
    ["20 million tokens", "20 billion tokens"],
    ["20 миллионов рублей", "20 миллиардов рублей"],
    ["20 миллионов рублей", "20 миллионов долларов"],
    ["v1.10", "v1.1"],
    ["500 мс", "500 с"],
    ["54.6 tok/s", "54.6 токена"],
    ["45 токенов в минуту", "45 токенов в секунду"],
    ["на двенадцать минут", "12-секундный"],
    ["на сто двенадцать минут", "12-минутный"],
    ["на 12 часов", "12-минутный"],
    ["60 tokens", "60 запросов"],
    ["20%", "20 процентных пунктов"],
    ["$20 per month", "20 долларов в день"],
    ["$20M", "$20"],
    ["500 к вечеру", "500K"],
    ["в два раза", "в 4 раза"],
    ["3,76×", "в 3,67 раза"],
    ["3,76×", "3,76%"],
    ["Версия 1.10 с новым API", "Версия 1.1 с новым API"],
    ["500K токенов", "500K запросов"],
    ["5B parameters", "5 млн параметров"],
    ["+12%", "-12%"],
    ["64 теста", "тесты"],
  ])("protects %s from %s", (source, changed) => {
    expect(sameDigestFacts(source, changed)).toBe(false);
  });

  it.each([
    ["GPT-6 с новым API", "GPT-6 получил API"],
    ["$20M", "20 млн долларов"],
    ["5B parameters", "5 млрд параметров"],
    ["60 tokens", "60 токенов"],
    ["$20 per month", "20 долларов в месяц"],
    ["$3 billion a year", "$3 billion в год"],
    ["GTX 1070 на 8 ГБ", "GTX 1070 с 8 ГБ"],
    ["20 percentage points", "20 процентных пунктов"],
    ["500 с", "500 секунд"],
    ["Сходство 0,9999996 с оригиналом", "Сходство 0.9999996"],
    ["Время 0,25 с на запрос", "0.25 секунды на запрос"],
    ["500к контекста", "500K контекста"],
    ["в два или четыре раза", "в 2 или 4 раза"],
    ["в два раза", "в 2 раза"],
    ["3,2&nbsp;секунды", "3,2 секунды"],
    ["+0.08 с интервалом", "+0,08"],
    ["0.4B с нуля", "0.4B"],
    ["45 ток/сек", "45 токенов в секунду"],
    ["54.6 tok/s", "54.6 токена/с"],
    ["54.6 tokens per second", "54.6 токена в секунду"],
    ["на двенадцать минут", "12-минутный стресс-тест"],
    ["за пять секунд", "5-секундная задержка"],
    ["за 30 с до конца", "за 30 секунд до конца"],
    ["скорость выросла (3,76×)", "в 3,76 раза быстрее"],
    ["Up to 4.5x faster", "до 4,5 раза быстрее"],
    ["$2.20 per task", "2,20 $ за задачу"],
  ])("recognises equivalent facts in %s and %s", (source, translated) => {
    expect(sameDigestFacts(source, translated)).toBe(true);
  });

  it("only expands a bare B attached to a model size as a parameter count", () => {
    const source = structuredClone(items);
    const first = source[0]!;
    const size = "Русскоязычная модель генерации изображений 0.4B (Sana-DiT)";
    const summary = { ...post, title: "Модель на 0.4B параметров" };
    first.title = size;
    expect(() => checkDigestEvidence(summary, source)).not.toThrow();
    for (const title of [
      "Бюджет модели $0.4B",
      "Модель 0.4B токенов",
      "Трафик 0.4B",
      "Модель 4B",
    ]) {
      first.title = title;
      expect(() => checkDigestEvidence(summary, source)).toThrow(/0.4billionparameters/);
    }
  });

  it("reads a context size as tokens, but no other bare million", () => {
    const source = structuredClone(items);
    const summary = { ...post, title: "Контекстное окно 1M токенов" };
    source[0]!.title = "Opus keeps its price, with 1M context";
    expect(() => checkDigestEvidence(summary, source)).not.toThrow();
    for (const title of ["1M users", "2M context", "$1M context", "1 context window"]) {
      source[0]!.title = title;
      expect(() => checkDigestEvidence(summary, source)).toThrow(/1milliontokens/);
    }
  });

  it("shares the unit of a range with its first figure only", () => {
    const source = structuredClone(items);
    const summary = { ...post, title: "Было 2,52 ток/с" };
    for (const title of ["с 2,52 до 9,48 ток/с", "2.52–9.48 tokens per second"]) {
      source[0]!.title = title;
      expect(() => checkDigestEvidence(summary, source)).not.toThrow();
    }
    for (const title of [
      "версия 2,52 и 9,48 ток/с",
      "с 2,52 до 9,48 мс",
      "$2,52 до 9,48 ток/с",
      "2,52 — 9,48 ток/с",
    ]) {
      source[0]!.title = title;
      expect(() => checkDigestEvidence(summary, source)).toThrow(/2.52tokens/);
    }
  });

  it("uses only the linked article and checks both summary fields against included sources", () => {
    checkDigestEvidence(post, items);
    const wrong = structuredClone(post);
    wrong.sections.hot[0]!.note = "За 500 мс.";
    expect(() => checkDigestEvidence(wrong, items)).toThrow(/500/);
    const extra = [...items, { ...items[0]!, url: "https://other.example/", snippet: "$91" }];
    for (const field of ["title", "intro"]) {
      expect(() => checkDigestEvidence({ ...post, [field]: "Цена $91" }, extra)).toThrow(/91/);
    }
  });

  it("can cite related material but cannot cite omitted text or a numeric URL", () => {
    const changed = structuredClone(items);
    changed[0]!.relatedSources.push({
      title: "Цена",
      url: "https://other.example/99",
      snippet: "$41",
      sourceName: "Other",
    });
    checkDigestEvidence({ ...post, intro: "Цена $41" }, changed);
    expect(() => checkDigestEvidence({ ...post, intro: "Цена $99" }, changed)).toThrow(/99/);
    const { items: trimmed } = digestContext(
      [{ ...candidates[0]!, snippet: `${"a".repeat(401)}$20` }],
      [],
      [],
      false,
    );
    expect(trimmed[0]!.snippet).toHaveLength(400);
  });

  it("retains both kinds of recent history even after a busy week", () => {
    const history = Array.from({ length: 30 }, (_, i) => ({
      url: `https://archive.example/${i}`,
      headline: "Старый факт",
    }));
    const context = digestContext([], candidates, history, true);
    expect(context.user).toContain("Старый факт");
    expect(context.user).toContain("Тест модели");
  });

  it("bounds escaped source inputs and checks the exact excerpt used", () => {
    const long = candidates.map((c) => ({ ...c, snippet: `${c.snippet} ${"<".repeat(900)}$91` }));
    const { user, items: shown } = digestContext(long, [], [], true);
    expect(user.length).toBeLessThan(32000);
    expect(user).not.toContain("$91");
    expect(() => checkDigestEvidence({ ...post, intro: "$91" }, shown)).toThrow(/91/);
    expect(() =>
      digestContext([{ ...long[0]!, sourceTitle: "a".repeat(32001) }], [], [], true),
    ).toThrow(/лимит/);
  });

  it("adds published entries to history without treating them as current sources", () => {
    const history = [{ url: "https://archive.example/", headline: "Старый факт", note: "Вчера" }];
    const context = digestContext(candidates, [], history, false);
    expect(context.user).toContain("Старый факт");
    expect(context.items.some((item) => item.url === history[0]!.url)).toBe(false);
  });

  it("rejects number drift in the regular style pass", async () => {
    const store = new CandidateStore(":memory:");
    try {
      vi.mocked(completeChatJson).mockResolvedValue(JSON.stringify(post));
      vi.mocked(humanizeText).mockImplementation(async (line) =>
        line.replace("64", "65").replace("$20", "€20").replace("мс", "секунд"),
      );
      expect(await buildDigestPost(candidates, store)).toEqual(post);
      expect(humanizeText).toHaveBeenCalledTimes(4);
    } finally {
      store.close();
    }
  });

  it("binds numbered excerpts to the original URL and refuses missing evidence", async () => {
    const store = new CandidateStore(":memory:");
    const old = CONFIG.DIGEST_EDITORIAL;
    try {
      CONFIG.DIGEST_EDITORIAL = "on";
      const entries = [1, 2, 3].map((sourceId) => ({
        sourceId,
        headline: "Обновление",
        evidence: { kind: "test", quoteId: 2 },
      }));
      const output = { ...post, sections: { hot: [], news: entries, materials: [], cases: [] } };
      vi.mocked(completeChatJson)
        .mockResolvedValueOnce(JSON.stringify(output))
        .mockResolvedValueOnce(approval(3));
      const result = await buildDigestPost(candidates, store);
      expect(result.sections.news[0]).toMatchObject({
        url: candidates[0]!.sourceUrl,
        evidence: { quote: candidates[0]!.snippet, conditions: "", limitation: "" },
      });
      const bad = structuredClone(output);
      bad.sections.news[0]!.evidence.quoteId = 999;
      vi.mocked(completeChatJson).mockResolvedValue(JSON.stringify(bad));
      await expect(buildDigestPost(candidates, store)).rejects.toThrow();
      expect(completeChatJson).toHaveBeenCalledTimes(4);
      vi.mocked(completeChatJson)
        .mockResolvedValueOnce(JSON.stringify(bad))
        .mockResolvedValueOnce(JSON.stringify(output))
        .mockResolvedValueOnce(approval(3));
      await expect(buildDigestPost(candidates, store)).resolves.toEqual(result);
    } finally {
      CONFIG.DIGEST_EDITORIAL = old;
      store.close();
    }
  });

  it("fact-checks the draft without an extra stylistic rewrite", async () => {
    const store = new CandidateStore(":memory:");
    const old = CONFIG.DIGEST_EDITORIAL;
    try {
      CONFIG.DIGEST_EDITORIAL = "on";
      const full = structuredClone(post);
      full.sections.news = candidates
        .slice(1)
        .map((c) => ({ url: c.sourceUrl, headline: "Обновление", note: "За 500 мс." }));
      expect(() => checkDigestEvidence(full, items, true)).toThrow(/фрагмента/);
      for (const entry of Object.values(full.sections).flat()) {
        const quote = items.find((item) => item.url === entry.url)!.snippet;
        Object.assign(entry, { evidence: { kind: "test", quote, conditions: "", limitation: "" } });
      }
      vi.mocked(completeChatJson).mockResolvedValue(JSON.stringify(full));
      await expect(buildDigestPost(candidates, store)).rejects.toThrow();
      vi.mocked(completeChatJson).mockClear();
      const indexed = JSON.stringify(full, (_key, value: unknown) => {
        if (!value || typeof value !== "object" || !("url" in value)) return value;
        const sourceId = items.findIndex((i) => i.url === value.url) + 1;
        return { ...value, sourceId, evidence: { kind: "test", quoteId: 2 } };
      });
      vi.mocked(completeChatJson)
        .mockResolvedValueOnce(indexed)
        .mockResolvedValueOnce(approval(candidates.length));
      vi.mocked(humanizeText).mockImplementation(async (line) =>
        line.replace("64", "65").replace("$20", "€20").replace("мс", "секунд"),
      );
      expect(await buildDigestPost(candidates, store)).toEqual(full);
      expect(humanizeText).not.toHaveBeenCalled();
      expect(completeChatJson).toHaveBeenCalledTimes(2);
      const review = vi.mocked(completeChatJson).mock.calls[1]![2];
      expect(review.user).toContain(candidates[0]!.snippet);
      expect(review.user).not.toContain(candidates[0]!.sourceUrl);
      expect(review.temperature).toBe(0);
      expect(review.maxRetries).toBe(0);
      const req = vi.mocked(completeChatJson).mock.calls[0]![2];
      expect(req.maxRetries).toBeLessThanOrEqual(1);
      expect(req.maxTokens).toBeLessThanOrEqual(4096);
      expect(req.user.length + req.system.length).toBeLessThanOrEqual(32000);
      expect(req.signal).toBeInstanceOf(AbortSignal);
      expect(review.signal).toBe(req.signal);
    } finally {
      CONFIG.DIGEST_EDITORIAL = old;
      store.close();
    }
  });
});

it("requires a verdict for every story, pins links and validates the corrected claim", async () => {
  const store = new CandidateStore(":memory:");
  const old = CONFIG.DIGEST_EDITORIAL;
  try {
    CONFIG.DIGEST_EDITORIAL = "on";
    const draft = {
      ...post,
      sections: {
        hot: [],
        news: [1, 2, 3, 4].map((sourceId) => ({
          sourceId,
          headline: "Исходная формулировка",
          evidence: { kind: "test", quoteId: 2 },
        })),
        materials: [],
        cases: [],
      },
    };
    const check = (checks: unknown[]) => {
      vi.mocked(completeChatJson)
        .mockResolvedValueOnce(JSON.stringify(draft))
        .mockResolvedValue(
          JSON.stringify({ title: post.title, intro: "В примере 64 теста.", checks }),
        );
      return buildDigestPost(candidates, store);
    };
    const fixed = {
      id: 1,
      action: "edit",
      support: "64 теста",
      headline: "Сбой пропустили 64 теста",
      url: "https://bad.example",
    };
    const other = [
      { id: 2, action: "keep", support: "за 500 мс" },
      { id: 3, action: "keep", support: "за 500 мс" },
      { id: 4, action: "drop" },
    ];
    const verified = await check([fixed, ...other]);
    expect(verified.sections.news).toHaveLength(3);
    expect(verified.sections.news[0]).toMatchObject({
      url: candidates[0]!.sourceUrl,
      headline: fixed.headline,
    });
    expect(verified.sections.news[0]!.evidence?.quote).toBe(candidates[0]!.snippet);
    await expect(check([{ ...fixed, support: " " }, ...other])).rejects.toThrow();
    await expect(check([{ id: 1, action: "keep" }, ...other])).rejects.toThrow();
    await expect(check(other)).rejects.toThrow();
    await expect(check([fixed, ...other, fixed])).rejects.toThrow();
    await expect(check([{ ...fixed, headline: "65 тестов" }, ...other])).rejects.toThrow(/65/);
    vi.mocked(completeChatJson).mockClear();
    await expect(check([{ id: 1, action: "drop" }, ...other])).rejects.toThrow(/мало материалов/);
    expect(completeChatJson).toHaveBeenCalledTimes(2);
  } finally {
    CONFIG.DIGEST_EDITORIAL = old;
    store.close();
  }
});

it("asks once more when the review omits a headline or adds an unsupported figure", async () => {
  const store = new CandidateStore(":memory:");
  const old = CONFIG.DIGEST_EDITORIAL;
  try {
    CONFIG.DIGEST_EDITORIAL = "on";
    const news = [1, 2, 3].map((sourceId) => ({
      sourceId,
      headline: "Исходная формулировка",
      evidence: { kind: "test", quoteId: 2 },
    }));
    const draft = { ...post, sections: { hot: [], news, materials: [], cases: [] } };
    const reply = (edit: object) => {
      const report = JSON.parse(approval(3));
      report.checks[0] = { id: 1, action: "edit", support: "64 теста", ...edit };
      return JSON.stringify(report);
    };
    const broken = reply({ note: "Проверили 64 теста." });

    vi.mocked(completeChatJson)
      .mockResolvedValueOnce(JSON.stringify(draft))
      .mockResolvedValueOnce(broken)
      .mockResolvedValueOnce(reply({ headline: "Сбой пропустили 64 теста" }));
    const result = await buildDigestPost(candidates, store);
    expect(result.sections.news[0]!.headline).toBe("Сбой пропустили 64 теста");
    expect(completeChatJson).toHaveBeenCalledTimes(3);

    // A figure the source does not have is named in the second request.
    vi.mocked(completeChatJson)
      .mockReset()
      .mockResolvedValueOnce(JSON.stringify(draft))
      .mockResolvedValueOnce(reply({ headline: "Сбой пропустили 65 тестов" }))
      .mockResolvedValueOnce(reply({ headline: "Сбой пропустили 64 теста" }));
    await expect(buildDigestPost(candidates, store)).resolves.toMatchObject({ title: post.title });
    expect(vi.mocked(completeChatJson).mock.calls[2]![2].system).toContain(
      "Not in the source: 65.",
    );

    // Still broken: no issue at all, never the headline the review did not approve.
    vi.mocked(completeChatJson)
      .mockReset()
      .mockResolvedValueOnce(JSON.stringify(draft))
      .mockResolvedValue(broken);
    await expect(buildDigestPost(candidates, store)).rejects.toThrow(/headline/);
    expect(completeChatJson).toHaveBeenCalledTimes(3);
  } finally {
    CONFIG.DIGEST_EDITORIAL = old;
    store.close();
  }
});
