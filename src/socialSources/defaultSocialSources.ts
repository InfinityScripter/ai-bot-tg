import { TrialSourceKind } from "./types.js";

import type { TrialSource } from "./types.js";

// Public IDs verified against the authors of archived and current status links.
// @cursor_ai was renamed to @build. Never follow a new owner of the old handle.
const pinnedAccounts = [
  ["OpenAIDevs", "1633874951508721686"],
  ["ollama", "1688410127378829312"],
  ["vllm_project", "1774187564276289536"],
  ["build", "1695890961094909952"],
  ["cline", "1875995486110593024"],
] as const;
export const DEFAULT_X_ACCOUNTS = pinnedAccounts.map(([handle]) => handle);
export const X_ACCOUNT_IDS = new Map(
  pinnedAccounts.map(([handle, id]) => [handle.toLowerCase(), id]),
);
export const DEFAULT_REDDIT_COMMUNITIES = ["ClaudeCode", "ClaudeAI", "LocalLLaMA"];

function handles(csv: string, x = false) {
  const unique = new Map<string, string>();
  for (const raw of csv.split(",")) {
    const name = raw.trim().replace(/^@/, "");
    const handle = x && name.toLowerCase() === "cursor_ai" ? "build" : name;
    if (handle && !unique.has(handle.toLowerCase())) unique.set(handle.toLowerCase(), handle);
  }
  return [...unique.values()];
}

/** An empty override disables that platform; XDA stays outside regular collection. */
export function socialSourcesFor(accounts: string, communities: string): TrialSource[] {
  return [
    ...handles(accounts, true).map((handle) => ({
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
      url: `https://www.reddit.com/r/${handle}/`,
      purpose: "Инструменты и практика сообщества",
    })),
  ];
}
