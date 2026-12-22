import { numbersOf } from "./numbersOf.js";

import type { DigestSources } from "./digestPostPrompt.js";
import type { DigestPost } from "../schemas/digestPostSchema.js";

// Keep the unit attached to its value. Never infer exchange rates or convert units.
// A multiplier carries no unit: "3,76×", "3.76x" and "в 3,76 раза" are one fact.
const UNITS =
  /^(?:[%$€£₽]|(?:usd|eur|rub|gbp|доллар[а-я]*|руб(?:л[а-я]*)?|евро|процентн[а-я]*\s+пункт[а-я]*|percentage points?|процент[а-я]*|percent|tokens?|токен[а-я]*|requests?|запрос[а-я]*|parameters?|параметр[а-я]*|мс|ms|миллисекунд[а-я]*|milliseconds?|секунд[а-я]*|seconds?|sec|с|s|минут[а-я]*|minutes?|min|час[а-я]*|hours?|[кмгт]б|[kmgt]b|[kmb])(?=$|[^\p{L}]))/iu;
const ALIASES: [RegExp, string][] = [
  [/^(usd|доллар)/u, "$"],
  [/^(rub|руб)/u, "₽"],
  [/^(eur|евро)/u, "€"],
  [/^gbp/u, "£"],
  [/^(процентн|percentage point)/u, "pp"],
  [/^(процент|percent)/u, "%"],
  [/^(token|токен)/u, "tokens"],
  [/^(request|запрос)/u, "requests"],
  [/^(parameter|параметр)/u, "parameters"],
  [/^(мс$|миллисекунд|millisecond)/u, "ms"],
  [/^(секунд|sec|с$)/u, "s"],
  [/^(минут|minute)/u, "min"],
  [/^(час|hour)/u, "h"],
  [/^гб/u, "gb"],
  [/^мб/u, "mb"],
  [/^кб/u, "kb"],
  [/^тб/u, "tb"],
];

function billingPeriod(tail: string): string {
  const match =
    /^(?:\/|per\s+|an?\s+|в\s+|за\s+)(day|день|month|месяц|year|год|hour|час)(?!\p{L})/iu.exec(
      tail,
    );
  if (!match) return "";
  const period = match[1]!.toLowerCase();
  if (period === "день") return "/day";
  if (period === "месяц") return "/month";
  if (period === "год") return "/year";
  if (period === "час") return "/hour";
  return `/${period}`;
}

const factors = new Map([
  ["два", "2"],
  ["три", "3"],
  ["четыре", "4"],
  ["пять", "5"],
  ["шесть", "6"],
  ["семь", "7"],
  ["восемь", "8"],
  ["девять", "9"],
  ["десять", "10"],
  ["одиннадцать", "11"],
  ["двенадцать", "12"],
  ["две", "2"],
]);

function tokenPeriod(tail: string): string {
  const match =
    /^(?:\/\s*|per\s+|в\s+)([sс]|сек(?:унду)?|seconds?|min(?:ute)?s?|мин(?:уту)?|hours?|час)(?!\p{L})/iu.exec(
      tail,
    );
  if (!match) return "";
  if (/^[sс]/iu.test(match[1]!)) return "/s";
  return /^[mм]/iu.test(match[1]!) ? "/min" : "/hour";
}

function facts(source: string, expandImplied = false): string[] {
  const values: string[] = [];
  let bare: { fact: string; end: number } | undefined;
  const text = source
    .replace(/(\d)к(?!\p{L})/giu, "$1K")
    .replace(
      /(?<!\p{L})в ([а-я]+)(?: или ([а-я]+))? раз(?:а)?(?!\p{L})/giu,
      (original, a: string, b?: string) => {
        const first = factors.get(a.toLowerCase());
        const second = b && factors.get(b.toLowerCase());
        if (!first || (b && !second)) return original;
        return second ? `в ${first} или ${second} раза` : `в ${first} раза`;
      },
    )
    .replace(/&(?:nbsp|#160|#x0*a0);/gi, " ")
    .replace(/(?<!\p{L})(?:ток|tok)(?=\s*\/)/giu, "tokens")
    .replace(/(\d)[-‑](?=(?:минутн|секундн|часов[а-я]))/giu, "$1 ")
    .replace(
      /(^|(?<!\p{L})(?:на|за|через|спустя)\s+)([а-я]+)(?=\s+(?:секунд[ыу]?|минут[ыу]?|час(?:а|ов)?)(?!\p{L}))/giu,
      (_, prefix: string, word: string) => prefix + (factors.get(word.toLowerCase()) ?? word),
    );
  for (const match of text.matchAll(
    /\d{1,3}(?:[ ,\u00a0\u2009\u202f]\d{3})+(?!\d)(?:[.,]\d+)?|\d+(?:[.,]\d+)*/g,
  )) {
    const raw = match[0];
    const left = text.slice(0, match.index).trimEnd();
    const right = text.slice(match.index + raw.length).trimStart();
    const currency = /[$€£₽]$/.exec(left)?.[0];
    const scale =
      /^(?:trillions?|трлн|триллион[а-я]*|billions?|млрд|миллиард[а-я]*|millions?|млн|миллион[а-я]*|thousands?|тыс(?:яч[а-я]*)?|[kmb])(?![\p{L}])/iu
        .exec(right)?.[0]
        .toLowerCase() ?? "";
    const magnitude =
      scale &&
      (/^(tr|тр)/.test(scale)
        ? "trillion"
        : /^(b|млрд|миллиард)/.test(scale)
          ? "billion"
          : /^(m|млн|миллион)/.test(scale)
            ? "million"
            : "thousand");
    const rest = right.slice(scale.length).trimStart();
    let suffix = UNITS.exec(rest)?.[0].toLowerCase() ?? "";
    // In "GPT-6 с новым API" the standalone Cyrillic с is a preposition.
    if (
      suffix === "с" &&
      /^с\s+[\p{L}\d]/iu.test(rest) &&
      (scale ||
        /[a-zA-Z]-?$/u.test(left) ||
        /(?:сходство|сходства|совпадение|корреляция|корреляции)$/iu.test(left) ||
        /^с\s+(интервал|нул[яе]|помощ|уч[её]том|поддержк)/iu.test(rest))
    )
      suffix = "";
    const unit = ALIASES.find(([pattern]) => pattern.test(suffix))?.[1] ?? suffix;
    const sign = /(?:^|[^\p{L}\d])([-+−])[$€£₽]?$/u.exec(left)?.[1]?.replace("−", "-") ?? "";
    // Preserve dotted versions (1.10 must not become 1.1), but "$2.20" is "2,20 $".
    const money = currency || /^[€£₽$]$/u.test(unit);
    const value = !money && raw.includes(".") && !/\s/.test(raw) ? raw : numbersOf(raw).join(".");
    const tail = rest.slice(suffix.length).trimStart();
    const period = unit === "tokens" ? tokenPeriod(tail) : money ? billingPeriod(tail) : "";
    const fact = sign + value + magnitude + (currency ?? "") + unit + period;
    values.push(fact);
    // A bare "B" in a model size can be spelled out as billions of parameters.
    if (
      expandImplied &&
      /^B(?=\s*(?:$|[(),;:.!?–—]))/u.test(right) &&
      /(?<!\p{L})(?:модель|model)(?: генерации изображений)?(?: на)?$/iu.test(left)
    )
      values.push(`${fact}parameters`);
    // Context is always measured in tokens: "1M context" supports "1M токенов".
    if (expandImplied && magnitude && !unit && /^-?(?:context|контекст)/iu.test(rest))
      values.push(`${fact}tokens`);
    // "с 2,52 до 9,48 ток/с": the first figure of a range shares the unit of the second.
    // A spaced dash is punctuation: "Gemini 3 — 50% cheaper" is not a range.
    if (expandImplied && bare && unit && !magnitude) {
      const between = text.slice(bare.end, match.index);
      if (/^(?:\s+(?:до|to)\s+|[-–—])$/iu.test(between)) values.push(bare.fact + unit + period);
    }
    bare = fact === value ? { fact, end: match.index + raw.length } : undefined;
  }
  return values;
}

export function sameDigestFacts(original: string, rewritten: string): boolean {
  return facts(original).join("|") === facts(rewritten).join("|");
}

export class DigestEvidenceError extends Error {
  constructor(
    message: string,
    /** Built from digits and known units only, so it is safe to show to the model. */
    readonly fact?: string,
  ) {
    super(message);
  }
}

function verify(text: string, evidence: string[], label: string): void {
  const supported = new Set(evidence.flatMap((source) => facts(source, true)));
  const unknown = facts(text).find((fact) => !supported.has(fact));
  if (unknown || /\]\(|<[a-z/!]|https?:\/\/|[\r\n]/i.test(text)) {
    throw new DigestEvidenceError(
      `Проверьте дайджест (${label}): ${unknown ? `нет подтверждения для «${unknown}»` : "разметка в тексте"}.`,
      unknown,
    );
  }
}

/** Check only the excerpts actually shown to the model, never URLs or omitted entries. */
export function checkDigestEvidence(
  post: DigestPost,
  sources: DigestSources,
  requireEvidence = false,
): void {
  const selected: string[] = [];
  for (const entry of Object.values(post.sections).flat()) {
    const source = sources.find((item) => item.url === entry.url);
    if (!source) throw new DigestEvidenceError("Не найден источник пункта дайджеста.");
    const texts = [source, ...source.relatedSources].flatMap((s) => [s.title ?? "", s.snippet]);
    const proof = entry.evidence;
    if (requireEvidence && !proof)
      throw new DigestEvidenceError("Нет подтверждающего фрагмента для пункта.");
    if (proof) {
      if (![source.title, source.snippet].some((text) => text.includes(proof.quote)))
        throw new DigestEvidenceError("Цитата отсутствует в источнике.");
      verify(proof.conditions, texts, entry.url);
      verify(proof.limitation, texts, entry.url);
    }
    verify(entry.headline, texts, entry.url);
    if (entry.note) verify(entry.note, texts, entry.url);
    selected.push(...texts);
  }
  verify(post.title, selected, "заголовок");
  verify(post.intro, selected, "вступление");
}
