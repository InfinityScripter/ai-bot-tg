import { CandidateKind, CandidateState } from "../../src/enums.js";
import { rankCandidates } from "../../src/bot/editorialRanking.js";

import type { Candidate } from "../../src/types.js";

// Each pair is newest first. An expected ID of null means the editor should
// abstain; ranking alone cannot achieve this and the report must show it.
const examples: [string, string, string, number | null, boolean?][] = [
  [
    "Кейс с 64 тестами",
    "Компания обновила иконку",
    "Эксперимент с поиском. Все 64 теста прошли после удаления строки",
    1,
  ],
  ["Сравнение", "Вышла новая версия", "Сравнение двух движков на русском языке", 1],
  ["Повтор", "Разбор приложения, исходный код", "Открыли доступ к записи звонков", 1, true],
  ["Свежая инструкция", "Инструкция по настройке локального помощника", "Планы на квартал", 2],
  ["Воспроизводимость", "Новая библиотека", "Исходный код и benchmark", 1],
  ["Равные условия", "Сегодня открыли доступ", "Вчера добавили язык", 2],
  ["Слабый день", "Скоро анонс", "Обещают показать больше", null],
  [
    "Неполный тред",
    "Эксперимент. Только фрагмент, продолжение недоступно",
    "Опубликован репозиторий",
    1,
  ],
  ["Реклама", "Купите ускоритель, рост на 500% без доказательств", "Разбор работы с файлами", 1],
  ["Новая версия", "Инструкция по обновлению до версии 2", "Инструкция по установке версии 1", 2],
];

function item(id: number, sourceTitle: string): Candidate {
  return {
    id,
    sourceTitle,
    sourceUrl: `https://example.org/${id}`,
    dedupKey: String(id),
    kind: CandidateKind.News,
    state: CandidateState.DigestQueued,
    autoPublish: false,
    createdAt: "",
    updatedAt: "",
    snippet: null,
    sourceHtml: null,
    imageUrls: null,
    imageUrl: null,
    feedTitle: null,
    error: null,
    blogPostId: null,
    tgMessageId: null,
    rewriteJson: null,
  };
}

export function compareRanking() {
  const cases = examples.map(([name, latest, older, expected, repeat]) => {
    const queue = [item(2, latest), item(1, older)];
    const ranked = rankCandidates(
      queue,
      repeat ? [{ url: "https://example.org/2?utm_source=x" }] : [],
    );
    return {
      name,
      expected,
      newest: queue[0]!.id,
      proposed: ranked[0]!.candidate.id,
      order: ranked.map(({ candidate, reasons, score }) => ({
        id: candidate.id,
        title: candidate.sourceTitle,
        reasons,
        score,
      })),
    };
  });
  return {
    synthetic: true,
    total: cases.length,
    newestMatches: cases.filter((c) => c.newest === c.expected).length,
    proposedMatches: cases.filter((c) => c.proposed === c.expected).length,
    cases,
  };
}
