import { TrialSourceKind } from "./types.js";

import type { TrialSource } from "./types.js";

export const DEFAULT_X_ACCOUNTS = ["OpenAIDevs", "ollama", "vllm_project", "cursor_ai", "cline"];
export const DEFAULT_REDDIT_COMMUNITIES = ["ClaudeCode", "ClaudeAI"];

/** An empty override disables that platform; XDA stays outside regular collection. */
export function socialSourcesFor(accounts: string, communities: string): TrialSource[] {
  const handles = (csv: string) => [
    ...new Set(
      csv
        .split(",")
        .map((s) => s.trim().replace(/^@/, ""))
        .filter(Boolean),
    ),
  ];
  return [
    ...handles(accounts).map((handle) => ({
      id: `x/${handle}`,
      kind: TrialSourceKind.X,
      handle,
      url: `https://x.com/${handle}`,
      purpose: "Постоянный сбор первичных объявлений",
    })),
    ...handles(communities).map((handle) => ({
      id: `reddit/${handle}`,
      kind: TrialSourceKind.Reddit,
      handle,
      url: `https://www.reddit.com/r/${handle}/.rss`,
      purpose: "Инструменты и практика сообщества",
    })),
  ];
}
