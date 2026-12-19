import { z } from "zod";
import { randomInt, randomUUID } from "node:crypto";

const text = z.string().trim().min(1);
const side = z.enum(["A", "B"]);
const pairs = z.array(z.object({ id: text, input: text, baseline: text, proposed: text })).min(1);
const keys = z.array(z.object({ token: text, id: text, proposed: side })).min(1);
const votes = z.array(z.object({ token: text, vote: z.enum(["A", "B", "tie"]) })).min(1);

function unique(ids: string[]) {
  if (new Set(ids).size !== ids.length) throw new Error("Повтор одного примера или голоса");
}

export function blind(data: unknown) {
  const cases = pairs.parse(data);
  unique(cases.map((row) => row.id));
  unique(cases.map((row) => row.input));
  const key: z.infer<typeof keys> = [];
  const sheets = cases.map(({ id, input, baseline, proposed }) => {
    const token = randomUUID();
    const first = randomInt(2) === 1;
    key.push({ token, id, proposed: first ? "A" : "B" });
    return {
      token,
      input,
      A: first ? proposed : baseline,
      B: first ? baseline : proposed,
      vote: "",
    };
  });
  return { sheets, key };
}

export function score(keyData: unknown, voteData: unknown) {
  const key = keys.parse(keyData);
  const rows = votes.parse(voteData);
  unique(key.map((row) => row.token));
  unique(key.map((row) => row.id));
  unique(rows.map((row) => row.token));
  const answers = new Map(rows.map((row) => [row.token, row.vote]));
  if (key.length !== rows.length || key.some((row) => !answers.has(row.token)))
    throw new Error("Состав оценок отличается от исходной выборки");
  const wins = key.filter((row) => answers.get(row.token) === row.proposed).length;
  const ties = rows.filter((row) => row.vote === "tie").length;
  const total = key.length;
  return {
    total,
    wins,
    ties,
    losses: total - wins - ties,
    winRate: wins / total,
    verdict: total < 20 ? "insufficient" : wins / total >= 0.7 ? "target_met" : "below_target",
  };
}
