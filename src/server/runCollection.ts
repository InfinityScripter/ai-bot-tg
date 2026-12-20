import { CONFIG } from "../config.js";
import { logMemory } from "../logMemory.js";
import { RelevanceMode } from "../enums.js";
import { isReleaseItem } from "../llm/detectRelease.js";
import { assessStory } from "../bot/editorialRanking.js";
import { emitRelevanceDecisions } from "../auditEmit.js";
import { loadFeedImages } from "../feeds/fetchAllFeeds.js";
import { detectKind, filterRelevant } from "../llm/index.js";
import { mergeFeedStories } from "../feeds/mergeFeedStories.js";
import { fetchAllFeeds, parseKeywords, curateForQueue } from "../feeds/index.js";

import type { CandidateStore } from "../store/index.js";
import type { RunSummary, ProcessCandidate } from "./types.js";

// The bot installs @grammyjs/auto-retry, which waits out any 429 retry_after
// and resubmits — grammY's recommended approach over proactive throttling. So
// the default send spacing is 0; a caller can still pass a delay if desired.
const SEND_SPACING_MS = 0;

/**
 * Runs one collection cycle: fetch feeds → dedup-insert → invoke the configured
 * action for every fresh item. Production wires automatic rewrite + publish;
 * keeping that action injected leaves filtering/dedup independently testable.
 * Caps new candidates per run (MAX_PER_RUN).
 *
 * Both the daily cron and the /fetch command call this.
 */
export async function runCollection(
  store: CandidateStore,
  processCandidate: ProcessCandidate,
  spacingMs: number = SEND_SPACING_MS,
): Promise<RunSummary> {
  const summary: RunSummary = {
    fetched: 0,
    afterFilter: 0,
    afterDedup: 0,
    afterRelevance: 0,
    droppedRelevance: 0,
    fresh: 0,
    published: 0,
    failed: 0,
    filterActive: false,
  };

  // A crash during rewrite is recovered to `collected`. Resume only rows that
  // were explicitly created by an automatic batch; manual drafts share the
  // same state and must keep their approval flow.
  const recovered = store.listRecoveredAutomatic().slice(0, CONFIG.MAX_PER_RUN);
  for (const candidate of recovered) {
    try {
      await processCandidate(candidate);
      summary.published += 1;
    } catch (err) {
      summary.failed += 1;
      // eslint-disable-next-line no-console
      console.warn(`[collector] failed to resume #${candidate.id}: ${String(err)}`);
    }
  }

  const pendingImages = new Set<string>();
  const items = await fetchAllFeeds(undefined, pendingImages);
  const include = parseKeywords(CONFIG.FILTER_INCLUDE);
  const exclude = parseKeywords(CONFIG.FILTER_EXCLUDE);
  summary.fetched = items.length;
  summary.filterActive = include.length > 0 || exclude.length > 0;

  // Filter by optional keywords, then order newest-first, so the MAX_PER_RUN cap
  // keeps the freshest relevant items instead of feed-concatenation order.
  const curated = curateForQueue(items, include, exclude);
  summary.afterFilter = curated.length;

  // Two guards keep the (LLM-backed) relevance filter cheap and non-stalling:
  //  (1) Dedup BEFORE classifying — an already-seen item is dropped at insert
  //      anyway, so scoring it is pure waste.
  //  (2) Cap how many items are classified per run — items are newest-first and
  //      we only need MAX_PER_RUN fresh cards, so scoring the whole (thousands-
  //      strong) feed backlog every run is pointless.
  // Without these, mode='on' fired HUNDREDS of SERIAL LLM calls per run (the
  // big AI feed set), which made /fetch crawl and could stall it outright when
  // the model was slow. insertCollected still dedups as a race backstop.
  const unseen = curateForQueue(mergeFeedStories(curated, store), [], []);
  summary.afterDedup = unseen.length;
  const classifyBudget = Math.max(CONFIG.MAX_PER_RUN * 4, 40);
  const toClassify = unseen.slice(0, classifyBudget);

  // Topic relevance filter (AI/tech) over the freshest slice. In off/shadow mode
  // kept === toClassify, so nothing is dropped until the owner flips
  // RELEVANCE_MODE=on. Older unseen items beyond the budget are reconsidered on
  // a later run (newest-first means fresh items always get priority).
  const { kept, decisions } = await filterRelevant(toClassify, store);
  await loadFeedImages(kept, pendingImages);
  summary.afterRelevance = kept.length;
  summary.droppedRelevance = toClassify.length - kept.length;

  // Insert and process one item at a time. Persisting the whole batch first is
  // unsafe: a restart during candidate #1 would leave #2…N marked seen but never
  // processed. Decide kind BEFORE insert because news/release share one dedup key.
  const remaining = Math.max(0, CONFIG.MAX_PER_RUN - recovered.length);
  const editorial = CONFIG.DIGEST_POSTS === "on" && CONFIG.DIGEST_EDITORIAL === "on";
  const pool = editorial ? kept.slice(0, 40) : kept;
  // Preserve release slots and cap expensive detection. Rank the other stories before admission.
  if (editorial) {
    const news = pool
      .filter((item) => !isReleaseItem(item))
      .map((item) => ({ item, score: assessStory(item.title, item.snippet, false).score }))
      .sort((a, b) => b.score - a.score);
    let next = 0;
    for (const [index, item] of pool.entries())
      if (!isReleaseItem(item)) pool[index] = news[next++]!.item;
  }
  for (let i = 0; i < pool.length; i += 1) {
    const item = pool[i]!;
    if (summary.fresh >= remaining) {
      if (!editorial || remaining === 0) break;
      if (isReleaseItem(item) || item.dedupKey.startsWith("whenreset:")) continue;
    }
    const kind = await detectKind(item, store);
    const id = store.insertCollected({ ...item, kind }, true);
    if (id === null) continue;
    summary.fresh += 1;
    const candidate = store.get(id);
    if (!candidate) continue;
    try {
      await processCandidate(candidate);
      summary.published += 1;
    } catch (err) {
      summary.failed += 1;
      // eslint-disable-next-line no-console
      console.warn(`[collector] failed to process #${id}: ${String(err)}`);
    }
    // Telegram allows ~1 msg/sec to one chat; space the burst so a full
    // MAX_PER_RUN batch doesn't trip 429. No delay after the last one.
    if (spacingMs > 0 && i < kept.length - 1) {
      await new Promise((r) => setTimeout(r, spacingMs));
    }
  }

  // eslint-disable-next-line no-console
  console.log(
    `[collector] run done: fetched=${summary.fetched} afterFilter=${summary.afterFilter} ` +
      `afterDedup=${summary.afterDedup} afterRelevance=${summary.afterRelevance} ` +
      `droppedRelevance=${summary.droppedRelevance} ` +
      `fresh=${summary.fresh} published=${summary.published} failed=${summary.failed}`,
  );

  // Mirror the relevance decisions into the backend audit log. Mode 'off'
  // produces no decisions; the mode here must match the one filterRelevant
  // resolved (both read CONFIG.RELEVANCE_MODE). Fire-and-forget and fail-silent:
  // emitRelevanceDecisions never throws, so a backend outage cannot break the run.
  const mode = CONFIG.RELEVANCE_MODE;
  if (CONFIG.RELEVANCE_AUDIT && mode !== RelevanceMode.Off && decisions.length > 0) {
    await emitRelevanceDecisions(decisions, mode);
  }

  logMemory("runCollection-done", { fetched: items.length });
  return summary;
}
