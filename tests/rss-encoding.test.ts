import type { AddressInfo } from "node:net";

import { once } from "node:events";
import { it, expect } from "vitest";
import { gzipSync } from "node:zlib";
import { createServer } from "node:http";

import { mapFeed, rssParser } from "../src/feeds/parseFeed.js";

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
    const feed = await rssParser.parseURL(`http://127.0.0.1:${port}/blog/rss.xml`);
    expect(mapFeed(feed)).toMatchObject([{ title: "Новая модель", url }]);
  } finally {
    server.close();
    await once(server, "close");
  }
});
