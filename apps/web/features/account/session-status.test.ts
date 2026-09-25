import { describe, expect, it } from "vitest";
import { SESSION_LOW_SOL_LAMPORTS, sessionVerdict } from "./session-status";

const KEY = "SessionKey11111111111111111111111111111111";
const now = 1_000_000;

describe("sessionVerdict (the chain is the truth for a trading session)", () => {
  it("is active only when the local key matches an unexpired, funded on chain session", () => {
    const v = sessionVerdict({
      local: { sessionPubkey: KEY, expiresTs: now + 100 },
      chain: { sessionPubkey: KEY, expiresTs: now + 100, solLamports: 20_000_000n },
      nowS: now,
    });
    expect(v).toEqual({ status: "active", usable: true, fallbackReason: null, dropLocal: false });
  });

  it("marks a local key with no on chain session as an orphan to drop (the bug that blocked buy and revoke)", () => {
    const v = sessionVerdict({
      local: { sessionPubkey: KEY, expiresTs: now + 100 },
      chain: null,
      nowS: now,
    });
    expect(v.status).toBe("orphan");
    expect(v.usable).toBe(false);
    expect(v.dropLocal).toBe(true);
  });

  it("treats a session for a different key as not backing this browser's key", () => {
    const v = sessionVerdict({
      local: { sessionPubkey: KEY, expiresTs: now + 100 },
      chain: { sessionPubkey: "Other", expiresTs: now + 100, solLamports: 1n },
      nowS: now,
    });
    expect(v.status).toBe("orphan");
  });

  it("falls back to the wallet when the key is low on SOL, keeping the key", () => {
    const v = sessionVerdict({
      local: { sessionPubkey: KEY, expiresTs: now + 100 },
      chain: {
        sessionPubkey: KEY,
        expiresTs: now + 100,
        solLamports: SESSION_LOW_SOL_LAMPORTS - 1n,
      },
      nowS: now,
    });
    expect(v.status).toBe("low_sol");
    expect(v.usable).toBe(false);
    expect(v.dropLocal).toBe(false);
  });

  it("expires by the clock on either side", () => {
    expect(
      sessionVerdict({ local: { sessionPubkey: KEY, expiresTs: now }, chain: null, nowS: now })
        .status,
    ).toBe("expired");
    expect(
      sessionVerdict({
        local: { sessionPubkey: KEY, expiresTs: now + 5 },
        chain: { sessionPubkey: KEY, expiresTs: now - 1, solLamports: 1n },
        nowS: now,
      }).status,
    ).toBe("expired");
  });

  it("is none without a local key", () => {
    expect(sessionVerdict({ local: null, chain: null, nowS: now }).status).toBe("none");
  });
});
