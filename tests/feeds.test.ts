import { it, vi, expect, describe, afterEach, beforeEach } from "vitest";

import { DEEPMIND_FEED_URL } from "../src/feeds/defaultFeedUrls.js";

// Mock rss-parser: the default export is a Parser class whose instances expose
// parseURL. We control parseURL per-test via the shared mock below.
const parseURL = vi.fn();
const fetchSocialSources = vi.fn(async () => [] as import("../src/types.js").FeedItem[]);
vi.mock("../src/socialSources/fetchSocialSources.js", () => ({
  fetchSocialSources: () => fetchSocialSources(),
}));
vi.mock("rss-parser", () => ({
  default: class {
    parseURL = parseURL;

    parseString = parseURL;
  },
}));

// No real network: fetchAllFeeds calls fetchOgImage for items without a cover.
vi.mock("../src/feeds/scrapeOgImage.js", () => ({
  fetchOgImage: vi.fn().mockResolvedValue(null),
}));

// Import AFTER the mock is registered.
const { fetchAllFeeds } = await import("../src/feeds/index.js");

beforeEach(() => {
  // Keep the native XML reader and Open Graph lookups offline.
  vi.stubGlobal("fetch", async (url: string) =>
    url === DEEPMIND_FEED_URL
      ? new Response("<rss/>", { headers: { "Content-Type": "application/xml" } })
      : new Response("<html/>", { headers: { "Content-Type": "text/html" } }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  parseURL.mockReset();
  fetchSocialSources.mockReset();
  fetchSocialSources.mockResolvedValue([]);
});

describe("fetchAllFeeds", () => {
  it("includes social sources for the regular sweep and leaves explicit RSS lists isolated", async () => {
    parseURL.mockResolvedValue({ title: "RSS", items: [] });
    const item = {
      dedupKey: "x:123",
      url: "https://x.com/ollama/status/123",
      title: "Model available locally",
      snippet: "Local usage",
      feedTitle: "X · @ollama",
      imageUrl: null,
      imageUrls: [],
      publishedAt: Date.now(),
    };
    fetchSocialSources.mockResolvedValue([item]);
    expect(await fetchAllFeeds()).toEqual([item]);
    expect(fetchSocialSources).toHaveBeenCalledTimes(1);
    fetchSocialSources.mockClear();
    expect(await fetchAllFeeds(["https://feed.one/rss"])).toEqual([]);
    expect(fetchSocialSources).not.toHaveBeenCalled();
  });
  it("normalizes items: dedupKey, title, snippet, feedTitle", async () => {
    parseURL.mockResolvedValueOnce({
      title: "My Feed",
      items: [
        {
          title: "Headline",
          link: "https://example.com/a?utm_source=x",
          guid: "https://example.com/a",
          contentSnippet: "<b>Body</b> text",
        },
      ],
    });

    const items = await fetchAllFeeds(["https://feed.one/rss"]);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      dedupKey: "https://example.com/a",
      title: "Headline",
      snippet: "Body text",
      feedTitle: "My Feed",
    });
  });

  it("parses publishedAt from isoDate (epoch ms), null when absent", async () => {
    parseURL.mockResolvedValueOnce({
      title: "Feed",
      items: [
        {
          title: "Dated",
          link: "https://example.com/d",
          guid: "https://example.com/d",
          isoDate: "2026-06-20T10:00:00.000Z",
        },
        { title: "Undated", link: "https://example.com/u", guid: "https://example.com/u" },
      ],
    });
    const items = await fetchAllFeeds(["https://feed.one/rss"]);
    expect(items[0]?.publishedAt).toBe(Date.parse("2026-06-20T10:00:00.000Z"));
    expect(items[1]?.publishedAt).toBeNull();
  });

  it("extracts a cover image from an RSS enclosure", async () => {
    parseURL.mockResolvedValueOnce({
      title: "Feed",
      items: [
        {
          title: "With image",
          link: "https://example.com/a",
          guid: "https://example.com/a",
          enclosure: { url: "https://cdn.example.com/pic.jpg", type: "image/jpeg" },
        },
      ],
    });
    const items = await fetchAllFeeds(["https://feed.one/rss"]);
    expect(items[0]?.imageUrl).toBe("https://cdn.example.com/pic.jpg");
  });

  it("extracts a cover image from media:content", async () => {
    parseURL.mockResolvedValueOnce({
      title: "Feed",
      items: [
        {
          title: "Media item",
          link: "https://example.com/b",
          guid: "https://example.com/b",
          mediaContent: [{ $: { url: "https://cdn.example.com/m.jpg", medium: "image" } }],
        },
      ],
    });
    const items = await fetchAllFeeds(["https://feed.one/rss"]);
    expect(items[0]?.imageUrl).toBe("https://cdn.example.com/m.jpg");
  });

  it("leaves imageUrl null when no image is present", async () => {
    parseURL.mockResolvedValueOnce({
      title: "Feed",
      items: [{ title: "No image", link: "https://example.com/c", guid: "https://example.com/c" }],
    });
    const items = await fetchAllFeeds(["https://feed.one/rss"]);
    expect(items[0]?.imageUrl).toBeNull();
    expect(items[0]?.imageUrls).toEqual([]);
  });

  it("collects body <img> URLs into imageUrls, cover first, deduped", async () => {
    parseURL.mockResolvedValueOnce({
      title: "Feed",
      items: [
        {
          title: "Rich body",
          link: "https://example.com/d",
          guid: "https://example.com/d",
          enclosure: { url: "https://cdn.example.com/cover.jpg", type: "image/jpeg" },
          // content:encoded → mapped to contentEncoded by the custom field
          contentEncoded:
            'Intro <img src="https://cdn.example.com/cover.jpg"> dup cover ' +
            '<img src="https://cdn.example.com/in1.png" alt="x"> middle ' +
            "<img src='https://cdn.example.com/in2.webp'> and a relative " +
            '<img src="/local/rel.gif"> that must be dropped.',
        },
      ],
    });
    const items = await fetchAllFeeds(["https://feed.one/rss"]);
    expect(items[0]?.imageUrl).toBe("https://cdn.example.com/cover.jpg");
    expect(items[0]?.imageUrls).toEqual([
      "https://cdn.example.com/cover.jpg", // cover first, only once despite the dup
      "https://cdn.example.com/in1.png",
      "https://cdn.example.com/in2.webp",
      // '/local/rel.gif' dropped — not absolute http(s)
    ]);
  });

  it("skips items with no stable identifier and no title", async () => {
    parseURL.mockResolvedValueOnce({
      title: "Feed",
      items: [
        { title: "No link no guid" }, // no dedup key → skipped
        { link: "https://example.com/b", guid: "https://example.com/b" }, // no title → skipped
        { title: "Good", link: "https://example.com/c", guid: "https://example.com/c" },
      ],
    });

    const items = await fetchAllFeeds(["https://feed.one/rss"]);
    expect(items.map((i) => i.title)).toEqual(["Good"]);
  });

  it("isolates a failing feed — one bad feed does not abort the batch", async () => {
    parseURL
      .mockRejectedValueOnce(new Error("boom")) // first feed fails
      .mockResolvedValueOnce({
        title: "OK Feed",
        items: [{ title: "Survived", link: "https://example.com/ok", guid: "g-ok" }],
      });

    const items = await fetchAllFeeds(["https://bad.feed/rss", "https://ok.feed/rss"]);
    expect(items.map((i) => i.title)).toEqual(["Survived"]);
  });

  it("returns empty when every feed fails", async () => {
    parseURL.mockRejectedValue(new Error("down"));
    const items = await fetchAllFeeds(["https://a/rss", "https://b/rss"]);
    expect(items).toEqual([]);
  });
});
