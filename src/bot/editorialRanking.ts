import { canonicalizeStoryUrl } from "../utils.js";

import type { Candidate } from "../types.js";

export function assessStory(title: string, snippet: string, repeated: boolean) {
  const text = `${title} ${snippet}`;
  const reasons = [];
  if (
    /tutorial|how to|пошаг|инструкц|пример|разбор|провер|ускор|исправ|сравн|experiment|compar|tested|эксперимент|тест[а-я]*\s/iu.test(
      text,
    )
  )
    reasons.push("практический пример");
  if (
    /\d+\s*(?:%|мс|сек|тест|запрос|ms|tests|tokens)|github\.com\/|исходный код|benchmark|репозитори/iu.test(
      text,
    )
  )
    reasons.push("есть измерения или код");
  if (!repeated) reasons.push("новая ссылка");
  let score = reasons.length;
  if (repeated) {
    reasons.push("уже публиковали");
    score -= 3;
  }
  if (/купите|промокод|sponsored|buy now|реклам[аы]|скидка по|без доказательств/iu.test(text)) {
    reasons.push("возможная реклама");
    score -= 3;
  }
  if (
    /только фрагмент|продолжение недоступно|неполный тред|тред неполный|thread incomplete/iu.test(
      text,
    )
  ) {
    reasons.push("неполный источник");
    score -= 2;
  }
  return { reasons, score };
}

export function rankCandidates(queue: Candidate[], recent: { url: string }[]) {
  const known = new Set(recent.map((story) => canonicalizeStoryUrl(story.url)));
  return queue
    .slice(0, 40)
    .map((candidate) => ({
      candidate,
      ...assessStory(
        candidate.sourceTitle ?? "",
        candidate.snippet ?? "",
        known.has(canonicalizeStoryUrl(candidate.sourceUrl)),
      ),
    }))
    .sort(
      (a, b) =>
        b.score - a.score || (b.candidate.publishedAt ?? 0) - (a.candidate.publishedAt ?? 0),
    );
}
