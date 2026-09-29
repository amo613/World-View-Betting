import { describe, expect, it } from "vitest";
import { toFeedCandidates } from "./db";
import { canPostMessage, containsDeniedWord } from "./guard";
import {
  DEFAULT_RANK_LIMITS,
  FEED_WEIGHTS_V1,
  rankForYou,
  scoreCandidate,
  type FeedCandidate,
} from "./ranking";
import { redactMessage, TOMBSTONE_BODY } from "./tombstone";
import type { ChatMessageView } from "./types";
import { displayName, isOwnMessage, shortenWallet } from "./types";

describe("send-time guard (AC-9)", () => {
  it("rejects a banned user before anything else", () => {
    const result = canPostMessage({
      isBanned: true,
      body: "hi",
    });
    expect(result).toEqual({ ok: false, reason: "banned" });
  });

  it("rejects an empty message", () => {
    const result = canPostMessage({
      isBanned: false,
      body: "   ",
    });
    expect(result).toEqual({ ok: false, reason: "empty" });
  });

  it("rejects a deny-listed phrase, case-insensitively", () => {
    expect(containsDeniedWord("Guaranteed-Profit-DM-Me now")).toBe(true);
    expect(containsDeniedWord("just talking about markets")).toBe(false);
    const result = canPostMessage({
      isBanned: false,
      body: "go click-here-to-claim your prize",
    });
    expect(result).toEqual({ ok: false, reason: "denylist" });
  });

  it("allows a clean message", () => {
    const result = canPostMessage({
      isBanned: false,
      body: "hello there",
    });
    expect(result).toEqual({ ok: true });
  });
});

describe("tombstone rendering (AC-11)", () => {
  const base: ChatMessageView = {
    id: "1",
    roomId: "global",
    author: { userId: "u1", displayName: "abc" },
    body: "hello",
    createdAt: new Date().toISOString(),
    isDeleted: false,
  };

  it("redacts a hidden message to the tombstone body, keeping the author", () => {
    const hidden = redactMessage({ ...base, isDeleted: true, body: "the original text" });
    expect(hidden.body).toBe(TOMBSTONE_BODY);
    expect(hidden.author.userId).toBe("u1");
  });

  it("leaves a visible message untouched", () => {
    expect(redactMessage(base).body).toBe("hello");
  });
});

describe("identity display (AC-6)", () => {
  it("shortens a long wallet address", () => {
    expect(shortenWallet("7xKXtg2CW3xkHqQpz9v3aWk9rHTBEfHf5eZbxQpz9vBk")).toBe("7xKX…9vBk");
  });

  it("prefers the handle when set", () => {
    expect(
      displayName({
        walletPubkey: "7xKXtg2CW3xkHqQpz9v3aWk9rHTBEfHf5eZbxQpz9vBk",
        handle: "orbit",
      }),
    ).toBe("orbit");
    expect(
      displayName({ walletPubkey: "7xKXtg2CW3xkHqQpz9v3aWk9rHTBEfHf5eZbxQpz9vBk", handle: null }),
    ).toBe("7xKX…9vBk");
  });
});

describe("for-you ranker (AC-8)", () => {
  const cand = (over: Partial<FeedCandidate> & Pick<FeedCandidate, "id">): FeedCandidate => ({
    marketId: over.id,
    source: "trending",
    category: "conflict",
    createdAt: 1_000_000,
    affinity: 0,
    impact: 0,
    velocity: 0,
    ...over,
  });

  it("scores a fresh, high-impact candidate above an old, quiet one", () => {
    const now = 1_000_000;
    const old = cand({ id: "old", createdAt: now - 10 * 3_600, impact: 10, velocity: 1 });
    const fresh = cand({ id: "fresh", createdAt: now - 60, impact: 5_000, velocity: 500 });
    expect(scoreCandidate(fresh, FEED_WEIGHTS_V1, now)).toBeGreaterThan(
      scoreCandidate(old, FEED_WEIGHTS_V1, now),
    );

    const ranked = rankForYou([old, fresh], FEED_WEIGHTS_V1, now, DEFAULT_RANK_LIMITS);
    expect(ranked[0]).toBe("fresh");
  });

  it("caps at most maxPerSource from one source", () => {
    const now = 1_000_000;
    const candidates = [
      cand({ id: "a", source: "trending", category: "quakes", createdAt: now - 60 }),
      cand({ id: "b", source: "trending", category: "fires", createdAt: now - 61 }),
      cand({ id: "c", source: "held", category: "conflict", createdAt: now - 62 }),
    ];
    const ranked = rankForYou(candidates, FEED_WEIGHTS_V1, now, {
      ...DEFAULT_RANK_LIMITS,
      maxPerSource: 1,
    });
    expect(ranked).toHaveLength(2);
    expect(ranked).toContain("c"); // the only non-"trending" source is never crowded out
  });

  it("caps at most maxPerCategory from one category", () => {
    const now = 1_000_000;
    const candidates = [
      cand({ id: "a", source: "trending", category: "quakes", createdAt: now - 60 }),
      cand({ id: "b", source: "held", category: "quakes", createdAt: now - 61 }),
      cand({ id: "c", source: "traded", category: "fires", createdAt: now - 62 }),
    ];
    const ranked = rankForYou(candidates, FEED_WEIGHTS_V1, now, {
      ...DEFAULT_RANK_LIMITS,
      maxPerCategory: 1,
    });
    expect(ranked).toHaveLength(2);
    expect(ranked).toContain("c");
  });

  it("drops excluded (hidden or banned-author) candidates", () => {
    const now = 1_000_000;
    const candidates = [cand({ id: "a", excluded: true }), cand({ id: "b" })];
    expect(rankForYou(candidates, FEED_WEIGHTS_V1, now, DEFAULT_RANK_LIMITS)).toEqual(["b"]);
  });

  it("dedupes by id and caps at maxItems", () => {
    const now = 1_000_000;
    const candidates = [cand({ id: "a" }), cand({ id: "a" }), cand({ id: "b" }), cand({ id: "c" })];
    const ranked = rankForYou(candidates, FEED_WEIGHTS_V1, now, {
      ...DEFAULT_RANK_LIMITS,
      maxItems: 2,
    });
    expect(ranked).toHaveLength(2);
    expect(new Set(ranked).size).toBe(2);
  });

  it("cold starts a user with no history on trending/global candidates only", () => {
    const now = 1_000_000;
    const coldStart = [
      cand({ id: "trend1", source: "trending", affinity: 0 }),
      cand({ id: "global1", source: "global", affinity: 0 }),
    ];
    const ranked = rankForYou(coldStart, FEED_WEIGHTS_V1, now, DEFAULT_RANK_LIMITS);
    expect(ranked.length).toBeGreaterThan(0);
  });
});

describe("for-you candidates from rows (AC-8)", () => {
  const row = (id: bigint, chainId: string | null, question: string | null = "Q?") => ({
    id,
    chainId,
    question,
    category: "quakes",
    createdAt: new Date("2026-09-29T10:00:00Z"),
    volume: "1500",
  });

  it("links every item by the on chain id the UI opens, not the mirror row id", () => {
    const [c] = toFeedCandidates([row(12n, "4503599627370508")], new Set());
    expect(c).toMatchObject({
      id: "market:4503599627370508",
      marketId: "4503599627370508",
      source: "trending",
      affinity: 0,
      impact: 1500,
      createdAt: 1_790_676_000,
    });
  });

  it("marks held or traded markets by their row id and names untitled ones by chain id", () => {
    const out = toFeedCandidates(
      [row(12n, "4503599627370508"), row(13n, "4503599627370509", null)],
      new Set(["13"]),
    );
    expect(out.map((c) => [c.marketId, c.source, c.affinity])).toEqual([
      ["4503599627370508", "trending", 0],
      ["4503599627370509", "held", 1],
    ]);
    expect(out[1]?.title).toBe("Market #4503599627370509");
  });

  it("leaves out a market not opened on chain yet", () => {
    expect(toFeedCandidates([row(14n, null)], new Set(["14"]))).toEqual([]);
  });
});

describe("own messages (AC-11)", () => {
  const msg = (userId: string): ChatMessageView => ({
    id: "1",
    roomId: "1",
    author: { userId, displayName: "x" },
    body: "hi",
    createdAt: "2026-09-29T10:00:00Z",
    isDeleted: false,
  });

  it("matches the signed in viewer's Privy id and nothing else", () => {
    expect(isOwnMessage(msg("did:privy:me"), "did:privy:me")).toBe(true);
    expect(isOwnMessage(msg("did:privy:other"), "did:privy:me")).toBe(false);
    // Signed out: nobody's message is "mine" (the old literal "me" matched nobody either).
    expect(isOwnMessage(msg("did:privy:me"), null)).toBe(false);
  });
});
