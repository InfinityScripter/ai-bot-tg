import { it, expect } from "vitest";

import { blind, score } from "../evals/editorial/blind.js";
import { compareRanking } from "../evals/editorial/ranking.js";

const rows = Array.from({ length: 20 }, (_, i) => ({
  id: String(i),
  input: `source ${i}`,
  baseline: `old ${i}`,
  proposed: `new ${i}`,
}));

it("keeps the answer key separate and ties in the denominator", () => {
  const { sheets, key } = blind(rows);
  expect(Object.keys(sheets[0]!)).toEqual(["token", "input", "A", "B", "vote"]);
  const votes = sheets
    .map((sheet, i) => ({
      ...sheet,
      vote: i >= 14 ? "tie" : sheet.A.startsWith("new") ? "A" : "B",
    }))
    .reverse();
  expect(score(key, votes)).toEqual({
    total: 20,
    wins: 14,
    losses: 0,
    ties: 6,
    winRate: 0.7,
    verdict: "target_met",
  });
  expect(
    score(
      key,
      votes.map((v) => ({ ...v, vote: "tie" })),
    ).verdict,
  ).toBe("below_target");
  expect(score(key.slice(1), votes.slice(0, -1)).verdict).toBe("insufficient");
  expect(() => score(key, votes.slice(1))).toThrow();
  expect(() => score(key, [...votes.slice(1), votes[1]])).toThrow();
  expect(() => blind([...rows, { ...rows[0], id: "extra" }])).toThrow();
  expect(() => score(key, sheets)).toThrow();
});

it("reports ranking misses separately from human preferences", () => {
  const result = compareRanking();
  expect(result.synthetic).toBe(true);
  expect(result.total).toBe(10);
  expect(result.cases[0]).toMatchObject({ expected: 1, newest: 2, proposed: 1 });
  expect(result.cases.find((row) => row.expected === null)).toBeDefined();
  expect(result.proposedMatches).toBeGreaterThan(result.newestMatches);
});
