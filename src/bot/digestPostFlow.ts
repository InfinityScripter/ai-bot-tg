import type { Bot, Context } from "grammy";

import { InlineKeyboard } from "grammy";
import { randomUUID } from "node:crypto";

import { CONFIG } from "../config.js";
import { isOwnerDm } from "./isOwnerDm.js";
import { ChannelRubric } from "../enums.js";
import { DIGEST_POST_CALLBACK } from "../consts.js";
import { selectBatch } from "./editorialSelection.js";
import { ackSilently, logEditError } from "./edit.js";
import { truncate, escapeMarkdown } from "../utils.js";
import { buildDigestPost } from "../llm/buildDigestPost.js";
import { showAttempt, releaseIssue } from "./digestRecovery.js";
import {
  toDigestRewrite,
  digestSummaryLine,
  renderDigestMarkdown,
} from "../llm/renderDigestPost.js";
import {
  PublishError,
  publishToBlog,
  crossPostToChannel,
  fetchAutoPublishFlags,
} from "../blog/index.js";

import type { CandidateStore } from "../store/index.js";
import type { DigestPost } from "../schemas/digestPostSchema.js";

/** Queued items older than this never enter a digest (stale news) — expired to skipped. */
const DIGEST_WINDOW_HOURS = 48;
/** Max chars of the Markdown body shown in the DM preview (Telegram caps at 4096). */
const PREVIEW_CHARS = 1500;

/** Today as YYYY-MM-DD in the bot's cron timezone (the daily-guard key). */
function todayInTz(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: CONFIG.CRON_TZ }).format(new Date());
}

function digestPostKeyboard(token: string): InlineKeyboard {
  return new InlineKeyboard()
    .text("✅ Опубликовать", `${DIGEST_POST_CALLBACK.PUBLISH}:${token}`)
    .text("🔄 Пересобрать", `${DIGEST_POST_CALLBACK.REBUILD}:${token}`)
    .row()
    .text("❌ Отмена", `${DIGEST_POST_CALLBACK.CANCEL}:${token}`);
}

/**
 * The daily digest post flow (DIGEST_POSTS=on): once a day, assemble the
 * queued news candidates into ONE digest post. The blog's autoPublishNews
 * master switch (read fail-closed) decides auto-publish vs an owner preview
 * card; ❌ keeps items queued for tomorrow. A settings row with the last
 * publish date makes the run idempotent per day. Single module-scoped pending
 * draft — the bot is owner-locked, one owner, one draft (as digestFlow.ts).
 */
export function createDigestPostFlow(bot: Bot, store: CandidateStore) {
  let pending: { post: DigestPost; ids: number[]; day: string; token: string } | null = null;

  async function notify(text: string, keyboard?: InlineKeyboard): Promise<void> {
    await bot.api
      .sendMessage(CONFIG.OWNER_TELEGRAM_ID, text, keyboard ? { reply_markup: keyboard } : {})
      .catch(logEditError("digest-post notify"));
  }

  function isDigestPostCallback(data: string): boolean {
    return data.startsWith("dpost_");
  }

  async function publishDigest(post: DigestPost, ids: number[], day: string): Promise<void> {
    const issues = store.digestIssues;
    const editorial = CONFIG.DIGEST_EDITORIAL === "on" ? store.editorial : undefined;
    const id = day === todayInTz() ? issues.begin(day, ids, post, editorial) : null;
    if (id === null) {
      await notify(
        "День или очередь изменились, либо выпуск уже отправлен. Проверьте /digestpost.",
      );
      return;
    }
    let outcome: Awaited<ReturnType<typeof publishToBlog>> | undefined;
    try {
      outcome = await publishToBlog(toDigestRewrite(post), null, `digest-${day}`);
      if (!issues.confirm(id, outcome.postId)) throw new Error("Issue state changed");
    } catch (error) {
      if (!outcome && error instanceof PublishError && !error.maybePosted) {
        issues.reject(id);
        await notify(`⚠️ Блог отклонил дайджест: ${error.message}`);
        return;
      }
      issues.uncertain(id, outcome?.postId);
      const issue = issues.open().find((item) => item.id === id);
      if (issue) await showAttempt(bot, issue);
      return;
    }
    const { postId, coverUrl } = outcome;
    await notify(`✅ Дайджест опубликован: ${post.title}`);
    try {
      // The blog may assign a site-relative cover; Telegram needs absolute.
      const cover = coverUrl?.startsWith("/")
        ? `${CONFIG.BLOG_API_URL.replace(/\/$/, "")}${coverUrl}`
        : coverUrl;
      await crossPostToChannel(
        bot.api,
        {
          title: post.title,
          description: post.intro,
          coverUrl: cover ?? null,
          sourceLinks: Object.values(post.sections)
            .flat()
            .map(({ url, headline }) => ({ url, label: headline })),
          linkFor: (blogId) => `${CONFIG.BLOG_PUBLIC_URL.replace(/\/$/, "")}/post/${blogId}`,
          dress: async () => ({
            rubric: ChannelRubric.Digest,
            why: "",
            coverTitle: post.title,
            coverFact: "",
          }),
        },
        postId,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await notify(`⚠️ Дайджест опубликован, но не запостился в канал: ${message}`);
    }
  }

  async function sendPreview(post: DigestPost, ids: number[], day: string): Promise<void> {
    const token = randomUUID();
    pending = { post, ids, day, token };
    const body = escapeMarkdown(
      truncate(`${post.intro}\n\n${renderDigestMarkdown(post)}`, PREVIEW_CHARS),
    );
    const text = [
      `📰 *Дайджест дня готов* (${digestSummaryLine(post)})`,
      `*${escapeMarkdown(post.title)}*`,
      "",
      body,
      "",
      "_Автопубликация новостей выключена — проверьте и нажмите «Опубликовать»._",
    ].join("\n");
    await bot.api
      .sendMessage(CONFIG.OWNER_TELEGRAM_ID, text, {
        parse_mode: "Markdown",
        reply_markup: digestPostKeyboard(token),
      })
      .catch(logEditError("digest-post preview"));
  }

  /**
   * One digest attempt: guard the daily limit, expire stale queue rows, build
   * from the freshest DIGEST_MAX_ITEMS, then auto-publish or preview per the
   * blog flag. `manual` only makes the skip reasons audible (the cron run
   * stays quiet on a normal "nothing to do" day).
   */
  async function runDigestPost(manual = false, previewOnly = false): Promise<void> {
    const day = todayInTz();
    if (manual) {
      for (const issue of store.digestIssues.open()) await showAttempt(bot, issue);
    }
    if (store.digestIssues.blocked(day)) {
      if (manual) await notify("Дайджест уже отправлен или ожидает проверки.");
      return;
    }
    const expired = store.expireDigestQueue(DIGEST_WINDOW_HOURS);
    // eslint-disable-next-line no-console
    if (expired > 0) console.log(`[digest-post] expired ${expired} stale queued items`);
    const queue = store.listDigestQueue();
    if (queue.length < CONFIG.DIGEST_MIN_ITEMS) {
      if (manual)
        await notify(
          `В очереди ${queue.length} новостей — для дайджеста нужно ≥ ${CONFIG.DIGEST_MIN_ITEMS}.`,
        );
      return;
    }
    let batch;
    let post: DigestPost;
    try {
      batch = await selectBatch(queue, store);
      post = await buildDigestPost(batch, store);
    } catch (err) {
      await notify(`⚠️ Не удалось собрать дайджест: ${String(err)}`);
      return;
    }
    const ids = batch.map((c) => c.id);
    // Fail-closed: a flag-read error means manual preview, never auto-publish.
    if (!previewOnly && (await fetchAutoPublishFlags()).news) {
      await publishDigest(post, ids, day);
    } else {
      await sendPreview(post, ids, day);
    }
  }

  async function onDigestPostCallback(ctx: Context): Promise<void> {
    if (!isOwnerDm(ctx)) return;
    const [data, token, extra] = (ctx.callbackQuery?.data ?? "").split(":");
    if (data === "dpost_absent" && token && !extra) {
      await releaseIssue(ctx, store, token);
      return;
    }
    if (!pending || pending.token !== token || extra !== undefined || pending.day !== todayInTz()) {
      await ackSilently(ctx, { text: "Устаревшая кнопка. Используйте /digestpost." });
      return;
    }
    const draft = pending;
    pending = null;
    if (data === DIGEST_POST_CALLBACK.CANCEL) {
      await ackSilently(ctx, { text: "Отменено." });
      await ctx.editMessageReplyMarkup().catch(logEditError("digest-post cancel markup"));
      await ctx
        .editMessageText("❌ Дайджест отменён — пункты остались в очереди на завтра.")
        .catch(logEditError("digest-post cancel text"));
      return;
    }
    if (data === DIGEST_POST_CALLBACK.REBUILD) {
      await ackSilently(ctx, { text: "Пересобираю…" });
      await ctx.editMessageReplyMarkup().catch(logEditError("digest-post rebuild markup"));
      await runDigestPost(true, true);
      return;
    }
    if (data !== DIGEST_POST_CALLBACK.PUBLISH) return;
    await ackSilently(ctx, { text: "Публикую…" });
    await ctx.editMessageReplyMarkup().catch(logEditError("digest-post publish markup"));
    await publishDigest(draft.post, draft.ids, draft.day);
  }

  return { runDigestPost, onDigestPostCallback, isDigestPostCallback };
}
