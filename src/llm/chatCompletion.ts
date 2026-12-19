import Anthropic from "@anthropic-ai/sdk";

import { CONFIG } from "../config.js";
import { runCodex } from "./runCodex.js";
import { ProviderKind } from "../enums.js";
import { chatUrl, PROVIDERS } from "./providers.js";

import type { ProviderName } from "../enums.js";
import type { ProviderSpec, ChatJsonRequest } from "./types.js";

/**
 * The one provider-agnostic chat-completion core shared by every LLM feature
 * (rewrite, digest, release extraction, relevance classify). Each feature keeps
 * its own prompt, mock and result validation; THIS module owns how a provider is
 * actually called — the Anthropic SDK path, the OpenAI-compatible fetch path and
 * the Codex CLI path (runCodex.ts; maxTokens/temperature do not apply there),
 * with a single place for auth, sampling params, refusal handling and error
 * labeling. Supporting a new provider kind touches only this file.
 */

// One SDK client for all features (previously duplicated per feature module).
// maxRetries is capped here too (belt-and-suspenders with the per-request option
// below) so no code path can inherit the SDK's default of 2 — on a degraded
// provider that default multiplies the back-off and makes /fetch look frozen.
const client = new Anthropic({
  apiKey: CONFIG.ANTHROPIC_API_KEY,
  maxRetries: CONFIG.LLM_MAX_RETRIES,
});

/** Extracts the text from the first text content block of a message response. */
function extractText(response: Anthropic.Message): string {
  for (const block of response.content) {
    if (block.type === "text") return block.text;
  }
  return "";
}

/**
 * Pulls the first balanced-looking JSON object out of a text blob. Exported so
 * the eval harness can mirror the production reply→JSON step on recorded model
 * output (which may carry surrounding prose) instead of duplicating it.
 */
export function extractJson(text: string): string | null {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) return null;
  return text.slice(start, end + 1);
}

/**
 * Calls Claude (Anthropic SDK), with prompt caching on the system block. A hard
 * per-request timeout + retry cap is passed as the second (RequestOptions) arg:
 * without it the SDK waits out its ~10-min default and retries twice, and since
 * collection classifies items serially, one stalled call makes /fetch hang.
 */
async function completeWithAnthropic(model: string, req: ChatJsonRequest): Promise<string> {
  const response = await client.messages.create(
    {
      model,
      max_tokens: req.maxTokens,
      ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
      system: [{ type: "text", text: req.system, cache_control: { type: "ephemeral" } }],
      messages: [{ role: "user", content: req.user }],
    },
    {
      timeout: CONFIG.LLM_TIMEOUT_MS,
      maxRetries: req.maxRetries ?? CONFIG.LLM_MAX_RETRIES,
      ...(req.signal && { signal: req.signal }),
    },
  );

  // 'refusal' may not be in this SDK version's StopReason union — compare as a
  // widened string so the guard works regardless of SDK version.
  if ((response.stop_reason as string) === "refusal") {
    throw new Error(`Claude отказался ${req.refusalLabel} (refusal).`);
  }
  req.onUsage?.(response.usage?.input_tokens, response.usage?.output_tokens);
  return extractText(response);
}

interface OpenAIChatResponse {
  choices?: { message?: { content?: string }; finish_reason?: string }[];
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    completion_tokens_details?: { reasoning_tokens?: number };
  };
}

/**
 * Calls any OpenAI-compatible chat-completions endpoint (Gemini, GLM, DeepSeek,
 * OpenRouter). No SDK — a single fetch. response_format=json_object nudges the
 * model toward pure JSON, but callers still extract+validate defensively.
 *
 * A hard timeout is enforced with AbortSignal.timeout: bare fetch has no timeout,
 * so a stalled upstream would hang the request indefinitely (same freeze the
 * Anthropic path guards against). On abort the fetch rejects and is surfaced as
 * a readable error — a relevance classify then fails open (keep). fetch has no
 * built-in retry, so LLM_MAX_RETRIES applies only to the Anthropic SDK path;
 * this path made no retries before either (no regression).
 */
async function completeWithOpenAICompat(
  spec: ProviderSpec,
  model: string,
  req: ChatJsonRequest,
): Promise<string> {
  let response: Response;
  try {
    response = await fetch(chatUrl(spec), {
      method: "POST",
      signal: req.signal
        ? AbortSignal.any([req.signal, AbortSignal.timeout(CONFIG.LLM_TIMEOUT_MS)])
        : AbortSignal.timeout(CONFIG.LLM_TIMEOUT_MS),
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${spec.apiKey()}`,
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: req.system },
          { role: "user", content: req.user },
        ],
        response_format: { type: "json_object" },
        max_tokens: req.maxTokens,
        ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
        ...spec.extraBody,
      }),
    });
  } catch (err) {
    throw new Error(`Не удалось связаться с ${spec.label}: ${String(err)}`);
  }

  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(`${spec.label} ответил ${response.status}: ${text.slice(0, 200)}`);
  }

  const data = (await response.json()) as OpenAIChatResponse;
  req.onUsage?.(data.usage?.prompt_tokens, data.usage?.completion_tokens);
  const choice = data.choices?.[0];
  const content = choice?.message?.content ?? "";
  // A reasoning model can spend the whole max_tokens thinking and stop before
  // the answer; say so instead of the caller's generic "no JSON".
  if (choice?.finish_reason === "length" && content.trim() === "") {
    const reasoning = data.usage?.completion_tokens_details?.reasoning_tokens ?? "?";
    const total = data.usage?.completion_tokens ?? req.maxTokens;
    throw new Error(
      `${spec.label}: пустой ответ, ${reasoning} из ${total} токенов ушли на рассуждения (finish_reason=length).`,
    );
  }
  return content;
}

/**
 * Completes a chat request against a specific provider+model and returns the
 * first JSON object found in the reply, or null when the reply carried none.
 * Throws a readable, provider-labeled Error on refusal / network / non-OK
 * responses. The mock provider never reaches here — each feature builds its own
 * domain mock before dispatching.
 */
export async function completeChatJson(
  provider: ProviderName,
  model: string,
  req: ChatJsonRequest,
): Promise<string | null> {
  const spec = PROVIDERS[provider];
  if (spec.kind === ProviderKind.Mock) {
    throw new Error("Mock-провайдер не имеет chat-endpoint — обрабатывается вызывающим кодом.");
  }
  const text =
    spec.kind === ProviderKind.Anthropic
      ? await completeWithAnthropic(model, req)
      : spec.kind === ProviderKind.CodexCli
        ? await runCodex(`${req.system}\n\n${req.user}`, { model })
        : await completeWithOpenAICompat(spec, model, req);
  return extractJson(text);
}
