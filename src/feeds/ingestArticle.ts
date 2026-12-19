import { createHash } from "node:crypto";

import { InputKind } from "../enums.js";
import { fetchHtml } from "./fetchHtml.js";
import { collectImageUrls } from "./collectImages.js";
import { OG_IMAGE_RE, OG_IMAGE_RE_ALT } from "./scrapeOgImage.js";
import { truncate, stripHtml, canonicalizeUrl } from "../utils.js";

import type { FeedItem } from "../types.js";
import type { ClassifiedInput } from "./types.js";

/** True when the token is an absolute http(s) URL. */
function isHttpUrl(token: string): boolean {
  if (!/^https?:\/\//i.test(token)) return false;
  try {
    // new URL throws on a malformed URL — reject those, keep only real ones.
    return Boolean(new URL(token));
  } catch {
    return false;
  }
}

/**
 * Decides whether the owner's message is a URL to scrape, free text to post, or
 * empty. A message whose FIRST token is an http(s) URL is treated as URL mode
 * (the linked article is the source of truth, any trailing note is ignored);
 * anything else non-empty is free text.
 */
export function classifyInput(raw: string): ClassifiedInput {
  const text = (raw ?? "").trim();
  if (!text) return { kind: InputKind.Empty };
  const firstToken = text.split(/\s+/, 1)[0] ?? "";
  if (isHttpUrl(firstToken)) return { kind: InputKind.Url, url: firstToken };
  return { kind: InputKind.Text, text };
}

/** Matches og:title / twitter:title (both attribute orders). */
const OG_TITLE_RE =
  /<meta[^>]+(?:property|name)=["'](?:og:title|twitter:title)["'][^>]+content=["']([^"']+)["']/i;
const OG_TITLE_RE_ALT =
  /<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["'](?:og:title|twitter:title)["']/i;
/** Matches og:description / twitter:description (both attribute orders). */
const OG_DESC_RE =
  /<meta[^>]+(?:property|name)=["'](?:og:description|twitter:description|description)["'][^>]+content=["']([^"']+)["']/i;
const OG_DESC_RE_ALT =
  /<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["'](?:og:description|twitter:description|description)["']/i;
/** Matches the contents of the <title> element. */
const TITLE_TAG_RE = /<title[^>]*>([^<]*)<\/title>/i;

/** Decodes the HTML entities common in meta/title text, named and numeric; trims. */
export function decodeEntities(input: string): string {
  return decodeEntityRefs(input).trim();
}

/** An invalid code point (fromCodePoint throws, a lone surrogate breaks the text) stays as written. */
function fromCodePoint(code: number, raw: string): string {
  return code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff)
    ? String.fromCodePoint(code)
    : raw;
}

/** decodeEntities without the trim, for text runs between tags. */
export function decodeEntityRefs(input: string): string {
  return (
    input
      .replace(/&#x([0-9a-f]+);/gi, (raw, hex: string) => fromCodePoint(parseInt(hex, 16), raw))
      .replace(/&#(\d+);/g, (raw, dec: string) => fromCodePoint(parseInt(dec, 10), raw))
      .replace(/&nbsp;/g, " ")
      .replace(/&mdash;/g, "—")
      .replace(/&ndash;/g, "–")
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      // Ampersand LAST so a decoded "&amp;#38;" can't re-form another entity.
      .replace(/&amp;/g, "&")
  );
}

/**
 * Strips a trailing site-name suffix ("Article — Habr", "Article | The Verge")
 * from a page <title> so the post heading is just the article title.
 */
function cleanTitle(title: string): string {
  const cut = title.split(/\s+[—–\-|·»]\s+/);
  // Keep the longest segment (the actual headline), not just the first — some
  // titles lead with the site ("Habr — Article…").
  const best = cut.reduce((a, b) => (b.trim().length > a.trim().length ? b : a), cut[0] ?? title);
  return best.trim() || title.trim();
}

/** Pulls the article title from a page's meta/title tags. '' if none found. */
function extractTitle(html: string): string {
  const og = OG_TITLE_RE.exec(html) ?? OG_TITLE_RE_ALT.exec(html);
  if (og?.[1]) return cleanTitle(decodeEntities(og[1]));
  const tag = TITLE_TAG_RE.exec(html);
  if (tag?.[1]) return cleanTitle(decodeEntities(tag[1]));
  return "";
}

/** Pulls the meta description from a page, '' if none. */
function extractDescription(html: string): string {
  const m = OG_DESC_RE.exec(html) ?? OG_DESC_RE_ALT.exec(html);
  return m?.[1] ? decodeEntities(m[1]) : "";
}

/** Pulls the og:image / twitter:image cover URL, or null. */
function extractCover(html: string): string | null {
  const m = OG_IMAGE_RE.exec(html) ?? OG_IMAGE_RE_ALT.exec(html);
  const url = m?.[1]?.trim();
  return url && /^https?:\/\//i.test(url) ? url : null;
}

/**
 * Максимум символов тела статьи, уходящих рерайтеру (RSS-body и скрейп).
 * Прежний кап 4000 обрезал лонгриды до лида — рерайт получался тонким
 * пересказом первых абзацев. 16k символов (~4-5k токенов) вмещает типичный
 * лонгрид целиком и всё ещё держит промпт ограниченным.
 */
export const ARTICLE_BODY_CHAR_LIMIT = 16_000;

/**
 * Strips the page chrome and non-content elements, then reduces the HTML to a
 * plain-text body. Not a full readability engine — drops the obvious noise
 * (scripts, styles, nav/header/footer/aside) and lets stripHtml flatten the
 * rest. The LLM rewrite tolerates the residual noise; the cap keeps the prompt
 * bounded.
 */
export function extractBody(html: string, limit = ARTICLE_BODY_CHAR_LIMIT): string {
  const cleaned = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<(nav|header|footer|aside|form)\b[^>]*>[\s\S]*?<\/\1>/gi, " ");
  return truncate(stripHtml(cleaned), limit);
}

/**
 * Scrapes an article page into a FeedItem so a manually-submitted URL flows
 * through the exact same rewrite → preview → publish pipeline as a collected
 * RSS item. Single GET, 8s timeout, reads only the first 256KB (the <head>
 * meta tags and most body text live up top). Throws a readable Error on a
 * network failure, a non-HTML/non-ok response, or a page with no usable
 * title — the caller surfaces it in the Telegram DM.
 */
export async function fetchArticle(url: string): Promise<FeedItem> {
  const dedupKey = canonicalizeUrl(url);
  if (!dedupKey) throw new Error("Не удалось разобрать ссылку.");

  const html = await fetchHtml(url, 256_000);

  const title = extractTitle(html);
  if (!title) throw new Error("Не удалось извлечь заголовок статьи.");

  const cover = extractCover(html);
  const description = extractDescription(html);
  const body = extractBody(html);
  // Prefer the fuller of (description, body) as the rewrite input snippet.
  const snippet = body.length >= description.length ? body : description;

  let host = "";
  try {
    ({ host } = new URL(url));
  } catch {
    /* canonicalizeUrl already validated dedupKey; host is best-effort */
  }

  return {
    dedupKey,
    url,
    title: truncate(title, 300),
    snippet,
    feedTitle: host || "Ссылка",
    imageUrl: cover,
    imageUrls: collectImageUrls(cover, html),
    publishedAt: null,
  };
}

/**
 * Builds a FeedItem from pasted free text: the first non-empty line becomes the
 * title (clamped), the whole text becomes the rewrite-input body. The dedupKey
 * is a synthetic `manual:<sha1>` so re-pasting identical text dedups while
 * distinct text never collides. No URL, no images.
 */
export function feedItemFromText(raw: string): FeedItem {
  const text = (raw ?? "").trim();
  const firstLine =
    text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find(Boolean) ?? text;
  const title = truncate(firstLine, 120);
  const snippet = truncate(text, 4000);
  const dedupKey = `manual:${createHash("sha1").update(text).digest("hex")}`;
  return {
    dedupKey,
    url: "",
    title,
    snippet,
    feedTitle: "Прислано вручную",
    imageUrl: null,
    imageUrls: [],
    publishedAt: null,
  };
}
