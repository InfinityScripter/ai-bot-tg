import { z } from "zod";

import type { DigestSources } from "./digestPostPrompt.js";

// Keep exact slices. The model picks a passage, never retypes a URL or quotation.
function passages(text: string): string[] {
  const result = [];
  let rest = text.trim();
  while (rest.length > 240) {
    const prefix = rest.slice(0, 240);
    const sentence = prefix.lastIndexOf(". ");
    const cut = sentence >= 80 ? sentence + 1 : Math.max(prefix.lastIndexOf(" "), 80);
    result.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trimStart();
  }
  if (rest) result.push(rest);
  return result;
}

export function editorialSources(items: DigestSources) {
  return items.map(({ sourceName, title, snippet, relatedSources }, index) => ({
    sourceId: index + 1,
    sourceName,
    quotes: [...passages(title), ...passages(snippet)].map((text, i) => ({ quoteId: i + 1, text })),
    relatedSources,
  }));
}

const reference = z
  .object({
    sourceId: z.number().int().positive(),
    evidence: z.object({ quoteId: z.number().int().positive() }).passthrough(),
  })
  .passthrough();

/** Resolve identifiers only within this request and this source, then run the ordinary schema. */
export function bindReferences(raw: string, items: DigestSources): unknown {
  const sources = editorialSources(items);
  const draft = z
    .object({ sections: z.record(z.array(reference)) })
    .passthrough()
    .parse(JSON.parse(raw));
  const sections = Object.fromEntries(
    Object.entries(draft.sections).map(([name, entries]) => [
      name,
      entries.map((entry) => {
        const index = entry.sourceId - 1;
        const quote = sources[index]?.quotes[entry.evidence.quoteId - 1]?.text;
        if (!quote) throw new Error("Missing source or excerpt");
        const { conditions = "", limitation = "", ...evidence } = entry.evidence;
        return {
          ...entry,
          url: items[index]!.url,
          evidence: { ...evidence, quote, conditions, limitation },
        };
      }),
    ]),
  );
  return { ...draft, sections };
}
