import { readCapped } from "../feeds/fetchHtml.js";

export class TrialHttpError extends Error {
  constructor(readonly status: number) {
    super(`HTTP ${status}`);
  }
}

export async function readTrialUrl(
  url: string,
  timeoutMs: number,
  redirect: "follow" | "error" = "follow",
  accept = "application/json,application/atom+xml,application/rss+xml,text/html",
): Promise<string> {
  const response = await fetch(url, {
    method: "GET",
    redirect,
    signal: AbortSignal.timeout(timeoutMs),
    headers: {
      "User-Agent": "blog-newsbot/1.0",
      Accept: accept,
    },
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new TrialHttpError(response.status);
  }
  const cap = 4 * 1024 * 1024;
  const body = await readCapped(response, cap + 1);
  if (Buffer.byteLength(body) > cap) throw new Error("Ответ источника больше 4 МиБ");
  return body;
}
