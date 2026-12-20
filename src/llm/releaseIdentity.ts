import type { ReleaseResult } from "../types.js";

type ReleaseIdentity = Pick<ReleaseResult, "vendor" | "model" | "version">;

// Match a version split across fields (Gemini 4 + 4 Neon) without flattening 1.10 to 11.0.
function tokens(text: string): string[] {
  return text.toLowerCase().match(/\p{L}+|\d+(?:\.\d+)*/gu) ?? [];
}

export function releaseKey(release: ReleaseIdentity): string {
  const name = tokens(release.vendor).join("");
  const vendor = /^(googledeepmind|deepmind|googleai)$/.test(name) ? "google" : name;
  const model = tokens(release.model);
  const version = tokens(release.version);
  let overlap = Math.min(model.length, version.length);
  while (overlap && model.slice(-overlap).join(" ") !== version.slice(0, overlap).join(" "))
    overlap -= 1;
  const combined = [...model, ...version.slice(overlap)].join(" ");
  const canonical = combined
    .replace(/^claude ([\d.]+) (opus|sonnet|haiku|fable|mythos)\b/, "claude $2 $1")
    .replace(/^nano banana /, "nanobanana ");
  return `${vendor}|${canonical}`;
}

// The original URL and headline survive when card extraction fails. Only infer
// tightly delimited model names; never equate a vendor or an unversioned family.
const TITLES: [string, RegExp][] = [
  [
    "Google",
    /\b(?:nano\s*banana\s*\d+(?:\.\d+)*(?:\s+pro)?|gemini\s+(?:\d+(?:\.\d+)*\s+)?(?:helium|hydrogen|neon|argon|titanium|carbon|flash(?:[ -]lite)?|pro))\b/i,
  ],
  [
    "Google",
    /\b(?:genie|lyria|gemini[ -](?:live(?:[ -](?:translate|duplex))?|transcribe|omni))[ -]\d+(?:\.\d+)*(?:[ -]flash(?:[ -]lite)?)?\b/i,
  ],
  [
    "Google",
    /\bgemini[ -]\d+(?:\.\d+)*[ -](?:live(?:[ -](?:translate|duplex))?|transcribe|omni)(?:[ -]flash(?:[ -]lite)?)?\b/i,
  ],
  ["OpenAI", /\bgpt[ -]?\d+(?:\.\d+)*(?:[ -](?:sol|astra|terra|mini|nano|pro|codex|luna))?\b/i],
  [
    "Anthropic",
    /\bclaude[ -](?:(?:haiku|sonnet|opus|fable|mythos)[ -]\d+(?:\.\d+)*|\d+(?:\.\d+)*[ -](?:haiku|sonnet|opus|fable|mythos))\b/i,
  ],
  ["Alibaba", /\bqwen[ -]?\d+(?:\.\d+)*(?:[ -](?:max|plus|flash|coder|\d+b(?:-a\d+b)?))+\b/i],
  ["DeepSeek", /\bdeepseek[ -][vr]\d+(?:\.\d+)*(?:[ -](?:flash|pro|lite|\d{4}))*/i],
];

export function headlineReleaseKey(title: string, announcementOnly = false): string | null {
  const text = title.replace(/[‑–—]/g, "-").replace(/\s+/g, " ");
  const matches = TITLES.flatMap(([vendor, pattern]) => {
    const m = pattern.exec(text);
    if (!m) return [];
    const rest = text.slice(m.index + m[0].length);
    if (announcementOnly) {
      const prefix = text.slice(0, m.index).trimEnd();
      if (
        !/(?:^|\s)(?:выпустил[аи]?|представил[аи]?|представляет|анонсировал[аи]?|вышл[аи]?|вышел|релиз|introducing|introduces|announces?|released?|releases|launches|unveils|unveiled)\s*(?:модель|model)?$/iu.test(
          prefix,
        ) &&
        !/^\s+(?:is (?:now )?available|now available|вышл[аи]?|вышел|теперь доступ[еан]+)/iu.test(
          rest,
        )
      )
        return [];
    }
    const edition =
      /^[ -](?:preview|beta|alpha|exp|rc\d*|turbo|ultra|mini|nano|pro|lite|\d{4}[-\d]*)\b/i.exec(
        rest,
      )?.[0] ?? "";
    if (/^[-.][a-z0-9]/i.test(rest.slice(edition.length))) return [];
    return [{ index: m.index, key: releaseKey({ vendor, model: m[0] + edition, version: "" }) }];
  });
  return matches.sort((a, b) => a.index - b.index)[0]?.key ?? null;
}

/** A body can repeat vendor benchmark claims without being an independent comparison. */
export function isIndependentUpdate(text: string): boolean {
  return /(?:как (?:я|мы) |проверил[аи]? |в моём тесте|свой тест|на сво[её]м|независим[а-я]+ тест|снизил[аи]? цен|исправил[аи]? ошибк|отозвал[аи]? |запустил[аи]? на |we tested|hands[- ]on|my test|price cut|bug fix|withdrawn|rollback|reproducing|проверяем|мой опыт|сравнили |сравниваем )/iu.test(
    text,
  );
}

export function isFollowUp(title: string): boolean {
  return (
    isIndependentUpdate(title) ||
    /(?:обошл[аи] |обош[её]л |догнал[аи]? |обогнал[аи]? |\bvs\.?\s|\b(?:beats|outperforms)\s)/iu.test(
      title,
    )
  );
}
