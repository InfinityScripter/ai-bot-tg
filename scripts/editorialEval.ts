import { readFile, writeFile } from "node:fs/promises";

import { blind, score } from "../evals/editorial/blind.js";
import { compareRanking } from "../evals/editorial/ranking.js";
import { trialSources } from "../evals/editorial/trialSources.js";

async function read(path: string): Promise<unknown> {
  return JSON.parse(await readFile(path, "utf8"));
}

const [mode, first, second] = process.argv.slice(2);
if (mode === "blind" && first && second) {
  const { sheets, key } = blind(await read(first));
  await writeFile(second, JSON.stringify(key, null, 2), { flag: "wx", mode: 0o600 });
  console.log(JSON.stringify(sheets, null, 2));
} else if (mode === "score" && first && second) {
  console.log(JSON.stringify(score(await read(first), await read(second)), null, 2));
} else if (mode === "rank") {
  console.log(JSON.stringify(compareRanking(), null, 2));
} else if (mode === "sources") {
  console.log(JSON.stringify(trialSources, null, 2));
} else {
  throw new Error("rank | sources | blind pairs.json new-key.json | score key.json votes.json");
}
