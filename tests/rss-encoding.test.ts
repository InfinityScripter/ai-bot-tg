import type { AddressInfo } from "node:net";

import Parser from "rss-parser";
import { once } from "node:events";
import { gzipSync } from "node:zlib";
import { createServer } from "node:http";
import { it, vi, expect, afterEach } from "vitest";

import { fetchAllFeeds } from "../src/feeds/fetchAllFeeds.js";
import { mapFeed, rssParser, parseFeedUrl } from "../src/feeds/parseFeed.js";

it("reads feeds that default to gzip unless the client requests plain XML", async () => {
  const url = "https://example.org/blog/model";
  const xml = `<rss version="2.0"><channel><title>AI</title><item>
    <title>Новая модель</title><link>${url}</link></item></channel></rss>`;
  const server = createServer((req, res) => {
    res.setHeader("Content-Type", "application/xml");
    if (req.headers["accept-encoding"] === "identity") {
      res.end(xml);
    } else {
      res.setHeader("Content-Encoding", "gzip");
      res.end(gzipSync(xml));
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const { port } = server.address() as AddressInfo;
    const feed = await parseFeedUrl(`http://127.0.0.1:${port}/blog/rss.xml`);
    expect(mapFeed(feed)).toMatchObject([{ title: "Новая модель", url }]);
  } finally {
    server.close();
    await once(server, "close");
  }
});

const deepMind = "https://deepmind.google/blog/rss.xml";
const article = "https://deepmind.google/blog/model/";
const feedXml = `<rss version="2.0"><channel><title>DeepMind</title><item>
  <title>New model</title><link>${article}</link></item></channel></rss>`;

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("reads DeepMind even when the server ignores identity, without fetching each article", async () => {
  const server = createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "application/xml", "Content-Encoding": "gzip" });
    res.end(gzipSync(feedXml));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const { port } = server.address() as AddressInfo;
    const local = `http://127.0.0.1:${port}/blog/rss.xml`;
    const nativeFetch = globalThis.fetch;
    const read = vi.fn((_url: string, init?: RequestInit) => nativeFetch(local, init));
    vi.stubGlobal("fetch", read);
    const parse = vi.spyOn(Parser.prototype, "parseURL");
    const pending = new Set<string>();
    const items = await fetchAllFeeds([deepMind], pending);
    expect(pending.size).toBe(0);
    expect(parse).not.toHaveBeenCalled();
    expect(items).toMatchObject([{ title: "New model", url: article, imageUrl: null }]);
    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith(
      deepMind,
      expect.objectContaining({ redirect: "error", signal: expect.any(AbortSignal) }),
    );
  } finally {
    server.close();
    await once(server, "close");
  }
});

it.each([
  ["HTTP error", 503, "application/xml", feedXml],
  ["unexpected type", 200, "text/html", feedXml],
  ["oversized XML", 200, "application/xml", feedXml + " ".repeat(1024 * 1024)],
] as const)("isolates a DeepMind %s from a healthy feed", async (_issue, status, type, body) => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(body, { status, headers: { "Content-Type": type } })),
  );
  const other = "https://other.example.org/rss";
  const xml = feedXml
    .replace(article, "https://other.example.org/story")
    .replace(
      "</item>",
      '<enclosure url="https://other.example.org/cover.jpg" type="image/jpeg" /></item>',
    );
  const parse = vi
    .spyOn(Parser.prototype, "parseURL")
    .mockResolvedValue(await rssParser.parseString(xml));
  const items = await fetchAllFeeds([deepMind, other]);
  expect(items.map((item) => item.url)).toEqual(["https://other.example.org/story"]);
  expect(parse).toHaveBeenCalledTimes(1);
  expect(parse).toHaveBeenCalledWith(other);
});
