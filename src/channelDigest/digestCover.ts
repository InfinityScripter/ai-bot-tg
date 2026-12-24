import { Resvg } from "@resvg/resvg-js";
import { fileURLToPath } from "node:url";
import { existsSync, readFileSync } from "node:fs";

import { newsCount } from "./issueSlot.js";
import { escapeHtml } from "../feeds/index.js";

import type { IssueSlot } from "./types.js";

/**
 * assets/brand/digest/ is written only by the generator in the content repo
 * (content/telegram/digest-cover) and replaced whole on every run: the JPEGs
 * need macOS system fonts the server lacks, so only the date line is drawn here.
 */

export interface DigestCoverEntry {
  file: string;
  sticker: string;
}

export interface DigestCovers {
  width: number;
  height: number;
  line: { x: number; y: number; fill: string; fontSize: number; maxWidth: number };
  slots: Record<string, { title: string; covers: DigestCoverEntry[] }>;
}

const DIGEST_DIR = new URL("../../assets/brand/digest/", import.meta.url);
const COVERS_JSON = fileURLToPath(new URL("covers.json", DIGEST_DIR));
const FONT = "Manrope";
const FONT_FILE = fileURLToPath(
  new URL("../../assets/fonts/Manrope-ExtraBold.ttf", import.meta.url),
);
const DAY_MS = 86_400_000;
const SLOT_KEY_RE = /^(?<date>\d{4}-\d{2}-\d{2})\/(?<kind>[a-z]+)$/;
const DAY_MONTH = new Intl.DateTimeFormat("ru-RU", {
  day: "numeric",
  month: "long",
  timeZone: "UTC",
});

function parseSlotKey(slotKey: string): { date: Date; kind: string } {
  const groups = SLOT_KEY_RE.exec(slotKey)?.groups;
  const date = new Date(`${groups?.date}T00:00:00Z`);
  if (!groups?.kind || Number.isNaN(date.getTime())) throw new Error(`bad slot key "${slotKey}"`);
  return { date, kind: groups.kind };
}

/**
 * The evening list in covers.json is the morning one shifted by 3, so the same
 * day number never gives neighbouring issues one sticker, even past a skipped one.
 */
export function pickDigestCover(slotKey: string, covers: DigestCovers): DigestCoverEntry {
  const { date, kind } = parseSlotKey(slotKey);
  const list = covers.slots[kind]?.covers ?? [];
  const entry = list[(date.getTime() / DAY_MS) % list.length];
  if (!entry) throw new Error(`no digest cover for slot "${slotKey}"`);
  return entry;
}

export function digestCoverLine(slotKey: string, count: number): string {
  return `${DAY_MONTH.format(parseSlotKey(slotKey).date)} · ${newsCount(count)}`;
}

export function digestCoverSvg(slot: IssueSlot, count: number): string {
  const covers = JSON.parse(readFileSync(COVERS_JSON, "utf8")) as DigestCovers;
  const { file } = pickDigestCover(slot.key, covers);
  const jpeg = readFileSync(fileURLToPath(new URL(file, DIGEST_DIR))).toString("base64");
  const { width, height, line } = covers;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">`,
    `<image width="${width}" height="${height}" href="data:image/jpeg;base64,${jpeg}"/>`,
    `<text x="${line.x}" y="${line.y}" font-family="${FONT}" font-weight="800"`,
    ` font-size="${line.fontSize}" fill="${escapeHtml(line.fill)}">`,
    `${escapeHtml(digestCoverLine(slot.key, count))}</text>`,
    "</svg>",
  ].join("");
}

export function renderDigestCover(slot: IssueSlot, count: number): Uint8Array {
  // resvg draws the cover without its line instead of failing when the font file is gone.
  if (!existsSync(FONT_FILE)) throw new Error(`digest cover font missing: ${FONT_FILE}`);
  const resvg = new Resvg(digestCoverSvg(slot, count), {
    font: { fontFiles: [FONT_FILE], loadSystemFonts: false, defaultFontFamily: FONT },
  });
  return resvg.render().asPng();
}

export function tryRenderDigestCover(slot: IssueSlot, count: number): Uint8Array | null {
  try {
    return renderDigestCover(slot, count);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    console.warn(`[digest-cover] ${slot.key}: posting the issue without its cover: ${reason}`);
    return null;
  }
}
