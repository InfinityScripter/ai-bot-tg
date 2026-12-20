import { CONFIG } from "../config.js";
import { newsCount } from "./issueSlot.js";
import { CandidateState } from "../enums.js";
import { PublishError } from "../blog/index.js";
import { deliverArticle } from "./sendArticle.js";
import { withLaunchCheck } from "./launchCoverage.js";

import type { CandidateStore } from "../store/index.js";
import type { LaunchCoverage } from "./launchCoverage.js";
import type { IssueOutcome, AssembledIssue } from "./types.js";

/**
 * Sends an assembled issue to the channel. The slot guard comes first (an
 * issue goes out once per slot, whoever asks), then the atomic claim of its
 * posts right before the send, then the send. A rejected rich message has
 * already gone out as text inside deliverArticle. Afterwards, by failure class:
 *  - network or 5xx: it MAY be in the channel. Posts → needs_verification,
 *    the slot is recorded (no resend), the owner checks the channel;
 *  - anything else (429, 403, a failed text fallback): not posted. Posts go
 *    back to the queue, the owner is told.
 * Keep the pre-send slot reservation on local failure. Never retry a delivered issue.
 */
export async function publishIssue(
  store: CandidateStore,
  issue: AssembledIssue,
  notify: (text: string) => Promise<void>,
): Promise<IssueOutcome> {
  const keys = issue.article.items.flatMap((item) => item.linkKeys);
  return withLaunchCheck(store, keys, (status) => sendIssue(store, issue, notify, status));
}

async function sendIssue(
  store: CandidateStore,
  issue: AssembledIssue,
  notify: (text: string) => Promise<void>,
  status: LaunchCoverage,
): Promise<IssueOutcome> {
  const { slot, article } = issue;
  const tell = (text: string) =>
    notify(text).catch((err) => console.warn(`[digest-issue] owner note failed: ${String(err)}`));
  if (store.channelQueue.lastSlot() === slot.key) return { ok: true, outcome: "уже выходил" };
  if (status !== "clear") {
    const reason = status === "seen" ? "релиз уже в канале" : "доставка релиза ждёт сверки";
    await tell(
      `⚠️ Выпуск «${slot.title}» нужно собрать заново, ${reason}. Новости остались в очереди.`,
    );
    return { ok: false, outcome: reason };
  }
  const chatId = CONFIG.TELEGRAM_CHANNEL_ID;
  if (!chatId) {
    await tell(`⚠️ Выпуск «${slot.title}» не отправлен: TELEGRAM_CHANNEL_ID не задан.`);
    return { ok: false, outcome: "TELEGRAM_CHANNEL_ID не задан" };
  }
  const ids = article.items.map((item) => item.candidateId);
  if (
    !store.channelQueue.reserve(
      slot.key,
      ids,
      issue.fallbackText ? issue.fallbackItems.map((item) => item.candidateId) : [],
      article.items.map((item) => item.linkKeys),
    )
  ) {
    await tell(`⚠️ Очередь выпуска «${slot.title}» изменилась до отправки, выпуск не отправлен.`);
    return { ok: false, outcome: "очередь изменилась до отправки" };
  }
  let sent: { messageId: number; rejected: string | null };
  try {
    sent = await deliverArticle(chatId, article, issue.fallbackText);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (!(err instanceof PublishError) || err.maybePosted) {
      try {
        store.channelQueue.settle(slot.key, null, [], () => {
          for (const id of ids) store.setState(id, CandidateState.NeedsVerification, message);
        });
      } catch (stateErr) {
        console.error(
          `[digest-issue] ${slot.key} may be in the channel, parking the posts failed: ${String(stateErr)}`,
        );
      }
      await tell(
        `❓ Выпуск «${slot.title}» не подтверждён: ${message}\n\nОн МОГ выйти. Проверьте канал: повторно бот его не отправит. Для сверки — /channelissues.`,
      );
      return { ok: false, outcome: "не подтверждён, проверьте канал" };
    }
    store.channelQueue.reject(slot.key, ids);
    await tell(`⚠️ Выпуск «${slot.title}» не отправлен: ${message}\nНовости остались в очереди.`);
    return { ok: false, outcome: `не отправлен: ${message}` };
  }
  const delivered = sent.rejected !== null ? issue.fallbackItems : article.items;
  const deliveredIds = delivered.map((item) => item.candidateId);
  try {
    store.channelQueue.settle(slot.key, sent.messageId, deliveredIds, () => {
      store.channelQueue.requeue(ids.filter((id) => !deliveredIds.includes(id)));
      for (const id of deliveredIds) store.setPublished(id, `tg:${sent.messageId}`);
      store.markSeenKeys(delivered.flatMap((item) => item.linkKeys));
    });
  } catch (err) {
    console.error(
      `[digest-issue] ${slot.key} sent as ${sent.messageId}, local commit failed: ${String(err)}`,
    );
    try {
      store.channelQueue.recovery.park(
        slot.key,
        sent.messageId,
        sent.rejected === null ? "rich" : "text",
      );
    } catch (parkError) {
      console.error(
        `[digest-issue] ${slot.key} recovery deferred to restart: ${String(parkError)}`,
      );
    }
    await tell(
      `⚠️ Выпуск «${slot.title}» отправлен (№${sent.messageId}), но сохранить состав не удалось. Повторная отправка заблокирована. Для сверки — /channelissues.`,
    );
    return { ok: false, outcome: "отправлен, состав не сохранён" };
  }
  if (sent.rejected === null)
    return { ok: true, outcome: `опубликован (${newsCount(delivered.length)})` };
  await tell(
    `⚠️ Telegram отклонил статью «${slot.title}» (${sent.rejected}). Выпуск ушёл текстом без фото.`,
  );
  return { ok: true, outcome: `опубликован текстом: ${sent.rejected}` };
}
