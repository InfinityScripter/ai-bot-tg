import { type Bot, type Context, InlineKeyboard } from "grammy";

import { CONFIG } from "../config.js";
import { isOwnerDm } from "./isOwnerDm.js";
import { ackSilently, logEditError } from "./edit.js";
import { toDigestRewrite } from "../llm/renderDigestPost.js";
import { queueDigestStories } from "../channelDigest/queueBlogStory.js";

import type { CandidateStore } from "../store/index.js";

type Attempt = ReturnType<CandidateStore["digestIssues"]["open"]>[number];

export async function showAttempt(bot: Bot, issue: Attempt): Promise<void> {
  const links = Object.values(issue.post.sections)
    .flat()
    .map((entry) => entry.headline);
  const text = [
    `❓ Проверьте выпуск за ${issue.day} на сайте. Повторная отправка заблокирована.`,
    issue.post.title,
    links.join("\n").slice(0, 2700),
    `Если пост вышел, пришлите /resolveissue ${issue.id} и ID поста через пробел.`,
    issue.receipt
      ? `Блог подтвердил создание поста ${issue.receipt}.`
      : "Если поста точно нет, подтвердите это кнопкой ниже.",
  ];
  const keyboard = new InlineKeyboard().url(
    "Открыть новости",
    `${CONFIG.BLOG_PUBLIC_URL.replace(/\/$/, "")}/ru/news/`,
  );
  if (!issue.receipt) keyboard.row().text("Проверил, поста нет", `dpost_absent:${issue.id}`);
  await bot.api
    .sendMessage(CONFIG.OWNER_TELEGRAM_ID, text.join("\n\n"), { reply_markup: keyboard })
    .catch(logEditError("digest verification"));
}

export async function resolveIssue(ctx: Context, store: CandidateStore): Promise<void> {
  if (!isOwnerDm(ctx)) return;
  const [raw, postId, extra] = String(ctx.match ?? "")
    .trim()
    .split(/\s+/);
  const issue = store.digestIssues.open().find((item) => String(item.id) === raw);
  if (
    !issue ||
    (issue.receipt && issue.receipt !== postId) ||
    !postId ||
    extra ||
    !/^[\w-]{1,100}$/.test(postId)
  ) {
    await ctx.reply("Укажите номер незакрытого выпуска и ID поста, например /resolveissue 3 ID.");
    return;
  }
  const url = new URL("/api/post/details", CONFIG.BLOG_API_URL);
  url.searchParams.set("id", postId);
  try {
    const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw new Error("Post unavailable");
    const { post } = (await response.json()) as { post: Record<string, unknown> };
    const expected = toDigestRewrite(issue.post);
    if (
      (post._id ?? post.id) !== postId ||
      post.publish !== "published" ||
      post.title !== expected.title ||
      post.description !== expected.description ||
      post.content !== expected.content
    ) {
      await ctx.reply("Опубликованный пост не совпадает с выпуском. Повтор заблокирован.");
      return;
    }
  } catch {
    await ctx.reply("Не удалось проверить пост. Выпуск остаётся заблокированным.");
    return;
  }
  const done = store.digestIssues.confirm(issue.id, postId);
  if (done) queueDigestStories(store, issue.post);
  await ctx.reply(
    done ? "Публикация подтверждена без повторной отправки." : "Выпуск уже обработан.",
  );
}

export async function releaseIssue(ctx: Context, store: CandidateStore, token: string) {
  const issue = store.digestIssues.open().find((item) => String(item.id) === token);
  const done = issue && store.digestIssues.reject(issue.id);
  await ackSilently(ctx, {
    text: done ? "Вернул в очередь без отправки." : "Выпуск уже обработан.",
  });
}
