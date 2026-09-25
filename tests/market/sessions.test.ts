// Session keys on the pool program (spec 0016, kept by spec 0018): a browser key
// buys and sells for its owner within a budget and a lifetime, the owner keeps the
// position rent, and a revoked key cannot trade. A session key never disputes
// (covered in optimistic.test.ts).
import { describe, expect, it } from "vitest";
import { buyShares, totalFee } from "../../packages/domain/src/pricing/pool";
import { sessionPda } from "../../packages/domain/src/program/client";
import { big } from "./harness";
import { HOUR, USD, World, only, type N } from "./world";

interface SessionAcc {
  spentUsd: N;
}

describe("session keys (spec 0016)", () => {
  it("buys within the budget, blocks over it and after expiry, sells without spending it, and revokes", async () => {
    const w = await World.create();
    const id = await w.open();
    const u = w.user();
    const s = await w.session(u, 40n * USD, 100);

    const net = 30n * USD - totalFee(30n * USD, 150);
    const x = buyShares(w.q(id), 0, net);
    const before = w.h.tokenBalance(u.usdc);
    const ev = only<{ shares: N }>(await w.buyViaSession(u, s, id, 0, 30n * USD), "Traded");
    expect(big(ev.shares)).toBe(x);
    expect(before - w.h.tokenBalance(u.usdc), "the owner's account paid the whole amount").toBe(
      30n * USD,
    );
    expect(big(w.h.account<SessionAcc>("session", s.pda).spentUsd)).toBe(30n * USD);
    const pos = w.position(u, id);
    expect(pos.rentPayer.toBase58(), "the owner keeps the position rent").toBe(
      u.keypair.publicKey.toBase58(),
    );

    await w.expectErr("SessionSpendExceeded", () => w.buyViaSession(u, s, id, 0, 20n * USD));
    await w.sellViaSession(u, s, id, 0, x / 2n);
    expect(big(w.h.account<SessionAcc>("session", s.pda).spentUsd), "a sale spends no budget").toBe(
      30n * USD,
    );

    w.h.warp(101);
    await w.expectErr("SessionExpired", () => w.buyViaSession(u, s, id, 0, USD));
    await w.revokeSession(u, s);
    expect(w.h.exists(s.pda)).toBe(false);
    await w.expectErr("AccountNotInitialized", () => w.buyViaSession(u, s, id, 0, USD));
    w.checkInvariants("after sessions");
  });

  it("a session key cannot trade for another owner", async () => {
    const w = await World.create();
    const id = await w.open();
    const [a, b] = [w.user(), w.user()];
    const s = await w.session(a, 100n * USD, HOUR);
    // The session PDA is derived from the owner, so b's derivation with a's key does not exist.
    const { buyIx } = await import("../../packages/domain/src/program/client");
    const ix = await buyIx(
      w.h.program,
      id,
      {
        ...w.trade(b),
        authority: s.key.publicKey,
        session: sessionPda(b.keypair.publicKey, s.key.publicKey),
      },
      0,
      USD,
      0n,
    );
    w.h.expectError("AccountNotInitialized", () => w.h.send([ix], [s.key]));
    // Passing a's session for b fails the seeds check.
    const mixed = await buyIx(
      w.h.program,
      id,
      { ...w.trade(b), authority: s.key.publicKey, session: s.pda },
      0,
      USD,
      0n,
    );
    w.h.expectError("ConstraintSeeds", () => w.h.send([mixed], [s.key]));
  });
});
