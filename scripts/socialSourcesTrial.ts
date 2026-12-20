import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { mkdir, writeFile } from "node:fs/promises";

import { DEFAULT_FEEDS } from "../src/feeds/defaultFeedUrls.js";
import { TrialSourceKind } from "../src/socialSources/types.js";
import { DEFAULT_CHANNELS } from "../src/feeds/defaultChannelList.js";
import { fetchTrialSource } from "../src/socialSources/fetchTrialSource.js";
import { compareTrialItems } from "../src/socialSources/compareTrialItems.js";
import { createRedditReader } from "../src/socialSources/readRedditMentions.js";
import { DEFAULT_TRIAL_SOURCES } from "../src/socialSources/defaultTrialSources.js";

import type { TrialSource, TrialResult } from "../src/socialSources/types.js";

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      out: { type: "string" },
      days: { type: "string", default: "7" },
      limit: { type: "string", default: "50" },
      timeout: { type: "string", default: "15000" },
    },
  });
  const days = Number(values.days);
  const limit = Number(values.limit);
  const timeoutMs = Number(values.timeout);
  if (
    !Number.isInteger(days) ||
    days < 1 ||
    days > 30 ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 100 ||
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 1000 ||
    timeoutMs > 60000
  ) {
    throw new Error("Допустимы --days 1..30, --limit 1..100, --timeout 1000..60000");
  }
  const startedAt = new Date().toISOString();
  const now = Date.now();
  const { readMentions } = createRedditReader(timeoutMs);
  const options = {
    now,
    readMentions,
    since: now - days * 86400_000,
    limit,
    timeoutMs,
    xThreads: true,
  };
  const out = resolve(values.out ?? `outputs/source-trial/${startedAt.replace(/[:.]/g, "-")}`);
  await mkdir(out, { recursive: true });
  async function collect(sources: TrialSource[]): Promise<TrialResult[]> {
    const results: TrialResult[] = [];
    for (const source of sources) {
      const result = await fetchTrialSource(source, options);
      results.push(result);
      console.log(
        `[source-trial] ${source.id}: ${result.error ?? `${result.items.length}/${result.readCount}`}`,
      );
      await writeFile(
        resolve(out, "progress.json"),
        JSON.stringify({ startedAt, cohort: sources[0]?.id, results }, null, 2),
      );
      for (const warning of result.warnings ?? [])
        console.warn(`[source-trial] ${source.id}: ${warning}`);
    }
    return results;
  }
  const candidates = await collect(DEFAULT_TRIAL_SOURCES);
  await writeFile(resolve(out, "candidates.json"), JSON.stringify(candidates, null, 2));
  const baselineSources: TrialSource[] = [
    ...DEFAULT_FEEDS.map((url, index) => ({
      id: `baseline/rss/${index + 1}`,
      kind: TrialSourceKind.Rss,
      url,
      purpose: "Текущий список RSS по умолчанию",
    })),
    ...DEFAULT_CHANNELS.map(({ name }) => ({
      id: `baseline/telegram/${name}`,
      kind: TrialSourceKind.Telegram,
      url: `https://t.me/s/${name}`,
      purpose: "Текущий список Telegram по умолчанию",
    })),
  ];
  const baseline = await collect(baselineSources);
  const compared = compareTrialItems(candidates, baseline);
  const report = {
    version: 1,
    mode: "read-only-trial",
    startedAt,
    finishedAt: new Date().toISOString(),
    options,
    baselineScope: "default-lists; RSS/Telegram preview snapshots; no production config or ledger",
    candidates,
    baseline,
    compared,
  };
  await writeFile(resolve(out, "report.json"), JSON.stringify(report, null, 2));
  const candidateItems = candidates.reduce((sum, result) => sum + result.items.length, 0);
  const baselineItems = baseline.reduce((sum, result) => sum + result.items.length, 0);
  const failures = [...candidates, ...baseline].filter(({ error }) => error);
  const partial = candidates.filter(({ warnings }) => warnings?.length);
  const lines = [
    "# Пробный сбор дополнительных источников",
    "",
    `Окно: ${new Date(options.since).toISOString()} — ${startedAt}.`,
    `Новые источники: ${candidateItems} записей; текущие списки: ${baselineItems}.`,
    `Совпадение исходной ссылки: ${compared.filter(({ overlap }) => overlap.length).length}. Ошибок источников: ${failures.length}. Источников с предупреждениями: ${partial.length}.`,
    "",
    "Сохранён локальный снимок. Публикаций, отправок, вызовов LLM и записей в рабочую очередь нет.",
    "Для Reddit сохранены упоминания в обзорах. Дата относится к обзору, время исходной публикации неизвестно.",
    "Отсутствие совпавшей ссылки не доказывает новизну темы. RSS и Telegram возвращают ограниченные страницы; боевые переопределения списков не читались.",
    "",
    "| Источник | Прочитано | В окне | Результат |",
    "| --- | ---: | ---: | --- |",
    ...candidates.map(
      ({ source, readCount, items, error, warnings }) =>
        `| ${source.id} | ${readCount} | ${items.length} | ${(error || warnings?.join(" · ") || "Прочитан снимок").replace(/[\r\n|]/g, " ").slice(0, 450)} |`,
    ),
    "",
    "## Ошибки сравнения с текущими источниками",
    "",
    ...baseline
      .filter(({ error }) => error)
      .map(
        ({ source, error }) =>
          `- ${source.id}: ${source.url} — ${error?.replace(/\n/g, " ").slice(0, 160)}`,
      ),
    "",
    "Полные тексты, даты, ссылки, статусы и совпадения сохранены в report.json.",
    "",
  ];
  await writeFile(resolve(out, "summary.md"), lines.join("\n"));
  console.log(
    `[source-trial] Готово: ${out}; ${candidateItems} кандидатов, ${baselineItems} для сравнения.`,
  );
  if (candidates.every(({ error }) => error)) process.exitCode = 1;
}

main().catch((error) => {
  console.error("[source-trial]", error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
