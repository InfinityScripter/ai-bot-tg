import { CONFIG } from "../config.js";
import { humanizeText } from "./humanize.js";
import { reviewDigest } from "./reviewDigest.js";
import { completeChatJson } from "./chatCompletion.js";
import { resolveActiveProvider } from "./providers.js";
import { bindReferences } from "./editorialReferences.js";
import { ProviderName, CandidateState } from "../enums.js";
import { withDigestAttribution } from "./digestAttribution.js";
import { DigestPostSchema } from "../schemas/digestPostSchema.js";
import { digestContext, type DigestSources } from "./digestPostPrompt.js";
import { sameDigestFacts, checkDigestEvidence } from "./digestEvidence.js";

import type { Candidate } from "../types.js";
import type { CandidateStore } from "../store/index.js";
import type { DigestPost, DigestEntry } from "../schemas/digestPostSchema.js";

/**
 * Builds the digest without an LLM (mock provider): every item becomes a
 * "news" entry from its own title. Exercises the queue → build → preview →
 * publish flow without credits; never the production editorial path.
 */
function mockDigestPost(candidates: Candidate[]): DigestPost {
  return {
    title: `Что нового в мире AI: ${candidates.length} новостей`,
    intro: "Собрали самое важное в одном посте.",
    sections: {
      hot: [],
      news: candidates.map((c) => ({
        url: c.sourceUrl,
        headline: c.sourceTitle || c.sourceUrl,
      })),
      materials: [],
      cases: [],
    },
  };
}

/** Total entry count across all four sections. */
export function countDigestEntries(post: DigestPost): number {
  const { hot, news, materials, cases } = post.sections;
  return hot.length + news.length + materials.length + cases.length;
}

/**
 * Parses + validates the raw LLM JSON into a DigestPost. Entries whose url is
 * not among the source candidates' URLs are DROPPED (the model may only link
 * what it was given — same allow-list policy as finalizeRewrite), and a result
 * with fewer than DIGEST_MIN_ITEMS surviving entries throws, so a degenerate
 * or heavily-hallucinated answer never publishes.
 */
export function finalizeDigestPost(
  raw: string | null,
  allowedUrls: Set<string>,
  sources?: DigestSources,
): DigestPost {
  if (!raw) throw new Error("LLM не вернул JSON в ответе.");
  let candidate: unknown;
  try {
    candidate = sources ? bindReferences(raw, sources) : JSON.parse(raw);
  } catch {
    throw new Error("LLM вернул невалидный JSON.");
  }
  const parsed = DigestPostSchema.safeParse(candidate);
  if (!parsed.success) {
    throw new Error(`Ответ LLM не прошёл валидацию дайджеста: ${parsed.error.message}`);
  }
  const remaining = new Set(allowedUrls);
  const keepAllowed = (entries: DigestEntry[]) =>
    entries.filter((entry) => remaining.delete(entry.url));
  const post: DigestPost = {
    ...parsed.data,
    title: parsed.data.title.slice(0, 100),
    sections: {
      hot: keepAllowed(parsed.data.sections.hot),
      news: keepAllowed(parsed.data.sections.news),
      materials: keepAllowed(parsed.data.sections.materials),
      cases: keepAllowed(parsed.data.sections.cases),
    },
  };
  if (countDigestEntries(post) < CONFIG.DIGEST_MIN_ITEMS) {
    throw new Error(
      `После валидации в дайджесте осталось меньше ${CONFIG.DIGEST_MIN_ITEMS} пунктов.`,
    );
  }
  return post;
}

/** Schema limit for intro and note (digestPostSchema). */
const PROSE_MAX = 500;
const LINK_OR_HTML = /\]\(|<[a-z/!]|https?:\/\//i;

/**
 * Humanizes one digest line. The intro is the summary and notes appear in the
 * body as-is (renderDigestMarkdown), so unlike the post body there is no
 * sanitizer after the pass: a reply that brings a link or HTML, or no longer
 * fits the schema limit, is refused and the model's own line stays. Newlines
 * are collapsed because one inside a note breaks the bullet list.
 */
async function humanizeLine(text: string): Promise<string> {
  const line = text.replace(/\s+/g, " ").trim();
  const humanized = (await humanizeText(line)).replace(/\s+/g, " ").trim();
  return !humanized ||
    LINK_OR_HTML.test(humanized) ||
    humanized.length > PROSE_MAX ||
    !sameDigestFacts(line, humanized)
    ? text
    : humanized;
}

/**
 * Humanizer pass over the digest prose: the intro and every note, one call
 * each. One call per line (~17 short calls a day) instead of one joined call
 * because mapping a joined reply back by paragraph count can silently attach
 * a note to the wrong headline when the model merges one paragraph and splits
 * another. Headlines and URLs are never sent.
 */
async function humanizeDigest(post: DigestPost): Promise<DigestPost> {
  const withNotes = async (entries: DigestEntry[]): Promise<DigestEntry[]> => {
    const out: DigestEntry[] = [];
    for (const entry of entries) {
      out.push(entry.note ? { ...entry, note: await humanizeLine(entry.note) } : entry);
    }
    return out;
  };
  const { hot, news, materials, cases } = post.sections;
  return {
    ...post,
    intro: await humanizeLine(post.intro),
    sections: {
      hot: await withNotes(hot),
      news: await withNotes(news),
      materials: await withNotes(materials),
      cases: await withNotes(cases),
    },
  };
}

/**
 * Builds the daily digest post from the queued candidates via the active LLM
 * (or the mock). Resolves provider/model at call time (a /model override wins)
 * and dispatches through the same chat core as the rewriter. Throws on
 * refusal/invalid output so the digest flow can surface it to the owner.
 */
export async function buildDigestPost(
  candidates: Candidate[],
  store: CandidateStore,
): Promise<DigestPost> {
  const { provider, model } = resolveActiveProvider(store);
  if (provider === ProviderName.Mock) {
    return withDigestAttribution(mockDigestPost(candidates), candidates);
  }
  const experimental = CONFIG.DIGEST_EDITORIAL === "on";
  if (experimental && provider === ProviderName.Codex) {
    throw new Error("Для экспериментального выпуска нужен API с ограничением токенов и времени.");
  }
  const { items, user, system } = digestContext(
    candidates,
    store
      .listRecentStories(3)
      .filter(
        (candidate) =>
          candidate.state === CandidateState.Published && candidate.rewriteJson !== null,
      ),
    store.digestIssues.recent(),
    experimental,
  );
  // Reserve 30 of the 120 seconds for the upstream finalist reader.
  const signal = experimental ? AbortSignal.timeout(90_000) : undefined;
  const started = Date.now();
  const generate = (instruction: string, requestText: string, temperature = 0) =>
    completeChatJson(provider, model, {
      system: instruction,
      user: requestText,
      ...(signal && {
        signal,
        onUsage: (input: number | undefined, output: number | undefined) => {
          console.log(
            `[editorial] model=${model} items=${items.length} generationMs=${Date.now() - started} inputTokens=${input ?? "unknown"} outputTokens=${output ?? "unknown"}`,
          );
        },
        maxRetries: 0,
      }),
      maxTokens: experimental
        ? Math.min(4096, CONFIG.REWRITE_MAX_TOKENS)
        : CONFIG.REWRITE_MAX_TOKENS,
      temperature,
      refusalLabel: "собирать дайджест-пост",
    });
  const urls = new Set(items.map((item) => item.url));
  const draft = async () =>
    finalizeDigestPost(
      await generate(system, user, CONFIG.REWRITE_TEMPERATURE),
      urls,
      experimental ? items : undefined,
    );
  // The model sometimes picks two items out of fifteen: one more try saves the day's issue.
  const post = await draft().catch((err) => {
    if (!experimental) throw err;
    console.warn(`[editorial] draft failed, asking again: ${String(err)}`);
    return draft();
  });
  // A second pass checks attribution and conditions; never publish an unreviewed draft.
  if (!experimental) checkDigestEvidence(post, items);
  const reviewed = experimental
    ? await reviewDigest(post, items, generate)
    : await humanizeDigest(post);
  return withDigestAttribution(reviewed, candidates);
}
