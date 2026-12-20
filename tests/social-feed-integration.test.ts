import { vi, it, expect, afterEach } from "vitest";

import { LATENT_SPACE_FEED_URL } from "../src/feeds/defaultFeedUrls.js";
import { fetchAllFeeds, loadFeedImages } from "../src/feeds/fetchAllFeeds.js";

vi.mock("../src/config.js", () => ({
  CONFIG: {
    RSS_FEEDS: "https://www.latent.space/feed,https://www.reddit.com/r/LocalLLaMA/.rss",
    X_SOURCE_ACCOUNTS: "",
    REDDIT_SOURCE_COMMUNITIES: "LocalLLaMA",
    DIGEST_X_THREADS: "on",
  },
}));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("shares Latent Space with regular RSS and never downloads a Reddit feed or images", async () => {
  const discussion = "https://www.reddit.com/r/LocalLLaMA/comments/1yn7c5u/";
  const url = "https://latent.space/p/issue/";
  const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
  const request = vi.fn(async (value: string) => {
    if (value === LATENT_SPACE_FEED_URL)
      return new Response(
        `<rss version="2.0"><channel><title>Press</title><item><title>A roundup</title><link>${
          url
        }</link><pubDate>${new Date(
          Date.now() - 60000,
        ).toUTCString()}</pubDate><description><![CDATA[<p><a href="${
          discussion
        }">A topic</a></p>]]></description></item></channel></rss>`,
      );
    return new Response("", { status: 503 });
  });
  vi.stubGlobal("fetch", request);
  const pending = new Set<string>();
  const items = await fetchAllFeeds(undefined, pending);
  expect(items.map((i) => i.url)).toEqual([url, discussion]);
  expect(pending.has("t3_1yn7c5u")).toBe(false);
  await loadFeedImages([items[1]!]);
  expect(request.mock.calls.map(([u]) => new URL(u).hostname).sort()).toEqual([
    "buttondown.com",
    "hn.algolia.com",
    "latent.space",
  ]);
  expect(warning.mock.calls.flat().join(" ")).toContain("REDDIT_SOURCE_COMMUNITIES");
});
