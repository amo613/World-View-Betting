import { Keypair, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import {
  NO_SPEND_CAP,
  SESSION_MAX_TTL_S,
  SESSION_TTL_S,
  clearSessionKey,
  createSessionKey,
  loadSessionKey,
  remainingSigner,
  signLocally,
  storageKey,
} from "./session-key";

const memStorage = () => {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    size: () => m.size,
  };
};
const ADDR = "7xF3aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa9kQ";

describe("browser session key (spec 0016 AC-11)", () => {
  it("creates, stores and reloads the same key; drops it once expired", () => {
    const s = memStorage();
    const made = createSessionKey(ADDR, SESSION_TTL_S, 1_000, s);
    expect(made.expiresTs).toBe(1_000 + SESSION_TTL_S);
    expect(s.getItem(storageKey(ADDR))).toContain('"sessionPubkey"');
    const loaded = loadSessionKey(ADDR, 2_000, s);
    expect(loaded?.sessionPubkey).toBe(made.sessionPubkey);
    expect(loaded?.keypair.publicKey.equals(made.keypair.publicKey)).toBe(true);
    expect(loaded?.expiresTs).toBe(made.expiresTs);
    expect(loadSessionKey(ADDR, made.expiresTs, s), "expired: null and removed").toBeNull();
    expect(s.size()).toBe(0);
  });

  it("clamps the duration to the program's 7 day maximum and never below a minute", () => {
    const s = memStorage();
    expect(createSessionKey(ADDR, 30 * 24 * 3600, 0, s).expiresTs).toBe(SESSION_MAX_TTL_S);
    expect(createSessionKey(ADDR, 1, 0, s).expiresTs).toBe(60);
  });

  it("discards a broken entry; clear removes; keys are per address", () => {
    const s = memStorage();
    s.setItem(storageKey(ADDR), "{nope");
    expect(loadSessionKey(ADDR, 0, s)).toBeNull();
    expect(s.size()).toBe(0);
    createSessionKey(ADDR, SESSION_TTL_S, 0, s);
    expect(loadSessionKey("other", 0, s)).toBeNull();
    clearSessionKey(ADDR, s);
    expect(loadSessionKey(ADDR, 0, s)).toBeNull();
  });

  it("the no cap sentinel is i64::MAX", () => {
    expect(NO_SPEND_CAP).toBe(2n ** 63n - 1n);
  });
});

describe("local signing (spec 0016 AC-12: no wallet call for a session trade)", () => {
  const blockhash = "EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k";
  const b64 = (tx: Transaction) =>
    Buffer.from(tx.serialize({ requireAllSignatures: false })).toString("base64");

  it("a session paid transaction is complete after the local signature; the wallet is never needed", () => {
    const session = Keypair.generate();
    const owner = Keypair.generate();
    // A session trade: the session key is the fee payer and the only signer.
    const tx = new Transaction({ feePayer: session.publicKey, recentBlockhash: blockhash });
    tx.add(
      SystemProgram.transfer({
        fromPubkey: session.publicKey,
        toPubkey: owner.publicKey,
        lamports: 1,
      }),
    );
    const unsigned = b64(tx);
    expect(remainingSigner(unsigned)).toBe("wallet");
    const signed = signLocally(unsigned, [session]);
    expect(remainingSigner(signed)).toBe("none");
    const back = Transaction.from(Buffer.from(signed, "base64"));
    expect(back.signatures[0]!.publicKey.equals(session.publicKey)).toBe(true);
    expect(back.verifySignatures()).toBe(true);
  });

  it("a co signed owner transaction keeps the owner's slot open for the wallet", () => {
    const owner = Keypair.generate();
    const previous = Keypair.generate();
    // A create that sweeps the previous key: the owner pays, the previous key co signs.
    const tx = new Transaction({ feePayer: owner.publicKey, recentBlockhash: blockhash });
    tx.add(
      SystemProgram.transfer({
        fromPubkey: previous.publicKey,
        toPubkey: owner.publicKey,
        lamports: 5,
      }),
    );
    const signed = signLocally(b64(tx), [previous]);
    expect(remainingSigner(signed)).toBe("wallet");
    const back = Transaction.from(Buffer.from(signed, "base64"));
    const byKey = new Map(back.signatures.map((s) => [s.publicKey.toBase58(), s.signature]));
    expect(byKey.get(previous.publicKey.toBase58())).not.toBeNull();
    expect(byKey.get(owner.publicKey.toBase58())).toBeNull();
    // The wallet's signature slot comes first (fee payer), so a wallet signing last is valid.
    expect(back.signatures[0]!.publicKey.equals(new PublicKey(owner.publicKey))).toBe(true);
  });
});
