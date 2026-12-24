import { readFileSync } from "node:fs";
import { Resvg } from "@resvg/resvg-js";
import { it, vi, expect, describe, afterEach } from "vitest";

import { issueSlot } from "../src/channelDigest/issueSlot.js";
import {
  pickDigestCover,
  digestCoverLine,
  renderDigestCover,
  tryRenderDigestCover,
} from "../src/channelDigest/digestCover.js";

import type { DigestCovers } from "../src/channelDigest/digestCover.js";

const COVERS = JSON.parse(
  readFileSync(new URL("../assets/brand/digest/covers.json", import.meta.url), "utf8"),
) as DigestCovers;

const DAY_MS = 86_400_000;
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const sticker = (key: string) => pickDigestCover(key, COVERS).sticker;

describe("pickDigestCover", () => {
  it("takes the day number since 1970-01-01 modulo 7 into the slot's list", () => {
    // 2026-10-13 is day 20739, 20739 % 7 = 5; 2026-09-30 is day 20726, % 7 = 6.
    expect(pickDigestCover("2026-10-13/morning", COVERS)).toEqual({
      file: "morning-coffee.jpg",
      sticker: "coffee",
    });
    expect(pickDigestCover("2026-10-13/evening", COVERS)).toEqual({
      file: "evening-curious.jpg",
      sticker: "curious",
    });
    expect(sticker("2026-09-30/evening")).toBe("wow");
  });

  it("never gives two neighbouring issues one sticker, over 60 days in a row", () => {
    const start = Date.UTC(2026, 8, 1);
    for (let i = 0; i < 60; i += 1) {
      const today = isoDay(start + i * DAY_MS);
      const tomorrow = isoDay(start + (i + 1) * DAY_MS);
      const pairs = [
        [`${today}/morning`, `${today}/evening`],
        [`${today}/evening`, `${tomorrow}/morning`],
        [`${today}/morning`, `${tomorrow}/morning`],
        [`${today}/evening`, `${tomorrow}/evening`],
      ];
      for (const [a, b] of pairs) expect(sticker(a!), `${a} vs ${b}`).not.toBe(sticker(b!));
    }
  });

  it("throws on a slot that is neither morning nor evening", () => {
    expect(() => pickDigestCover("2026-10-13/noon", COVERS)).toThrow(/2026-10-13\/noon/);
  });
});

describe("digestCoverLine", () => {
  it("writes the slot key's day and month in words and the news count", () => {
    expect(digestCoverLine("2026-10-13/morning", 6)).toBe("13 октября · 6 новостей");
    expect(digestCoverLine("2026-09-30/evening", 7)).toBe("30 сентября · 7 новостей");
    expect(digestCoverLine("2026-10-01/morning", 3)).toBe("1 октября · 3 новости");
  });
});

describe("covers.json and issueSlot()", () => {
  it("carry the same issue titles, so a renamed issue fails here until the covers are redrawn", () => {
    const moments = { morning: "2026-10-13T08:00:00Z", evening: "2026-10-13T16:00:00Z" };
    for (const [kind, at] of Object.entries(moments)) {
      const issueTitle = issueSlot(Date.parse(at)).title.replace(/ · [^·]+$/, "");
      const coverTitle = COVERS.slots[kind]?.title;
      expect(
        coverTitle,
        `${kind}: cover title "${coverTitle}" differs from issue title "${issueTitle}", redraw the covers`,
      ).toBe(issueTitle);
    }
  });
});

describe("renderDigestCover", () => {
  const imagePixels = (mime: string, bytes: Uint8Array) =>
    new Resvg(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${COVERS.width}" height="${COVERS.height}">` +
        `<image width="${COVERS.width}" height="${COVERS.height}" ` +
        `href="data:${mime};base64,${Buffer.from(bytes).toString("base64")}"/></svg>`,
    ).render().pixels;

  it("draws the longest line onto the slot's JPEG, inside line.maxWidth and at line.y", () => {
    // 2026-09-30/evening picks evening-wow.jpg (day 20726 % 7 = 6); "30 сентября · 7 новостей" is the longest line.
    const slot = { key: "2026-09-30/evening", title: "AI за вечер · 30 сентября" };
    const png = renderDigestCover(slot, 7);

    expect([...png.subarray(1, 4)]).toEqual([0x50, 0x4e, 0x47]);
    const view = Buffer.from(png);
    expect([view.readUInt32BE(16), view.readUInt32BE(20)]).toEqual([1280, 720]);

    const base = imagePixels(
      "image/jpeg",
      readFileSync(new URL("../assets/brand/digest/evening-wow.jpg", import.meta.url)),
    );
    const drawn = imagePixels("image/png", png);
    const box = { left: Infinity, right: -1, top: Infinity, bottom: -1 };
    for (let i = 0; i < drawn.length; i += 4) {
      const diff = [0, 1, 2].reduce((sum, c) => sum + Math.abs(drawn[i + c]! - base[i + c]!), 0);
      if (diff <= 24) continue;
      const x = (i / 4) % COVERS.width;
      const y = Math.floor(i / 4 / COVERS.width);
      Object.assign(box, {
        left: Math.min(box.left, x),
        right: Math.max(box.right, x),
        top: Math.min(box.top, y),
        bottom: Math.max(box.bottom, y),
      });
    }
    const { line } = COVERS;
    expect(box.right, "the line is drawn at all").toBeGreaterThan(line.x);
    expect(box.left).toBeGreaterThanOrEqual(line.x - 4);
    expect(box.right - line.x + 1).toBeLessThanOrEqual(line.maxWidth);
    expect(box.top).toBeGreaterThanOrEqual(line.y - line.fontSize);
    expect(box.bottom).toBeLessThanOrEqual(line.y + line.fontSize / 2);
  });
});

describe("tryRenderDigestCover", () => {
  const SLOT = { key: "2026-10-13/morning", title: "AI за утро · 13 октября" };
  afterEach(() => {
    vi.doUnmock("node:fs");
    vi.resetModules();
    vi.restoreAllMocks();
  });

  it.each([
    ["covers.json", /covers\.json$/],
    ["the slot's JPEG", /morning-coffee\.jpg$/],
    ["the font", /Manrope-ExtraBold\.ttf$/],
  ])("returns null and logs one [digest-cover] line when %s is missing", async (_, gone) => {
    vi.resetModules();
    vi.doMock("node:fs", async (importOriginal) => {
      const fs = await importOriginal<typeof import("node:fs")>();
      const readGone = (path: string, ...rest: [BufferEncoding?]) => {
        if (gone.test(path)) throw new Error(`ENOENT: no such file or directory, open '${path}'`);
        return fs.readFileSync(path, ...rest);
      };
      const existsSync = (path: string) => !gone.test(path) && fs.existsSync(path);
      return { ...fs, existsSync, readFileSync: readGone };
    });
    const { tryRenderDigestCover: tryRender } = await import("../src/channelDigest/digestCover.js");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    expect(tryRender(SLOT, 6)).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toMatch(/^\[digest-cover\] /);
  });

  it("returns null and logs one [digest-cover] line for a slot that is neither morning nor evening", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    expect(tryRenderDigestCover({ key: "2026-10-13/noon", title: "AI в полдень" }, 6)).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toMatch(
      /^\[digest-cover\] .*no digest cover for slot "2026-10-13\/noon"/,
    );
  });
});
