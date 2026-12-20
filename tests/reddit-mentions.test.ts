import { it, vi, expect, afterEach } from "vitest";

import { CandidateStore } from "../src/store/index.js";
import { isReleaseItem } from "../src/llm/detectRelease.js";
import { buildDigestPost } from "../src/llm/buildDigestPost.js";
import { DEFAULT_FEEDS } from "../src/feeds/defaultFeedUrls.js";
import { mergeFeedStories } from "../src/feeds/mergeFeedStories.js";
import { renderDigestMarkdown } from "../src/llm/renderDigestPost.js";
import { fetchTrialSource } from "../src/socialSources/fetchTrialSource.js";
import { compareTrialItems } from "../src/socialSources/compareTrialItems.js";
import { socialSourcesFor } from "../src/socialSources/defaultSocialSources.js";
import { fetchSocialSources } from "../src/socialSources/fetchSocialSources.js";

const now = Date.parse("2026-12-20T08:30:00Z");
const options = { now, since: now - 86400000, timeoutMs: 1000, limit: 30 };
const date = new Date(now - 3600000).toUTCString();
const older = new Date(now - 2 * 86400000).toUTCString();
const article = "https://huggingface.co/example/Model-4";
const issue = "https://latent.space/p/issue";
const daily = "https://buttondown.com/thedailyclaude/archive/daily-claude";
const discussion = "https://www.reddit.com/r/LocalLLaMA/comments/1yn7c5u/abc/";
const source = socialSourcesFor("", "LocalLLaMA")[0]!;
const mention = `<p><a href="${discussion}?utm_source=x"><b>OpenAI released GPT-5</b></a> (Activity: 48): See the <a href="${article}">model card</a>.</p>`;
const entry = (html: string, time = date) =>
  `<item><title>A roundup</title><link>https://latent.space/p/issue/</link><pubDate>${time}</pubDate><description><![CDATA[${html}]]></description></item>`;
const rss = (items: string) =>
  new Response(`<rss version="2.0"><channel><title>Press</title>${items}</channel></rss>`);
function press(stories = entry(mention)) {
  return vi.fn(async (url: string) => {
    const host = new URL(url).hostname;
    if (host === "latent.space") return rss(stories);
    if (host === "buttondown.com")
      return rss(
        entry(
          '<div><a class="dc-link" href="https://reddit.com/r/ClaudeAI/comments/1ymdmbr/title/?utm_source=dc">An API test &amp; limits</a></div><div class="dc-muted" style="color:grey">Developers checked usage.</div><div>Unrelated story</div>',
        ).replace(issue, daily),
      );
    if (host === "hn.algolia.com")
      return Response.json({
        hits: [
          { objectID: "1234567", title: "Second link", url: discussion, created_at_i: now / 1000 },
          {
            objectID: "1234568",
            title: "A user built a tool",
            url: "https://www.reddit.com/r/ClaudeCode/comments/1ymeogt/",
            created_at_i: now / 1000,
          },
          { url: null, title: "no external link" },
        ],
      });
    return new Response("retired", { status: 404 });
  });
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("reads each publisher once for all communities and keeps the original Atom identity", async () => {
  const request = press();
  vi.stubGlobal("fetch", request);
  expect(DEFAULT_FEEDS.some((u) => u.includes("reddit.com"))).toBe(false);
  const sources = socialSourcesFor("", "ClaudeAI,ClaudeCode,LocalLLaMA");
  const items = await fetchSocialSources(sources, now);
  expect(items.map((i) => i.dedupKey).sort()).toEqual(["t3_1ymdmbr", "t3_1ymeogt", "t3_1yn7c5u"]);
  expect(items.find((i) => i.dedupKey === "t3_1yn7c5u")).toMatchObject({
    url: "https://www.reddit.com/r/LocalLLaMA/comments/1yn7c5u/",
    title: "OpenAI released GPT-5",
    publishedAt: now - 3600000,
    feedTitle: expect.stringContaining("Latent Space"),
    externalUrls: [issue, article],
    snippet: expect.stringContaining("model card"),
  });
  expect(items.find((i) => i.dedupKey === "t3_1ymdmbr")?.title).toBe("An API test & limits");
  expect(items.find((i) => i.dedupKey === "t3_1ymdmbr")?.snippet).toContain(
    "Developers checked usage.",
  );
  expect(items.find((i) => i.dedupKey === "t3_1ymdmbr")?.snippet).not.toContain("Unrelated");
  expect(items.find((i) => i.dedupKey === "t3_1ymeogt")?.feedTitle).toContain("Hacker News");
  expect(items.find((i) => i.dedupKey === "t3_1ymeogt")?.externalUrls).toEqual([
    "https://news.ycombinator.com/item?id=1234568",
  ]);
  expect(items.find((i) => i.dedupKey === "t3_1ymdmbr")?.externalUrls).toEqual([daily]);
  await fetchSocialSources(sources, now + 60000);
  expect(request.mock.calls.map(([url]) => new URL(url).hostname).sort()).toEqual([
    "buttondown.com",
    "hn.algolia.com",
    "latent.space",
  ]);
});

it("does not revive an old thread or accept spoofed links, future dates or other communities", async () => {
  const input =
    entry(mention, older) +
    entry(mention.replace("1yn7c5u", "22222"), new Date(now + 10000).toUTCString()) +
    entry(
      mention.replace("1yn7c5u", "33333").replace("www.reddit.com", "www.reddit.com.attacker.test"),
    ) +
    entry(mention.replace("1yn7c5u", "44444").replace("www.reddit.com", "user@www.reddit.com")) +
    entry(mention.replace("1yn7c5u", "55555").replace("LocalLLaMA", "somewhere")) +
    entry(mention.replace("1yn7c5u", "66666"), "missing");
  vi.stubGlobal("fetch", press(input));
  const result = await fetchTrialSource(source, options);
  expect(result.error).toBeUndefined();
  expect(result.items).toEqual([]);
  expect(result.readCount).toBeGreaterThan(0);
});

it("uses separate paragraphs and never promotes a discussion to an urgent model release", async () => {
  vi.stubGlobal(
    "fetch",
    press(entry(mention + mention.replace("1yn7c5u", "99999").replace(article, `${article}-B`))),
  );
  const { items } = await fetchTrialSource(source, options);
  expect(items).toHaveLength(2);
  expect(items[1]?.externalUrls).toEqual([issue, `${article}-B`]);
  expect(isReleaseItem(items[0]!)).toBe(false);
  const original = {
    ...items[0]!,
    dedupKey: article,
    url: article,
    title: "Existing card",
    feedTitle: "Model cards",
    snippet: "Earlier material",
    publishedAt: now - 86400000 * 2,
    externalUrls: [],
  };
  const store = new CandidateStore(":memory:");
  try {
    const merged = mergeFeedStories([original, items[0]!], store);
    expect(merged).toHaveLength(1);
    expect(merged[0]?.publishedAt).toBe(original.publishedAt);
    expect(merged[0]?.relatedSources?.[0]?.dedupKey).toBe("t3_1yn7c5u");
    expect(isReleaseItem(merged[0]!)).toBe(false);
    store.setMockOverride(true);
    const saved = store.get(store.insertCollected(merged[0]!)!)!;
    const text = renderDigestMarkdown(await buildDigestPost([saved], store));
    expect(text).toContain(`[Existing card](${article})`);
    expect(text).toContain(`[r/LocalLLaMA](${items[0]!.url})`);
    expect(text).toContain(`[Latent Space](${issue})`);
  } finally {
    store.close();
  }
});

it("preserves separate topics in one issue, also after storage, and links the actual report", async () => {
  const first = `<p><a href="${discussion}">First topic</a></p>`;
  vi.stubGlobal(
    "fetch",
    press(entry(first + first.replace("1yn7c5u", "99123").replace("First", "Second"))),
  );
  const batch = await fetchTrialSource(source, options);
  const [a, b] = batch.items;
  expect(a?.externalUrls).toEqual([issue]);
  expect(b?.externalUrls).toEqual([issue]);
  expect(
    compareTrialItems([{ ...batch, items: [a!] }], [{ ...batch, items: [b!] }])[0]?.overlap,
  ).toEqual([]);
  const store = new CandidateStore(":memory:");
  try {
    store.setMockOverride(true);
    const stories = mergeFeedStories(batch.items, store);
    expect(stories).toHaveLength(2);
    const saved = store.get(store.insertCollected(stories[0]!)!)!;
    expect(saved.externalUrls).toEqual([issue]);
    expect(mergeFeedStories([b!], store)).toHaveLength(1);
    const text = renderDigestMarkdown(await buildDigestPost([saved], store));
    expect(text).toContain(`](${saved.sourceUrl})`);
    expect(text).toContain(`[Latent Space](${issue})`);
    const forged = { ...saved, externalUrls: ["https://latent.space.attacker.test/p/bad"] };
    expect(renderDigestMarkdown(await buildDigestPost([forged], store))).not.toContain("attacker");
  } finally {
    store.close();
  }
});

it("rejects links attributed to the wrong publication or an untrusted host", async () => {
  vi.stubGlobal(
    "fetch",
    press(
      entry(mention.replace("1yn7c5u", "88778")).replace(issue, daily) +
        entry(mention.replace("1yn7c5u", "88779")).replace(
          issue,
          "https://latent.space.attacker.test/p/bad",
        ),
    ),
  );
  const result = await fetchTrialSource(source, options);
  expect(result.items.map((item) => item.dedupKey)).toEqual(["t3_1yn7c5u"]);
  expect(result.warnings?.join(" ")).toContain("Latent Space");
});

it("keeps a good publisher when the others fail and reports a total outage", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      new URL(url).hostname === "latent.space"
        ? rss(entry(mention))
        : new Response("", { status: 429 }),
    ),
  );
  const partial = await fetchTrialSource(source, options);
  expect(partial.items).toHaveLength(1);
  expect(partial.warnings?.join(" ")).toContain("429");
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("<html>challenge</html>")),
  );
  const unavailable = await fetchTrialSource(source, options);
  expect(unavailable.items).toEqual([]);
  expect(unavailable.error).toBeTruthy();
});
