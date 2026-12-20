import { truncate } from "../utils.js";
import { authorThreads } from "./xThreads.js";
import { X_ACCOUNT_IDS } from "./defaultSocialSources.js";
import { extractTrialLinks } from "./extractTrialLinks.js";
import { readTrialUrl, TrialHttpError } from "./readTrialUrl.js";
import { TrialXTimelineSchema } from "../schemas/trialXSchema.js";

import type { TrialRead, TrialSource, TrialOptions } from "./types.js";

function isTransient(error: unknown): boolean {
  return error instanceof TrialHttpError
    ? error.status >= 500
    : error instanceof TypeError || (error instanceof Error && error.name === "TimeoutError");
}

export async function fetchXTimeline(
  source: TrialSource,
  options: TrialOptions,
): Promise<TrialRead> {
  const { handle } = source;
  if (!handle || !/^[a-z0-9_]{1,15}$/i.test(handle)) throw new Error("Некорректный аккаунт X");
  const id = X_ACCOUNT_IDS.get(handle.toLowerCase());
  const endpoint = `https://api.fxtwitter.com/2/profile/${id ? `id:${id}` : handle}/statuses`;
  // The provider caps a page, and the two documented timelines use different
  // upstreams. Ask for the default size and keep both reads within one deadline.
  const wantThreads = options.xThreads === true;
  const deadline = Date.now() + options.timeoutMs;
  async function page(replies: boolean, cursor?: string) {
    let suffix = replies ? "?with_replies=1" : "";
    if (cursor) {
      if (cursor.length > 2048) throw new Error("Слишком длинный указатель страницы X");
      suffix += `&cursor=${encodeURIComponent(cursor)}`;
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new DOMException("Нет времени на загрузку X", "TimeoutError");
    const timeout =
      !cursor && replies === wantThreads
        ? Math.min(remaining, Math.ceil(options.timeoutMs / 2))
        : remaining;
    const raw = await readTrialUrl(endpoint + suffix, timeout, "error", "application/json");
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
  let fallback = false;
  try {
    timeline = await page(wantThreads);
  } catch (error) {
    if (!isTransient(error)) throw error;
    const fault = `Основная лента X недоступна (${String(error)})`;
    try {
      timeline = await page(!wantThreads);
    } catch (second) {
      throw new Error(`${fault}, резервная лента — ${String(second)}`);
    }
    fallback = true;
    warnings.push(
      wantThreads
        ? `${fault}, доступны только исходные посты`
        : `${fault}, охват резервной ленты ограничен`,
    );
  }
  let threads = authorThreads(timeline.results, handle, wantThreads && !fallback, options);
  let readCount = timeline.results.length;
  let next = timeline.cursor?.bottom;
  // Replies can displace an original. Ignore a possible pinned first root
  // when checking whether this page already covers the full time window.
  if (!fallback && wantThreads && next) {
    const reachedStart = authorThreads(timeline.results, handle)
      .slice(1)
      .some(({ root }) => root.created_timestamp * 1000 < options.since);
    if (!reachedStart) {
      try {
        const older = await page(true, next);
        // Check the page independently so a valid first page cannot hide
        // an invalid response. Then join replies across the page boundary.
        authorThreads(older.results, handle);
        threads = authorThreads([...timeline.results, ...older.results], handle, true, options);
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
