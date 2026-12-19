import { readCapped } from "../feeds/fetchHtml.js";

export async function readTrialUrl(url: string, timeoutMs: number): Promise<string> {
  const response = await fetch(url, {
    method: "GET",
    signal: AbortSignal.timeout(timeoutMs),
    headers: {
      "User-Agent": "blog-newsbot/1.0",
      Accept: "application/json,application/atom+xml,application/rss+xml,text/html",
    },
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return readCapped(response, 4 * 1024 * 1024);
}
