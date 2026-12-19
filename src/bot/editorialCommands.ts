import { type Bot, InlineKeyboard } from "grammy";

import { CONFIG } from "../config.js";
import { ackSilently } from "./edit.js";
import { votes } from "../store/editorialStore.js";
import { rankCandidates } from "./editorialRanking.js";

import type { CandidateStore } from "../store/index.js";

/** Register after the owner-only DM middleware. */
export function editorialCommands(bot: Bot, store: CandidateStore) {
  const { editorial } = store;
  bot.command("edproof", async (ctx) => {
    const entries = store.digestIssues.recent();
    const i = Number(ctx.match || 1) - 1;
    const entry = entries[i];
    if (!entry) {
      await ctx.reply("Нет такой позиции среди подтверждённых выпусков за три дня.");
      return;
    }
    const proof = entry.evidence;
    const labels = {
      announcement: "Заявление",
      experience: "Опыт автора",
      test: "Измерение",
      analysis: "Разбор",
    };
    await ctx.reply(
      [
        `Пункт ${i + 1} из ${entries.length}`,
        entry.headline,
        entry.note,
        entry.url.slice(0, 1200),
        ...(proof
          ? [labels[proof.kind], proof.quote, proof.conditions, proof.limitation]
          : ["Цитата для этого выпуска не сохранена."]),
        i + 1 < entries.length && `Дальше — /edproof ${i + 2}`,
      ]
        .filter(Boolean)
        .join("\n"),
      { link_preview_options: { is_disabled: true } },
    );
  });
  bot.command("experiment", async (ctx) => {
    const parts = ctx.match.split("|").map((part) => part.trim());
    if (
      parts.length !== 5 ||
      parts[0] !== "подтверждаю" ||
      parts.some((part) => !part || part.length > 500)
    ) {
      await ctx.reply(
        "После реального опыта отправьте /experiment подтверждаю | задача | метод | результат | расходы. Запись останется личной.",
      );
      return;
    }
    editorial.recordExperiment(parts[1]!, parts[2]!, parts[3]!, parts[4]!);
    await ctx.reply("Сохранил проверку в редакционном журнале без публикации.");
  });
  bot.command("editor", async (ctx) => {
    const ranked = rankCandidates(store.listDigestQueue(), store.digestIssues.recent());
    const index = Number(ctx.match || 1) - 1;
    const item = ranked[index];
    if (!item) {
      await ctx.reply("Нет такой позиции в очереди.");
      return;
    }
    const { candidate, reasons } = item;
    const { id } = candidate;
    const old = editorial.feedback(id);
    const keyboard = new InlineKeyboard();
    Object.entries(votes).forEach(([key, label], i) => {
      if (i === 2) keyboard.row();
      keyboard.text(label, `ed:${id}:${key}`);
    });
    await ctx.reply(
      [
        `Позиция ${index + 1} из ${ranked.length} · #${id}`,
        candidate.sourceTitle?.slice(0, 250),
        candidate.sourceUrl.slice(0, 1000),
        reasons.join(", ") || "Нет признаков новизны",
        old?.vote && votes[old.vote],
        old?.comment,
        `Комментарий — /ednote ${id} текст`,
        index + 1 < ranked.length && `Дальше — /editor ${index + 2}`,
      ]
        .filter(Boolean)
        .join("\n"),
      { reply_markup: keyboard },
    );
  });
  bot.callbackQuery(/^ed:(\d+):([a-z]+)$/, async (ctx) => {
    const key = ctx.match[2] as keyof typeof votes;
    const ok = Object.hasOwn(votes, key) && editorial.update(Number(ctx.match[1]), key);
    await ackSilently(ctx, { text: ok ? votes[key] : "Карточка устарела." });
  });
  bot.command("ednote", async (ctx) => {
    const match = /^(\d+)\s+([\s\S]{1,500})$/.exec(ctx.match.trim());
    const ok = match && editorial.update(Number(match[1]), null, match[2]!);
    await ctx.reply(ok ? "Комментарий сохранён." : "Укажите ID из очереди и до 500 символов.");
  });
  bot.command("edmetric", async (ctx) => {
    const [post, source, hours, views, forwards, clicks, extra] = ctx.match.trim().split(/\s+/);
    const count = (value?: string) => (!value || value === "-" ? null : Number(value));
    const ok =
      post &&
      source &&
      source.length <= 48 &&
      !extra &&
      editorial.measure(post, source, Number(hours), Number(views), count(forwards), count(clicks));
    await ctx.reply(
      ok
        ? "Замер сохранён."
        : "Формат /edmetric ID_поста источник часы просмотры пересылки клики. Нет данных — дефис.",
    );
  });
  bot.command("edreport", async (ctx) => {
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: CONFIG.CRON_TZ }).format(new Date());
    const experiment = editorial.lastExperiment();
    const lines = [
      "Оценки владельца по источникам",
      ...editorial.sources().map((s) => `${s.source.slice(0, 70)} · оставить ${s.kept} из ${s.n}`),
      "Выпуски для повторной проверки за 7, 30 и 90 дней",
      ...editorial.followups(day).map((s) => `${s.day} · ${s.title} · ${s.post_id}`),
      ...(experiment
        ? [
            "Последняя собственная проверка",
            experiment.task,
            experiment.method,
            experiment.result,
            experiment.cost,
          ]
        : []),
      "Замеры выпусков",
      ...editorial
        .metrics()
        .map(
          (s) =>
            `${s.source} · ${s.hours} ч · выпусков ${s.n} · просмотров ${s.views} · пересылок на 1000 ${s.rate ?? "—"} · кликов ${s.clicks ?? "—"}`,
        ),
    ];
    await ctx.reply(lines.join("\n").slice(0, 4000));
  });
}
