import { TrialSourceKind } from "../../src/socialSources/types.js";

import type { TrialSource } from "../../src/socialSources/types.js";

export const trialSources: TrialSource[] = [
  ["github", "https://github.com/ggml-org/llama.cpp/releases.atom", "Релизы локального инференса"],
  ["show-hn", "https://hnrss.org/show", "Демонстрации разработчиков"],
  ["engineering", "https://github.blog/engineering/feed/", "Инженерный опыт"],
  ["research", "https://rss.arxiv.org/rss/cs.SE", "Исследования разработки ПО"],
].map(([id, url, purpose]) => ({
  id: id!,
  url: url!,
  purpose: purpose!,
  kind: TrialSourceKind.Rss,
}));
