import { join } from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";

import { issueSlot } from "../src/channelDigest/issueSlot.js";
import { renderDigestCover } from "../src/channelDigest/digestCover.js";

const HOUR_MS = 3_600_000;
/** "29 сентября · 7 новостей", "30 сентября · 7 новостей": the widest lines an issue can get. */
const DAYS = [Date.UTC(2026, 8, 29), Date.UTC(2026, 8, 30)];
const MAX_ITEMS = 7;

function main(): void {
  const dir = process.argv[2];
  if (!dir) {
    console.error("usage: npx tsx scripts/digestCoverPreview.ts <folder>");
    process.exitCode = 1;
    return;
  }
  mkdirSync(dir, { recursive: true });
  for (const day of DAYS) {
    for (const hour of [9, 17]) {
      const slot = issueSlot(day + hour * HOUR_MS, "UTC");
      const file = join(dir, `${slot.key.replace("/", "-")}.png`);
      writeFileSync(file, renderDigestCover(slot, MAX_ITEMS));
      console.log(`[digest-cover-preview] ${slot.key}: ${file}`);
    }
  }
}

main();
