import { CONFIG } from "../config.js";
import { ProviderName } from "../enums.js";
import { completeChatJson } from "./chatCompletion.js";
import { resolveActiveProvider } from "./providers.js";
import { ReleaseSchema } from "../schemas/releaseSchema.js";
import { buildReleaseUserContent, EXTRACT_RELEASE_SYSTEM_PROMPT } from "./prompts.js";

import type { CandidateStore } from "../store/index.js";
import type { FeedItem, ReleaseResult } from "../types.js";

/**
 * Builds a release directly from the feed item with NO LLM call. Used when the
 * active provider is mock, so the collect → approve → publish pipeline can be
 * exercised without API credits. All prices/context stay null (never invented) —
 * the mock only echoes the source metadata it can see.
 */
function mockRelease(item: FeedItem): ReleaseResult {
  return {
    vendor: item.feedTitle || "unknown",
    model: item.title,
    version: "mock",
    releasedAt: new Date().toISOString(),
    sourceUrl: item.url,
    contextTokens: null,
    priceIn: null,
    priceOut: null,
    changes: [],
    sourceName: item.feedTitle || null,
  };
}

/**
 * The model answered but named no model or version: the source is not one
 * model launch (a newsletter, roundup or paper the confirm check let through).
 * Unlike a timeout or broken JSON this says something about the item itself,
 * so the automatic runner sends it to the news lane instead of a release post.
 */
export class NoModelInSourceError extends Error {}

const isBlank = (value: unknown) => typeof value !== "string" || value.trim() === "";

/** Parses, validates and normalizes a raw JSON string from any provider. */
function finalizeRelease(raw: string | null, item: FeedItem): ReleaseResult {
  if (!raw) {
    throw new Error("LLM не вернул JSON в ответе.");
  }
  let candidate: unknown;
  try {
    candidate = JSON.parse(raw);
  } catch {
    throw new Error("LLM вернул невалидный JSON.");
  }
  const { model, version } = (candidate ?? {}) as { model?: unknown; version?: unknown };
  if (isBlank(model) || isBlank(version)) {
    throw new NoModelInSourceError("в источнике нет названия модели или версии");
  }
  // Only the feed itself owns the source URL. Ignore missing or invented model URLs.
  const parsed = ReleaseSchema.safeParse({
    ...(candidate as Record<string, unknown>),
    sourceUrl: item.url,
  });
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(
      `Ответ LLM не прошёл валидацию: ${issue?.path.join(".")} — ${issue?.message ?? "unknown"}`,
    );
  }
  return parsed.data;
}

/**
 * Extracts a structured ModelRelease from a feed item. Resolves the active
 * provider + model at call time (a stored /model override wins over the env
 * default), then dispatches through the shared chat core (or the no-LLM mock).
 * Throws on refusal or invalid output — the caller marks the candidate
 * rewrite_failed and surfaces the error, so one failure never aborts the batch.
 */
export async function extractRelease(
  item: FeedItem,
  store: CandidateStore,
): Promise<ReleaseResult> {
  const { provider, model } = resolveActiveProvider(store);
  if (provider === ProviderName.Mock) {
    return mockRelease(item);
  }
  const raw = await completeChatJson(provider, model, {
    system: EXTRACT_RELEASE_SYSTEM_PROMPT,
    user: buildReleaseUserContent(item),
    maxTokens: CONFIG.REWRITE_MAX_TOKENS,
    temperature: CONFIG.REWRITE_TEMPERATURE,
    refusalLabel: "обрабатывать релиз",
  });
  return finalizeRelease(raw, item);
}
