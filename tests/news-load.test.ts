import Parser from "rss-parser";
import { it, vi, expect, afterEach } from "vitest";

import { fetchHtml } from "../src/feeds/fetchHtml.js";
import { fetchAllFeeds, loadFeedImages } from "../src/feeds/fetchAllFeeds.js";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("limits parallel RSS and image lookups without changing order", async () => {
  const urls = Array.from({ length: 12 }, (_, i) => `https://example.org/${i}`);
  let rss = 0;
  let images = 0;
  let maxRss = 0;
  let maxImages = 0;
  vi.spyOn(Parser.prototype, "parseURL").mockImplementation(async (url) => {
    maxRss = Math.max(maxRss, ++rss);
    await new Promise((resolve) => setTimeout(resolve, url === urls[0] ? 15 : 1));
    rss--;
    return { items: [{ link: url, title: url }] };
  });
  vi.stubGlobal("fetch", async () => {
    maxImages = Math.max(maxImages, ++images);
    await new Promise((resolve) => setTimeout(resolve, 1));
    images--;
    return new Response('<meta property="og:image" content="https://example.org/a.png">', {
      headers: { "content-type": "text/html" },
    });
  });
  const result = await fetchAllFeeds(urls);
  expect(result.map((item) => item.url)).toEqual(urls);
  expect(result.every((item) => item.imageUrl === "https://example.org/a.png")).toBe(true);
  expect([maxRss, maxImages]).toEqual([4, 4]);
});

it("aborts a stalled body after headers", async () => {
  vi.stubGlobal(
    "fetch",
    async (_url: string, { signal }: { signal: AbortSignal }) =>
      new Response(
        new ReadableStream({
          start(controller) {
            signal.addEventListener("abort", () => controller.error(new Error("aborted")));
          },
        }),
        { headers: { "content-type": "text/html" } },
      ),
  );
  await expect(fetchHtml("https://example.org", 100, 10)).rejects.toThrow("aborted");
}, 500);

it("only looks up selected RSS covers, including copies made during deduplication", async () => {
  const urls = ["https://a.org", "https://b.org"];
  vi.spyOn(Parser.prototype, "parseURL").mockResolvedValue({
    items: urls.map((link) => ({ link, title: link })),
  });
  const get = vi.fn(
    async () =>
      new Response('<meta property="og:image" content="https://a.org/cover">', {
        headers: { "content-type": "text/html" },
      }),
  );
  vi.stubGlobal("fetch", get);
  const pending = new Set<string>();
  const items = await fetchAllFeeds(["https://a.org/rss"], pending);
  expect(get).not.toHaveBeenCalled();
  const selected = { ...items[0]! };
  await loadFeedImages([selected, { ...selected, dedupKey: "social:123" }], pending);
  expect(get).toHaveBeenCalledTimes(1);
  expect(selected.imageUrl).toBe("https://a.org/cover");
});

it("clips the last HTML chunk at the byte limit", async () => {
  vi.stubGlobal(
    "fetch",
    async () => new Response("abcde", { headers: { "content-type": "text/html" } }),
  );
  expect(await fetchHtml("https://example.org", 3)).toBe("abc");
});
