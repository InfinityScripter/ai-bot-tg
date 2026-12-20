import { truncate } from "../utils.js";
import { authorThreads } from "./xThreads.js";
import { X_ACCOUNT_IDS } from "./defaultSocialSources.js";
import { extractTrialLinks } from "./extractTrialLinks.js";
import { readTrialUrl, TrialHttpError } from "./readTrialUrl.js";
import { TrialXTimelineSchema } from "../schemas/trialXSchema.js";

import type { TrialRead, TrialSource, TrialOptions } from "./types.js";

function isTransient(error: unknown): boolean {
  return error instanceof TrialHttpError
    ? [500, 502, 503, 504].includes(error.status)
    : error instanceof TypeError || (error instanceof Error && error.name === "TimeoutError");
}

export async function fetchXTimeline(
  source: TrialSource,
  options: TrialOptions,
): Promise<TrialRead> {
  const { handle } = source;
  if (!handle || !/^[a-z0-9_]{1,15}$/i.test(handle)) throw new Error("Некорректный аккаунт X");
  const id = X_ACCOUNT_IDS.get(handle.toLowerCase());
  const endpoint = `https://api.fxtwitter.com/2/profile/${id ? `id:${id}` : handle}/statuses?with_replies=1`;
  const wantThreads = options.xThreads === true;
  const deadline = Date.now() + options.timeoutMs;
  let retried = false;
  async function page(cursor?: string) {
    if (cursor && cursor.length > 2048) throw new Error("Слишком длинный указатель страницы X");
    const url = cursor ? `${endpoint}&cursor=${encodeURIComponent(cursor)}` : endpoint;
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new DOMException("Нет времени на загрузку X", "TimeoutError");
    const timeout =
      cursor || retried ? remaining : Math.min(remaining, Math.ceil(options.timeoutMs / 2));
    const raw = await readTrialUrl(url, timeout, "error", "application/json");
    let payload: unknown;
    try {
      payload = JSON.parse(raw);
    } catch {
      throw new Error("Некорректный ответ FxEmbed");
    }
    const parsed = TrialXTimelineSchema.safeParse(payload);
    if (!parsed.success) throw new Error("FxEmbed не вернул ленту X");
    return parsed.data;
  }
  const warnings: string[] = [];
  let timeline;
  try {
    timeline = await page();
  } catch (error) {
    if (!isTransient(error)) throw error;
    const delay = Math.min(
      1_000 + Math.floor(Math.random() * 500),
      Math.floor(options.timeoutMs / 6),
    );
    if (deadline - Date.now() <= delay) throw error;
    await new Promise((resolve) => setTimeout(resolve, delay));
    retried = true;
    try {
      timeline = await page();
    } catch (second) {
      throw new Error(`Первая попытка X — ${String(error)}, повтор — ${String(second)}`);
    }
    warnings.push(`После ошибки X (${String(error)}) повторный запрос вернул первую страницу`);
  }
  let threads = authorThreads(timeline.results, handle, wantThreads, options);
  let readCount = timeline.results.length;
  let next = timeline.cursor?.bottom;
  // Replies can displace an original. Ignore a possible pinned first root
  // when checking whether this page already covers the full time window.
  if (!retried && next) {
    const reachedStart = authorThreads(timeline.results, handle)
      .slice(1)
      .some(({ root }) => root.created_timestamp * 1000 < options.since);
    if (!reachedStart) {
      try {
        const older = await page(next);
        // Check the page independently so a valid first page cannot hide
        // an invalid response. Then join replies across the page boundary.
        authorThreads(older.results, handle);
        threads = authorThreads(
          [...timeline.results, ...older.results],
          handle,
          wantThreads,
          options,
        );
        readCount += older.results.length;
        next = older.cursor?.bottom;
      } catch (error) {
        warnings.push(`Не удалось прочитать следующую страницу X (${String(error)})`);
      }
    }
  }
  const items = threads
    .sort((a, b) => b.root.created_timestamp - a.root.created_timestamp)
    .slice(0, options.limit)
    .map(({ root: post, chain, prefix }) => {
      const externalUrls = [
        ...new Set(
          chain.flatMap((part) =>
            extractTrialLinks(
              part.text,
              (part.raw_text?.facets ?? [])
                .filter((facet) => facet.type === "url" && facet.replacement)
                .map((facet) => facet.replacement!),
            ),
          ),
        ),
      ];
      const text = prefix + chain.map((part) => part.text).join("\n");
      return {
        dedupKey: `x:${post.id}`,
        url: `https://x.com/${handle}/status/${post.id}`,
        title: truncate(post.text.replace(/\s+/g, " "), 180),
        snippet:
          chain.length > 1 && text.length > 1500
            ? `${text.slice(0, 745)} […] ${text.slice(-750)}`
            : text,
        feedTitle: `X · @${handle}`,
        publishedAt: post.created_timestamp * 1000,
        imageUrl: null,
        imageUrls: [],
        externalUrls,
      };
    });
  return { items, warnings, readCount, hasMore: Boolean(next) };
}
