import { Readable } from "node:stream";
import { EventEmitter } from "node:events";
import { vi, it, expect, beforeEach } from "vitest";

import { readFinalists } from "../src/feeds/readFinalists.js";
import { authorThreads } from "../src/socialSources/xThreads.js";

import type { Candidate } from "../src/types.js";

const { request, resolveHost } = vi.hoisted(() => ({ request: vi.fn(), resolveHost: vi.fn() }));
vi.mock("node:https", () => ({ get: request }));
vi.mock("node:dns", () => ({ lookup: resolveHost }));
const candidate = (sourceUrl = "https://news.example/a") =>
  ({ sourceUrl, snippet: "rss" }) as Candidate;
const hosts = ["news.example"];

function page(body: string, statusCode = 200, encoding = "identity") {
  request.mockImplementation((_url, _opts, send) => {
    const stream = Readable.from([Buffer.from(body)]);
    send(
      Object.assign(stream, {
        statusCode,
        headers: { "content-type": "text/html", "content-encoding": encoding },
      }),
    );
    return new EventEmitter();
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  page("<nav>Ignored</nav><article>Findings</article>");
});

it("keeps the article conclusion instead of polls and page navigation", async () => {
  page(
    '<div>Menu</div><article>Views 7K<div id="post-content-body"><p>Evidence</p></div><div class="article-poll-container">Vote</div></article><div>Support</div>',
  );
  expect((await readFinalists([candidate()], hosts))[0]?.snippet).toBe("Evidence");
});

it("limits the batch, preserves order and avoids any untrusted origin", async () => {
  const invalid = [
    "http://news.example",
    "https://user@news.example",
    "https://news.example:888",
    "https://a.news.example",
    "https://127.0.0.1",
    "https://[::1]",
    "https://x.com/x/status/9",
  ].map(candidate);
  const items = [...invalid, ...Array.from({ length: 16 }, () => candidate())];
  expect(await readFinalists(items, [])).toBe(items);
  const result = await readFinalists(items, [...hosts, "127.0.0.1", "[::1]", "x.com"]);
  expect(request).toHaveBeenCalledTimes(15);
  expect(result.slice(0, invalid.length)).toEqual(invalid);
  expect(result[invalid.length]?.snippet).toBe("Findings");
  expect(result.at(-1)?.snippet).toBe("rss");
});

it.each([
  "127.0.0.1",
  "169.254.169.254",
  "10.0.0.1",
  "::1",
  "fc00::1",
  "::ffff:8.8.8.8",
  "2001:db8::1",
  "fe80::a",
])(
  "rejects mixed DNS with %s and pins the validated result on subsequent connections",
  async (address) => {
    await readFinalists([candidate()], hosts);
    const opts = request.mock.calls[0]![1];
    expect(opts.agent).toBe(false);
    const { lookup } = opts;
    const valid = { family: 4, address: "8.8.8.8" };
    resolveHost
      .mockImplementationOnce((_, __, cb) =>
        cb(null, [valid, { address, family: address.includes(":") ? 6 : 4 }]),
      )
      .mockImplementationOnce((_, __, cb) =>
        cb(null, [valid, { family: 6, address: "2606:4700:4700::1111" }]),
      );
    const done = vi.fn();
    lookup("news.example", { all: true }, done);
    expect(done.mock.calls[0]![0]).toBeInstanceOf(Error);
    lookup("news.example", { all: true }, done);
    expect(done).toHaveBeenLastCalledWith(null, [valid]);
    expect(resolveHost).toHaveBeenCalledTimes(2);
  },
);

it.each([
  [302, "identity", 20],
  [200, "gzip", 20],
  [200, "identity", 262145],
] as const)(
  "does not follow redirects, decode compressed streams or accept oversized pages",
  async (status, encoding, length) => {
    page("a".repeat(length), status, encoding);
    expect((await readFinalists([candidate()], hosts))[0]?.snippet).toContain("Только фрагмент");
    expect(request).toHaveBeenCalledTimes(1);
  },
);

it("skips network after cancellation", async () => {
  await readFinalists([candidate()], hosts, AbortSignal.abort());
  expect(request).not.toHaveBeenCalled();
});

// Minimal shape of the archived FxTwitter timeline records.
function post(id: string, parent?: string, handle = "alice") {
  const url = (key: string) => `https://x.com/${handle}/status/${key}`;
  return {
    type: "status",
    id,
    url: url(id),
    author: { screen_name: handle, id: "123", protected: false },
    text: id,
    created_timestamp: 10,
    replying_to: parent ? { screen_name: handle, status: parent, url: url(parent) } : null,
  };
}
it("joins only linked self-replies even if the page is out of order", () => {
  const records = [
    post("3", "2"),
    post("1"),
    post("2", "1"),
    post("4", "1", "bob"),
    post("5", "6"),
    post("6", "5"),
    post("7", "8"),
    { ...post("9", "1"), reposted_by: {} },
  ];
  expect(authorThreads(records, "alice")[0]?.chain).toHaveLength(1);
  const threads = authorThreads(records, "alice", true);
  expect(threads).toHaveLength(1);
  expect(threads[0]?.chain.map((p) => p.id)).toEqual(["1", "2", "3"]);
  expect(threads[0]?.prefix).toContain("часть");
});
it("does not order two siblings as consecutive replies", () => {
  const [thread] = authorThreads([post("1"), post("2", "1"), post("3", "1")], "alice", true);
  expect(thread?.chain).toHaveLength(1);
  expect(thread?.prefix).toContain("неполный");
});

it("includes the actual conclusion of an article longer than the ordinary rewrite limit", async () => {
  page(`<article>Introduction. ${"middle ".repeat(3100)}Measured outcome.</article>`);
  const [result] = await readFinalists([candidate()], hosts);
  expect(result?.snippet).toMatch(/^Introduction.*Measured outcome\.$/);
  expect(result!.snippet!.length).toBeLessThanOrEqual(1500);
});
