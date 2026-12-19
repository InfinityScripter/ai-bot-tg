import { CONFIG } from "../config.js";
import { lastChannelWatch } from "../server/runChannelWatch.js";
import { lastChannelIssue } from "../channelDigest/issueStatus.js";
import {
  pingModel,
  PROVIDERS,
  isMockActive,
  probeHemmingway,
  lastHumanizeOutcome,
  resolveActiveProvider,
} from "../llm/index.js";

import type { HealthCheck } from "./types.js";
import type { CandidateStore } from "../store/index.js";
import type { IssueStatus } from "../channelDigest/types.js";

/** Formats a second count as e.g. "2д 3ч 4м" / "5м 12с". */
export function formatUptime(totalSec: number): string {
  const s = Math.max(0, Math.floor(totalSec));
  const d = Math.floor(s / 86_400);
  const h = Math.floor((s % 86_400) / 3_600);
  const m = Math.floor((s % 3_600) / 60);
  const sec = s % 60;
  if (d > 0) return `${d}д ${h}ч ${m}м`;
  if (h > 0) return `${h}ч ${m}м`;
  if (m > 0) return `${m}м ${sec}с`;
  return `${sec}с`;
}

/** Probes the active LLM provider/model (or reports mock is on). */
export async function checkProvider(
  store: CandidateStore,
  pingFn: typeof pingModel,
): Promise<HealthCheck> {
  const { provider, model } = resolveActiveProvider(store);
  const { label } = PROVIDERS[provider];
  if (isMockActive(store)) {
    return { name: "LLM", ok: true, detail: `mock (без LLM) — ${label}/${model}` };
  }
  const started = Date.now();
  // pingModel never throws by contract, but guard anyway so a misbehaving probe
  // can't reject the whole report — every check must stay isolated.
  let result: Awaited<ReturnType<typeof pingModel>>;
  try {
    result = await pingFn(provider, model);
  } catch (err) {
    return { name: "LLM", ok: false, detail: `${label}/${model}: ${String(err)}` };
  }
  const ms = Date.now() - started;
  return result.ok
    ? { name: "LLM", ok: true, detail: `${label}/${model} (${ms}мс)` }
    : { name: "LLM", ok: false, detail: `${label}/${model}: ${result.error ?? "ошибка"}` };
}

/** Probes that the blog publish API is reachable (HEAD, short timeout). */
export async function checkBlog(fetchFn: typeof fetch): Promise<HealthCheck> {
  const url = CONFIG.BLOG_API_URL.replace(/\/$/, "");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5_000);
  try {
    const res = await fetchFn(url, { method: "HEAD", signal: controller.signal });
    // Any HTTP answer (even 404) means the host is up and routing — that is all
    // this check asserts (it does not authenticate the publish path).
    return { name: "Блог API", ok: true, detail: `${url} → ${res.status}` };
  } catch (err) {
    return { name: "Блог API", ok: false, detail: `${url}: ${String(err)}` };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The humanizer pass: is the key accepted right now, and did the latest pass
 * go through. Both matter because the pass is fail-soft: a broken key or a
 * reply that keeps failing the guards would otherwise only show in the journal
 * while posts quietly publish un-humanized. Off (no key) is a valid setup.
 */
export async function checkHumanizer(fetchFn: typeof fetch): Promise<HealthCheck> {
  const name = "Humanizer";
  const apiKey = CONFIG.HEMMINGWAY_API_KEY;
  if (!apiKey) return { name, ok: true, detail: "выключен (HEMMINGWAY_API_KEY не задан)" };
  const probeError = await probeHemmingway(apiKey, fetchFn);
  if (probeError) return { name, ok: false, detail: `hemmingway-27b: ${probeError}` };
  const last = lastHumanizeOutcome();
  if (!last) return { name, ok: true, detail: "ключ принят, прогонов с запуска не было" };
  const at = last.at.toISOString();
  return last.ok
    ? { name, ok: true, detail: `ключ принят, последний прогон ${at} успешен` }
    : { name, ok: false, detail: `последний прогон ${at} не прошёл: ${last.error}` };
}

/** Formats process memory usage in MiB so RSS vs JS heap growth is visible from /health. */
export function formatMemory(mem: NodeJS.MemoryUsage): string {
  const mib = (bytes: number) => Math.max(0, Math.round(bytes / 1_048_576));
  return `память ${mib(mem.rss)} МБ (куча ${mib(mem.heapUsed)}/${mib(mem.heapTotal)} МБ, вне кучи ${mib(mem.external)} МБ)`;
}

export function processCheck(
  uptimeSec: () => number,
  memoryUsage: () => NodeJS.MemoryUsage = () => process.memoryUsage(),
): HealthCheck {
  return {
    name: "Процесс",
    ok: true,
    detail: `аптайм ${formatUptime(uptimeSec())}, node ${process.version}, ${formatMemory(memoryUsage())}`,
  };
}

export function scheduleCheck(nextRun: (() => Date | null) | undefined): HealthCheck {
  const next = nextRun?.() ?? null;
  return {
    name: "Расписание",
    ok: true,
    detail: next ? `следующий сбор ${next.toISOString()}` : "не запланировано",
  };
}

/**
 * The latest channel sweep: never ran, failed, or how many pages it read and
 * posts it queued. A few unreadable pages keep the row green (they are
 * listed); half or more turn it red.
 */
export function describeChannelWatch(last: ReturnType<typeof lastChannelWatch>): HealthCheck {
  const name = "Каналы";
  if (!last) return { name, ok: true, detail: "ещё не запускалось" };
  if (last.error) return { name, ok: false, detail: last.error };
  const s = last.summary;
  if (!s) return { name, ok: true, detail: "нет данных" };
  const failed = s.failed.length ? `, не прочитались: ${s.failed.join(", ")}` : "";
  return {
    name,
    ok: s.failed.length * 2 < s.pages + s.failed.length,
    detail: `страниц ${s.pages}, подходящих ${s.eligible}, в очередь ${s.queued}${failed}`,
  };
}

/** The sweep row plus the last issue's outcome; a failed issue turns the row red. */
export function withIssue(check: HealthCheck, issue: IssueStatus | null): HealthCheck {
  if (!issue) return check;
  return {
    ...check,
    ok: check.ok && issue.ok,
    detail: `${check.detail}; выпуск ${issue.slot}: ${issue.outcome}`,
  };
}

export function checkChannels(): HealthCheck {
  if (!CONFIG.CHANNEL_WATCH_CRON)
    return { name: "Каналы", ok: true, detail: "выключено (CHANNEL_WATCH_CRON не задан)" };
  if (!CONFIG.CHANNEL_DIGEST_CRON)
    return { name: "Каналы", ok: false, detail: "выпуск выключен (CHANNEL_DIGEST_CRON не задан)" };
  return withIssue(describeChannelWatch(lastChannelWatch()), lastChannelIssue());
}
