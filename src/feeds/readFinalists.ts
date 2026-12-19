import type { LookupFunction } from "node:net";
import type { IncomingMessage } from "node:http";

import { get } from "node:https";
import { lookup } from "node:dns";
import { isIP, BlockList } from "node:net";

import { extractBody } from "./ingestArticle.js";
import { isSocialSourceUrl } from "../socialSources/storyLinks.js";

import type { Candidate } from "../types.js";

const blocked = new BlockList();
for (const subnet of [
  "0.0.0.0/8",
  "10.0.0.0/8",
  "100.64.0.0/10",
  "127.0.0.0/8",
  "169.254.0.0/16",
  "172.16.0.0/12",
  "192.0.0.0/24",
  "192.0.2.0/24",
  "192.88.99.0/24",
  "192.168.0.0/16",
  "198.18.0.0/15",
  "198.51.100.0/24",
  "203.0.113.0/24",
  "224.0.0.0/3",
  "2001::/23",
  "2001:db8::/32",
  "2002::/16",
  "3fff::/20",
]) {
  const [addr, bits] = subnet.split("/");
  blocked.addSubnet(addr!, Number(bits), addr!.includes(":") ? "ipv6" : "ipv4");
}
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");

// Resolve once inside the connection. HTTPS keeps the original host for SNI
// and certificate verification. No unvalidated second DNS lookup or pooled socket.
const publicLookup: LookupFunction = (host, options, done) => {
  lookup(host, { all: true }, (error, records) => {
    if (error) return done(error, "", 0);
    const allowed = records.every(({ family, address }) => {
      if (family === 4) return isIP(address) === 4 && !blocked.check(address);
      return family === 6 && globalV6.check(address, "ipv6") && !blocked.check(address, "ipv6");
    });
    const first = records[0];
    if (!allowed || !first) return done(new Error("Адрес недоступен для чтения"), "", 0);
    return options.all ? done(null, [first]) : done(null, first.address, first.family);
  });
};

const PAGE_LIMIT = 256 * 1024;

async function article(response: IncomingMessage): Promise<string> {
  const encoding = response.headers["content-encoding"] ?? "identity";
  const type = response.headers["content-type"] ?? "";
  if (
    response.statusCode !== 200 ||
    encoding !== "identity" ||
    !/^(text\/html|application\/xhtml\+xml)(;|$)/i.test(type)
  ) {
    throw new Error("Нет доступной HTML-страницы");
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response) {
    size += chunk.length;
    if (size > PAGE_LIMIT) throw new Error("Превышен размер страницы");
    chunks.push(chunk);
  }
  const html = Buffer.concat(chunks).toString("utf8");
  const start = html.search(/<article\b/i);
  const end = html.indexOf("</article>", start);
  const main = start >= 0 && end > start ? html.slice(start, end) : html;
  // Habr embeds its poll and related tags inside the article.
  const content = main.search(/<div[^>]* id=["']post-content-body["']/i);
  const poll = main.search(/<div\s+class=["']article-poll-container\b/i);
  const body =
    extractBody(main.slice(Math.max(0, content), poll >= 0 ? poll : undefined), PAGE_LIMIT) ||
    extractBody(html, PAGE_LIMIT);
  if (!body) throw new Error("Нет текста");
  return body;
}

function readPage(url: URL, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = get(
      url,
      {
        signal,
        lookup: publicLookup,

        agent: false,
        headers: { Accept: "text/html,application/xhtml+xml", "Accept-Encoding": "identity" },
      },
      (response) => {
        article(response)
          .then(resolve, reject)
          .finally(() => response.destroy());
      },
    );
    req.on("error", reject);
  });
}

export async function readFinalists(
  candidates: Candidate[],
  hosts: string[],
  signal?: AbortSignal,
): Promise<Candidate[]> {
  if (!hosts.length) return candidates;
  const allowed = new Set(hosts.map((host) => host.trim().toLowerCase()));
  const deadline = AbortSignal.timeout(30_000);
  const batch = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const results = [...candidates];
  const pending = candidates
    .flatMap((candidate, index) => {
      if (!URL.canParse(candidate.sourceUrl)) return [];
      const url = new URL(candidate.sourceUrl);
      if (
        url.protocol !== "https:" ||
        url.port ||
        url.username ||
        url.password ||
        isIP(url.hostname) ||
        url.hostname.startsWith("[") ||
        !allowed.has(url.hostname) ||
        isSocialSourceUrl(candidate.sourceUrl)
      )
        return [];
      return [{ candidate, index, url }];
    })
    .slice(0, 15);
  async function worker() {
    while (pending.length) {
      const item = pending.shift();
      if (!item) return;
      const { candidate, index, url } = item;
      try {
        batch.throwIfAborted();
        const body = await readPage(url, AbortSignal.any([batch, AbortSignal.timeout(8000)]));
        results[index] = {
          ...candidate,
          snippet: body.length > 1500 ? `${body.slice(0, 960)} […] ${body.slice(-535)}` : body,
        };
      } catch {
        results[index] = {
          ...candidate,
          snippet: `[Только фрагмент, страницу прочитать не удалось] ${(candidate.snippet ?? "").slice(0, 1400)}`,
        };
      }
    }
  }
  await Promise.all([worker(), worker(), worker()]);
  return results;
}
