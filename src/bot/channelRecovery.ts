import type { Bot } from "grammy";

import { CONFIG } from "../config.js";
import { logEditError } from "./edit.js";
import { isOwnerDm } from "./isOwnerDm.js";

import type { CandidateStore } from "../store/index.js";

export async function notifyChannelRecovery(bot: Bot, store: CandidateStore) {
  for (const item of store.channelQueue.recovery.open()) {
    const command = `/resolvechannel ${item.id}`;
    const text = [
      `Проверьте канал за ${item.slot}. Отправка заблокирована до сверки.`,
      item.urls.slice(0, 3000),
      item.format &&
        `Telegram подтвердил отправку. Для записи состава — ${command} ${item.format} ${item.message_id}`,
      !item.format && `Вышла статья (${item.total} материалов) — ${command} rich ID`,
      !item.format &&
        item.fallback &&
        `Вышел текст (${item.fallback} материалов) — ${command} text ID`,
      !item.format && "Вместо ID укажите номер сообщения в канале.",
      !item.format && `Проверили, что выпуска нет — ${command} absent`,
    ]
      .filter(Boolean)
      .join("\n");
    await bot.api
      .sendMessage(CONFIG.OWNER_TELEGRAM_ID, text, { link_preview_options: { is_disabled: true } })
      .catch(logEditError("channel recovery"));
  }
}

export function registerChannelRecovery(bot: Bot, store: CandidateStore) {
  bot.command("channelissues", async (ctx) => {
    if (!isOwnerDm(ctx)) return;
    if (!store.channelQueue.recovery.open().length)
      await ctx.reply("Нет выпусков канала для сверки.");
    else await notifyChannelRecovery(bot, store);
  });
  bot.command("resolvechannel", async (ctx) => {
    if (!isOwnerDm(ctx)) return;
    const match = /^(\d+)\s+(?:(rich|text)\s+(\d+)|absent)$/.exec(ctx.match.trim());
    const mode = match?.[2] === "rich" ? "rich" : match?.[2] === "text" ? "text" : "absent";
    const done =
      match && store.channelQueue.recovery.resolve(Number(match[1]), mode, Number(match[3]));
    await ctx.reply(
      done
        ? "Результат записан без отправки в канал."
        : "Проверьте номер выпуска и формат команды в /channelissues.",
    );
  });
}
