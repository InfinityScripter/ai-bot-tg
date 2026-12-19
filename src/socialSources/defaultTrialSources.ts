import { TrialSourceKind } from "./types.js";

import type { TrialSource } from "./types.js";

export const REDDIT_TRIAL_COMMUNITIES = [
  { handle: "LocalLLaMA", purpose: "Открытые модели, локальный запуск, измерения" },
  { handle: "ClaudeCode", purpose: "Практика Claude Code, агенты, инструменты" },
  { handle: "codex", purpose: "Практика Codex и программирование с агентами" },
  { handle: "ClaudeAI", purpose: "Обновления Claude и опыт пользователей" },
  { handle: "ollama", purpose: "Локальные модели и инфраструктура запуска" },
  { handle: "MachineLearning", purpose: "Исследования и воспроизводимые проекты" },
];

export const X_TRIAL_ACCOUNTS = [
  { handle: "OpenAIDevs", purpose: "Codex и инструменты разработчика" },
  { handle: "claudeai", purpose: "Claude и Claude Code" },
  { handle: "AnthropicAI", purpose: "Исследования и релизы Anthropic" },
  { handle: "huggingface", purpose: "Открытые модели и инструменты" },
  { handle: "ollama", purpose: "Локальный запуск моделей" },
  { handle: "MistralAI", purpose: "Открытые модели и API Mistral" },
  { handle: "GoogleDeepMind", purpose: "Исследования и модели Google" },
  { handle: "simonw", purpose: "Инженерная практика LLM и независимые проверки" },
  { handle: "vllm_project", purpose: "Инфраструктура инференса" },
  { handle: "cursor_ai", purpose: "Программирование с ИИ" },
  { handle: "cline", purpose: "Открытые агенты для разработки" },
  { handle: "Alibaba_Qwen", purpose: "Открытые модели Qwen" },
];

export const DEFAULT_TRIAL_SOURCES: TrialSource[] = [
  ...REDDIT_TRIAL_COMMUNITIES.map(({ handle, purpose }) => ({
    id: `reddit/${handle}`,
    kind: TrialSourceKind.Reddit,
    handle,
    purpose,
    url: `https://www.reddit.com/r/${handle}/.rss`,
  })),
  ...X_TRIAL_ACCOUNTS.map(({ handle, purpose }) => ({
    id: `x/${handle}`,
    kind: TrialSourceKind.X,
    handle,
    purpose,
    url: `https://x.com/${handle}`,
  })),
  {
    id: "xda",
    kind: TrialSourceKind.Xda,
    url: "https://www.xda-developers.com/feed/",
    purpose: "Практическое применение ИИ и локальные инструменты",
  },
];
