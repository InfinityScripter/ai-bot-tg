import { it, vi, expect, describe, afterEach, beforeEach } from "vitest";

vi.stubEnv("TELEGRAM_CHANNEL_ID", "@ai_first_news");
const { publishIssue } = await import("../src/channelDigest/publishIssue.js");
const { CandidateStore } = await import("../src/store/index.js");
const { visibleText } = await import("../src/feeds/telegramHtml.js");
const { buildArticle } = await import("../src/channelDigest/buildArticle.js");
const { buildFallbackText } = await import("../src/channelDigest/fallbackText.js");
import { CandidateKind, ChannelRubric, CandidateState } from "../src/enums.js";

import type { AssembledIssue } from "../src/channelDigest/types.js";

const SLOT = { key: "2026-10-01/morning", title: "AI за утро · 1 октября" };

let store: InstanceType<typeof CandidateStore>;
let notes: string[];
const notify = async (text: string) => {
  notes.push(text);
};

beforeEach(() => {
  store = new CandidateStore(":memory:");
  notes = [];
});

afterEach(() => {
  store.close();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function queued(n: number): number {
  return store.channelQueue.add(
    {
      dedupKey: `tg:a/${n}`,
      url: `https://t.me/a/${n}`,
      title: "t",
      snippet: "s",
      html: "s",
      feedTitle: "@a",
      imageUrl: null,
      imageUrls: [],
      publishedAt: Date.now(),
      kind: CandidateKind.Channel,
    },
    1,
  )!;
}

function issue(ids: number[]): AssembledIssue {
  const items = ids.map((candidateId) => ({
    candidateId,
    channel: "@a",
    emoji: "🔥",
    rubric: ChannelRubric.Model,
    title: `Новость ${candidateId}`,
    html: "Текст.",
    photos: [],
    linkKeys: [`link:https://ex.com/${candidateId}`],
  }));
  return {
    slot: SLOT,
    article: { html: "<h3>AI за утро · 1 октября</h3>", photos: [], items },
    fallbackText: "<b>AI за утро · 1 октября</b>",
    fallbackItems: items,
  };
}

function tg(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), { status });
}
const ok = (id: number) => tg(200, { ok: true, result: { message_id: id } });

function stub(...replies: (Response | Error)[]) {
  const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => {
    const next = replies.shift();
    if (!next) throw new Error("unexpected call");
    if (next instanceof Error) throw next;
    return next;
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const linkSeen = (id: number) => store.isSeenSince(`link:https://ex.com/${id}`, 3);

describe("publishIssue", () => {
  const modelKey = "tg-launch:google|gemini helium";
  function withLaunch(n: number) {
    const draft = issue([queued(n), queued(n + 1), queued(n + 2)]);
    draft.slot = { ...SLOT, key: SLOT.key + n };
    draft.article.items[0]!.linkKeys.push(modelKey);
    return draft;
  }

  it("rejects a stale preview after the release announcement was delivered", async () => {
    const draft = withLaunch(1);
    const send = stub(ok(501));
    store.markSeenKeys([modelKey]);
    expect((await publishIssue(store, draft, notify)).ok).toBe(false);
    expect(send).not.toHaveBeenCalled();
    expect(store.channelQueue.list()).toHaveLength(3);
    expect(notes.join(" ")).toContain("релиз");
  });

  it("blocks an unresolved delivery and only unlocks it after a confirmed rejection", async () => {
    const previous = withLaunch(1);
    const next = withLaunch(4);
    const send = stub(ok(502));
    expect(
      store.channelQueue.reserve(
        previous.slot.key,
        previous.article.items.map((i) => i.candidateId),
        [],
        previous.article.items.map((i) => i.linkKeys),
      ),
    ).toBe(true);
    expect((await publishIssue(store, next, notify)).ok).toBe(false);
    expect(send).not.toHaveBeenCalled();
    expect(store.isSeenSince(modelKey, 3)).toBe(false);
    store.channelQueue.reject(
      previous.slot.key,
      previous.article.items.map((i) => i.candidateId),
    );
    expect((await publishIssue(store, next, notify)).ok).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
    expect(store.isSeenSince(modelKey, 3)).toBe(true);
  });

  it("serializes two overlapping sends with the same model", async () => {
    const first = withLaunch(1);
    const next = withLaunch(4);
    const send = stub(ok(503), ok(504));
    const results = await Promise.all([
      publishIssue(store, first, notify),
      publishIssue(store, next, notify),
    ]);
    expect(results.map((r) => r.ok)).toEqual([true, false]);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("does not remember an announcement missing from the text fallback", async () => {
    const draft = withLaunch(1);
    draft.fallbackItems = draft.article.items.slice(1);
    const send = stub(
      tg(400, { ok: false, error_code: 400, description: "invalid rich message" }),
      ok(505),
      ok(506),
    );
    expect((await publishIssue(store, draft, notify)).ok).toBe(true);
    expect(store.isSeenSince(modelKey, 3)).toBe(false);
    expect((await publishIssue(store, withLaunch(4), notify)).ok).toBe(true);
    expect(send).toHaveBeenCalledTimes(3);
  });

  it("sends the article to the channel, marks the posts published and records the slot", async () => {
    const ids = [queued(1), queued(2), queued(3)];
    const fetchMock = stub(ok(700));

    await expect(publishIssue(store, issue(ids), notify)).resolves.toEqual({
      ok: true,
      outcome: "опубликован (3 новости)",
    });

    expect((fetchMock.mock.calls[0]![1]!.body as FormData).get("chat_id")).toBe("@ai_first_news");
    for (const id of ids) {
      expect(store.get(id)).toMatchObject({
        state: CandidateState.Published,
        blogPostId: "tg:700",
      });
      expect(linkSeen(id)).toBe(true);
    }
    expect(store.channelQueue.lastSlot()).toBe(SLOT.key);
    expect(notes).toEqual([]);
  });

  it("never sends the same slot twice", async () => {
    store.channelQueue.setLastSlot(SLOT.key);
    const ids = [queued(1), queued(2), queued(3)];
    const fetchMock = stub();

    await expect(publishIssue(store, issue(ids), notify)).resolves.toMatchObject({
      outcome: "уже выходил",
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(store.get(ids[0]!)!.state).toBe(CandidateState.DigestQueued);
  });

  it("goes out as text when Telegram rejects the article, and tells the owner", async () => {
    const ids = [queued(1), queued(2), queued(3)];
    stub(tg(400, { ok: false, description: "Bad Request: RICH_MESSAGE_INVALID" }), ok(701));

    const result = await publishIssue(store, issue(ids), notify);

    expect(result.ok).toBe(true);
    expect(store.get(ids[0]!)!.blogPostId).toBe("tg:701");
    expect(linkSeen(ids[0]!)).toBe(true);
    expect(notes[0]).toContain("RICH_MESSAGE_INVALID");
  });

  it("publishes and remembers only the six cards delivered by the real fallback", async () => {
    const ids = Array.from({ length: 7 }, (_, i) => queued(i + 1));
    const items = issue(ids).article.items.map((item) => ({
      ...item,
      html: "д".repeat(450),
      sourceLinks: ["a", "b", "c"].map((host) => ({
        url: `https://${host}.co`,
        label: `Статья ${"а".repeat(24)}`,
      })),
    }));
    const article = buildArticle({ title: SLOT.title, items, cover: () => null });
    const fallback = buildFallbackText(SLOT.title, article.items);
    const fallbackText = fallback!.text;
    const fetchMock = stub(tg(400, { ok: false, description: "RICH_MESSAGE_INVALID" }), ok(705));

    expect(article.items).toHaveLength(7);
    expect(visibleText(fallbackText).length).toBeLessThanOrEqual(4096);
    expect(fallbackText).toContain("Новость 6");
    expect(fallbackText).not.toContain("Новость 7");
    const result = await publishIssue(
      store,
      { slot: SLOT, article, fallbackText, fallbackItems: fallback!.items },
      notify,
    );

    expect(result.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(fetchMock.mock.calls[1]![1]!.body)).text).toBe(fallbackText);
    for (const id of ids.slice(0, 6)) {
      expect(store.get(id)).toMatchObject({
        state: CandidateState.Published,
        blogPostId: "tg:705",
      });
      expect(linkSeen(id)).toBe(true);
    }
    expect(store.get(ids[6]!)).toMatchObject({
      state: CandidateState.DigestQueued,
      blogPostId: null,
    });
    expect(linkSeen(ids[6]!)).toBe(false);
    expect(store.channelQueue.list().map(({ candidate }) => candidate.id)).toEqual([ids[6]]);
    expect(store.channelQueue.delivered(SLOT.key)).toEqual(ids.slice(0, 6));
    expect(store.channelQueue.lastSlot()).toBe(SLOT.key);
  });

  it("publishes a fitting rich article even when no whole card fits the fallback", async () => {
    const ids = [queued(1), queued(2), queued(3)];
    const items = issue(ids).article.items.map((item, i) => ({
      ...item,
      html: "д".repeat(450),
      sourceLinks:
        i === 0
          ? Array.from({ length: 50 }, (_, n) => ({
              url: `https://lab.example/${n}`,
              label: "a".repeat(80),
            }))
          : [],
    }));
    const article = buildArticle({ title: SLOT.title, items, cover: () => null });
    const fallback = buildFallbackText(SLOT.title, article.items);
    const fetchMock = stub(ok(706));

    expect(fallback).toBeNull();
    const result = await publishIssue(
      store,
      { slot: SLOT, article, fallbackText: null, fallbackItems: [] },
      notify,
    );

    expect(result).toEqual({ ok: true, outcome: "опубликован (3 новости)" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    for (const id of ids) {
      expect(store.get(id)).toMatchObject({
        state: CandidateState.Published,
        blogPostId: "tg:706",
      });
      expect(linkSeen(id)).toBe(true);
    }
    expect(store.channelQueue.lastSlot()).toBe(SLOT.key);
    expect(notes).toEqual([]);
  });

  it("requeues a clearly rejected rich article without sending a missing fallback", async () => {
    const ids = [queued(1), queued(2), queued(3)];
    const items = issue(ids).article.items.map((item, i) => ({
      ...item,
      html: "д".repeat(450),
      sourceLinks:
        i === 0
          ? Array.from({ length: 50 }, (_, n) => ({
              url: `https://lab.example/${n}`,
              label: "a".repeat(80),
            }))
          : [],
    }));
    const article = buildArticle({ title: SLOT.title, items, cover: () => null });
    const fallback = buildFallbackText(SLOT.title, article.items);
    const fetchMock = stub(tg(400, { ok: false, description: "RICH_MESSAGE_INVALID" }), ok(707));

    expect(fallback).toBeNull();
    const result = await publishIssue(
      store,
      { slot: SLOT, article, fallbackText: null, fallbackItems: [] },
      notify,
    );

    expect(result.ok).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    for (const id of ids) {
      expect(store.get(id)).toMatchObject({ state: CandidateState.DigestQueued, blogPostId: null });
      expect(linkSeen(id)).toBe(false);
    }
    expect(store.channelQueue.lastSlot()).toBeNull();
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain("RICH_MESSAGE_INVALID");
    expect(notes[0]).toContain("остались в очереди");
  });

  it("parks the posts in needs_verification and never resends when the outcome is unknown", async () => {
    const ids = [queued(1), queued(2), queued(3)];
    const fetchMock = stub(tg(502, { ok: false, description: "Bad Gateway" }));

    const result = await publishIssue(store, issue(ids), notify);

    expect(result.ok).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    for (const id of ids) {
      expect(store.get(id)!.state).toBe(CandidateState.NeedsVerification);
      expect(linkSeen(id)).toBe(false);
    }
    expect(store.channelQueue.lastSlot()).toBe(SLOT.key);
    expect(notes[0]).toContain("МОГ");
  });

  it("treats a network error like a 5xx: maybe posted, no resend", async () => {
    const ids = [queued(1), queued(2), queued(3)];
    const fetchMock = stub(new TypeError("fetch failed"));

    const result = await publishIssue(store, issue(ids), notify);

    expect(result.ok).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    for (const id of ids) {
      expect(store.get(id)!.state).toBe(CandidateState.NeedsVerification);
      expect(linkSeen(id)).toBe(false);
    }
    expect(store.channelQueue.lastSlot()).toBe(SLOT.key);
    expect(notes[0]).toContain("МОГ");
  });

  it("parks the posts when the text fallback itself ends in an unknown outcome", async () => {
    const ids = [queued(1), queued(2), queued(3)];
    stub(tg(400, { ok: false, description: "RICH_MESSAGE_INVALID" }), tg(500, { ok: false }));

    const result = await publishIssue(store, issue(ids), notify);

    expect(result.ok).toBe(false);
    for (const id of ids) expect(store.get(id)!.state).toBe(CandidateState.NeedsVerification);
    expect(store.channelQueue.lastSlot()).toBe(SLOT.key);
  });

  it.each([429, 403])("returns the posts to the queue on %i", async (status) => {
    const ids = [queued(1), queued(2), queued(3)];
    stub(tg(status, { ok: false, description: "nope" }));

    const result = await publishIssue(store, issue(ids), notify);

    expect(result.ok).toBe(false);
    for (const id of ids) {
      expect(store.get(id)!.state).toBe(CandidateState.DigestQueued);
      expect(linkSeen(id)).toBe(false);
    }
    expect(store.channelQueue.lastSlot()).toBeNull();
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain("остались в очереди");
  });

  it("sends nothing when a post left the queue after the issue was built", async () => {
    const ids = [queued(1), queued(2), queued(3)];
    store.setState(ids[2]!, CandidateState.Skipped);
    const fetchMock = stub();

    const result = await publishIssue(store, issue(ids), notify);

    expect(result.ok).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(store.get(ids[0]!)!.state).toBe(CandidateState.DigestQueued);
    expect(store.get(ids[1]!)!.state).toBe(CandidateState.DigestQueued);
    expect(notes).toHaveLength(1);
  });

  it("never puts a sent issue back in the queue when the bookkeeping afterwards fails", async () => {
    const ids = [queued(1), queued(2), queued(3)];
    stub(ok(702));
    vi.spyOn(store, "setPublished").mockImplementation(() => {
      throw new Error("disk I/O error");
    });

    const result = await publishIssue(store, issue(ids), notify);

    expect(result.ok).toBe(false);
    expect(store.channelQueue.lastSlot()).toBeNull();
    expect(store.channelQueue.delivered(SLOT.key)).toEqual([]);
    expect(notes[0]).toContain("702");
    for (const id of ids) expect(store.get(id)!.state).toBe(CandidateState.Publishing);
    const retry = stub();
    await publishIssue(store, issue([queued(4)]), notify);
    expect(retry).not.toHaveBeenCalled();
    const { recovery } = store.channelQueue;
    const attempt = recovery.open()[0]!;
    expect(recovery.resolve(attempt.id, "absent")).toBe(false);
    expect(recovery.resolve(attempt.id, "text", 702)).toBe(false);
    expect(recovery.resolve(attempt.id, "rich", 701)).toBe(false);
    expect(recovery.resolve(attempt.id, "rich", 702)).toBe(true);
    expect(store.channelQueue.delivered(SLOT.key)).toEqual(ids);
  });

  it("rolls back fallback requeue, published states, membership and seen keys on a late failure", async () => {
    const ids = [queued(1), queued(2), queued(3)];
    stub(tg(400, { ok: false }), ok(703));
    const draft = issue(ids);
    draft.fallbackItems = draft.article.items.slice(0, 2);
    const mark = store.markSeenKeys.bind(store);
    vi.spyOn(store, "markSeenKeys").mockImplementation((keys) => {
      mark(keys);
      throw new Error("disk I/O error");
    });
    const result = await publishIssue(store, draft, notify);
    expect(result.ok).toBe(false);
    expect(store.channelQueue.delivered(SLOT.key)).toEqual([]);
    expect(store.channelQueue.lastSlot()).toBeNull();
    for (const id of ids) {
      expect(store.get(id)?.state).toBe(CandidateState.Publishing);
      expect(linkSeen(id)).toBe(false);
    }
  });

  it("keeps the slot reserved even when parking the posts fails", async () => {
    const ids = [queued(1), queued(2), queued(3)];
    const fetchMock = stub(tg(502, { ok: false, description: "Bad Gateway" }));
    vi.spyOn(store, "setState").mockImplementation(() => {
      throw new Error("disk I/O error");
    });
    const result = await publishIssue(store, issue(ids), notify);
    expect(result.ok).toBe(false);
    expect(notes[0]).toContain("МОГ");
    await publishIssue(store, issue([queued(4)]), notify);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("blocks disjoint concurrent batches for a slot and releases it only on clear rejection", async () => {
    const a = issue([queued(1)]);
    const b = issue([queued(2)]);
    const fetchMock = stub(tg(403, { ok: false }), ok(709));
    const first = publishIssue(store, a, notify);
    const second = publishIssue(store, b, notify);
    expect((await second).ok).toBe(false);
    expect((await first).ok).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((await publishIssue(store, b, notify)).ok).toBe(true);
    expect(store.channelQueue.delivered(SLOT.key)).toEqual([2]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("an overlapping call neither requeues nor resends what the first call is sending", async () => {
    const ids = [queued(1), queued(2), queued(3)];
    let release!: (response: Response) => void;
    const fetchMock = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const first = publishIssue(store, issue(ids), notify);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    const second = await publishIssue(store, issue(ids), notify);
    expect(second.ok).toBe(false);
    for (const id of ids) expect(store.get(id)!.state).toBe(CandidateState.Publishing);

    const third = await publishIssue(store, issue(ids), notify);
    expect(third.ok).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    release(ok(704));
    await expect(first).resolves.toMatchObject({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("keeps the outcome when the owner note cannot be delivered", async () => {
    const ids = [queued(1), queued(2), queued(3)];
    stub(tg(502, { ok: false, description: "Bad Gateway" }));

    const result = await publishIssue(store, issue(ids), async () => {
      throw new Error("owner DM failed");
    });

    expect(result.ok).toBe(false);
    for (const id of ids) expect(store.get(id)!.state).toBe(CandidateState.NeedsVerification);
  });
});
