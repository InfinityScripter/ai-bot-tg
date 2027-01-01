import type { Api } from "grammy";

import { InputFile } from "grammy";

import { CONFIG } from "../config.js";
import { sourceLinksFromHtml } from "../sourceLinks.js";
import { coverSpecFor, tryRenderCover } from "./renderCover.js";
import { escapeHtml, visibleText } from "../feeds/telegramHtml.js";

import type { CrossPostContent } from "../bot/types.js";

/**
 * One blog post as its own channel announcement, for the one-shot backfill CLI.
 * The running bot never calls this: fresh posts reach the channel only inside a
 * digest issue (channelDigest/queueBlogStory.ts). The caption is capped at
 * Telegram's 1024-char photo-caption limit.
 */

/** Telegram photo captions allow 1024 visible chars after parsing HTML; keep headroom. */
const CAPTION_MAX = 1000;
/** Description is the least important line — trim it hardest. */
const DESCRIPTION_MAX = 320;

/** Trim original text before escaping; never split an entity or a surrogate pair. */
function captionText(text: string, max: number): string {
  if (max <= 0) return "";
  if (text.length <= max) return escapeHtml(text);
  let prefix = "";
  for (const char of text) {
    if (prefix.length + char.length + 1 > max) break;
    prefix += char;
  }
  const lastSpace = prefix.lastIndexOf(" ");
  return `${escapeHtml((lastSpace > 0 ? prefix.slice(0, lastSpace) : prefix).trimEnd())}…`;
}

/**
 * Builds the channel announcement caption from a published item in Telegram
 * HTML with signed source materials and a separate link to the full article.
 * Feed/LLM-derived text is escaped so it can't break or hijack the formatting.
 * Exported for unit testing without a live bot.
 */
export function buildCrossPostCaption(content: CrossPostContent, url: string): string {
  const link = `<a href="${escapeHtml(url)}">Читать на сайте →</a>`;
  const sources = sourceLinksFromHtml(
    (content.sourceLinks ?? [])
      .map(
        ({ url: sourceUrl, label }) =>
          `<a href="${escapeHtml(sourceUrl)}">${escapeHtml(label)}</a>`,
      )
      .join("\n"),
  ).slice(0, 3);
  const sourceAnchors = sources.map(
    ({ url: sourceUrl, label }) => `<a href="${escapeHtml(sourceUrl)}">${escapeHtml(label)}</a>`,
  );
  // Reserve links first. Only an entire trailing material may be dropped when
  // the visible labels cannot fit with even a minimal title and the website link.
  let materials = sourceAnchors.length ? `Материалы:\n${sourceAnchors.join("\n")}` : "";
  while (
    sourceAnchors.length &&
    visibleText(["<b>…</b>", materials, link].filter(Boolean).join("\n\n")).length > CAPTION_MAX
  ) {
    sourceAnchors.pop();
    materials = sourceAnchors.length ? `Материалы:\n${sourceAnchors.join("\n")}` : "";
  }
  const tail = [materials, link].filter(Boolean).join("\n\n");
  const title = `<b>${captionText(content.title, Math.min(200, CAPTION_MAX - visibleText(tail).length - 2))}</b>`;
  const fixed = [title, materials, link].filter(Boolean).join("\n\n");
  const descriptionBudget = Math.max(0, CAPTION_MAX - visibleText(fixed).length - 2);
  const description =
    content.description?.trim() && descriptionBudget > 0
      ? captionText(content.description.trim(), Math.min(DESCRIPTION_MAX, descriptionBudget))
      : "";
  return [title, description, materials, link].filter(Boolean).join("\n\n");
}

/**
 * True only for an absolute http(s) URL that Telegram can fetch as a photo. A
 * relative path (host-empty), a non-http scheme, or a garbage value must NOT be
 * handed to sendPhoto — it 400s ("invalid file HTTP URL"). Note this can't tell
 * an image URL from a non-image page (e.g. a habr /share/ link): those still
 * pass the shape check but 400 at fetch time, which the send-with-fallback below
 * handles by degrading to a text message rather than dropping the post.
 */
function isUsableImageUrl(value: string | null | undefined): value is string {
  if (!value) return false;
  try {
    const u = new URL(value);
    return (u.protocol === "http:" || u.protocol === "https:") && u.host.length > 0;
  } catch {
    return false;
  }
}

/**
 * Sends the channel announcement for a published item. Returns true when a
 * message was sent, false when no channel is configured.
 *
 * The photo is the branded cover; only when rendering fails does the blog's own
 * cover stand in (when it is a URL Telegram can fetch). If sendPhoto fails (a
 * non-image URL like a habr /share/ page, a 404, a host block, a rejected
 * upload), the announcement degrades to plain text rather than being dropped.
 */
export async function crossPostToChannel(
  api: Api,
  content: CrossPostContent,
  publishedId: string,
): Promise<boolean> {
  const channel = CONFIG.TELEGRAM_CHANNEL_ID;
  if (!channel) return false;

  const caption = buildCrossPostCaption(content, content.linkFor(publishedId));
  const cover = tryRenderCover(coverSpecFor(null, content.title));
  const blogCover = isUsableImageUrl(content.coverUrl) ? content.coverUrl : null;
  const photo = cover ? new InputFile(cover, "cover.png") : blogCover;
  const options = { parse_mode: "HTML" as const };

  if (photo) {
    try {
      await api.sendPhoto(channel, photo, { ...options, caption });
      return true;
    } catch (err) {
      // Telegram couldn't use the photo (non-image page, 404, blocked host,
      // rejected upload) — degrade to text rather than drop the announcement.
      const reason = err instanceof Error ? err.message : String(err);
      const which = cover ? "branded cover" : "blog cover";
      console.warn(`[cross-post] sendPhoto with the ${which} failed, sending text: ${reason}`);
    }
  }

  await api.sendMessage(channel, caption, options);
  return true;
}
