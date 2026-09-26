// Conditional exits (spec 0019 AC-32) against the compiled market.so in LiteSVM:
// an owner (or their session key) places an order to sell once the chance reaches
// a trigger; anyone executes a due order and the owner receives exactly what a
// sell would pay, with the order's rent; an order that is not due, below its
// minimum payout, or on a closed market does not sell; the owner cancels any time
// and anyone clears an order once its market is final.
import type { Address } from "@solana/kit";
import { Keypair, type PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { chanceBps, sellGross, totalFee } from "../../packages/domain/src/pricing/pool";
import {
  EXIT_DIRECTION,
  cancelExitOrderIx,
  executeExitOrderIx,
  exitOrderPda,
  marketPda,
  placeExitOrderIx,
  type ExitOrderArgs,
} from "../../packages/domain/src/program/client";
import { big } from "./harness";
import { HOUR, USD, World, events, only, type N, type User } from "./world";

interface ExitOrderAcc {
  owner: PublicKey;
  outcome: number;
  direction: number;
  triggerBps: number;
  shares: N;
  minPayout: N;
}
interface ExecutedData {
  outcome: number;
  direction: number;
  triggerBps: number;
  chanceBps: number;
  shares: N;
  payout: N;
}

const lamports = (w: World, k: PublicKey): bigint =>
  BigInt(w.h.svm.getAccount(k.toBase58() as Address)?.lamports ?? 0);

async function place(
  w: World,
  u: User,
  id: bigint,
  o: ExitOrderArgs,
  session: { pda: PublicKey; key: Keypair } | null = null,
) {
  const signer = session?.key ?? u.keypair;
  const ix = await placeExitOrderIx(
    w.h.program,
    id,
    { authority: signer.publicKey, owner: u.keypair.publicKey, session: session?.pda ?? null },
    o,
  );
  return w.h.send([ix], [signer]);
}

async function execute(
  w: World,
  u: User,
  id: bigint,
  outcome: number,
  direction: number,
  cranker: Keypair,
) {
  const ix = await executeExitOrderIx(
    w.h.program,
    id,
    {
      cranker: cranker.publicKey,
      owner: u.keypair.publicKey,
      ownerUsdc: u.usdc,
      treasuryUsdc: w.treasury,
      creatorUsdc: null,
    },
    outcome,
    direction,
  );
  return w.h.send([ix], [cranker]);
}

async function cancel(
  w: World,
  u: User,
  id: bigint,
  outcome: number,
  direction: number,
  signer: Keypair = u.keypair,
) {
  const ix = await cancelExitOrderIx(
    w.h.program,
    id,
    { authority: signer.publicKey, owner: u.keypair.publicKey, session: null },
    outcome,
    direction,
  );
  return w.h.send([ix], [signer]);
}

const crankerKey = (w: World) => {
  const k = Keypair.generate();
  w.h.airdrop(k.publicKey, 5);
  return k;
};

describe("conditional exits (spec 0019 AC-32)", () => {
  it("a take profit sells once the chance reaches it, paying exactly what a sell pays", async () => {
    const w = await World.create();
    const id = await w.open();
    const [u, whale] = [w.user(), w.user(50_000)];
    await w.buy(u, id, 0, 2n * USD);
    const held = big(w.position(u, id).shares[0]!);
    const order = exitOrderPda(marketPda(id), u.keypair.publicKey, 0, EXIT_DIRECTION.atOrAbove);
    const trigger = chanceBps(w.q(id))[0]! + 1_000;

    const placed = only(
      await place(w, u, id, {
        outcome: 0,
        direction: EXIT_DIRECTION.atOrAbove,
        triggerBps: trigger,
        shares: held,
        minPayout: 0n,
      }),
      "ExitOrderPlaced",
    );
    expect(placed).toMatchObject({ outcome: 0, direction: 0, triggerBps: trigger });
    const acc = w.h.account<ExitOrderAcc>("exitOrder", order);
    expect(acc.owner.toBase58()).toBe(u.keypair.publicKey.toBase58());
    expect(big(acc.shares)).toBe(held);

    const cranker = crankerKey(w);
    expect(chanceBps(w.q(id))[0]).toBeLessThan(trigger);
    await w.expectErr("ExitNotDue", () => execute(w, u, id, 0, 0, cranker));

    await w.buy(whale, id, 0, 20n * USD);
    const chance = chanceBps(w.q(id))[0]!;
    expect(chance).toBeGreaterThanOrEqual(trigger);
    const gross = sellGross(w.q(id), 0, held);
    const payout = gross - totalFee(gross, 150);
    const [usdcBefore, solBefore] = [w.h.tokenBalance(u.usdc), lamports(w, u.keypair.publicKey)];
    const orderRent = lamports(w, order);

    const logs = await execute(w, u, id, 0, 0, cranker);
    const sale = only<{ kind: number; shares: N; amount: N }>(logs, "Traded");
    expect(sale.kind, "the sale is a sell in the mirror").toBe(1);
    expect(big(sale.shares)).toBe(held);
    expect(big(sale.amount)).toBe(gross);
    const ev = only<ExecutedData>(logs, "ExitOrderExecuted");
    expect(ev.chanceBps).toBe(chance);
    expect(big(ev.payout)).toBe(payout);
    expect(w.h.tokenBalance(u.usdc) - usdcBefore, "the owner got the sale's payout").toBe(payout);
    expect(lamports(w, u.keypair.publicKey) - solBefore, "and the order's rent").toBe(orderRent);
    expect(w.h.exists(order)).toBe(false);
    expect(big(w.position(u, id).shares[0]!)).toBe(0n);
    w.checkInvariants("after a take profit");
  });

  it("a stop loss honours its minimum payout and sells only what is still held", async () => {
    const w = await World.create();
    const id = await w.open();
    const [u, other] = [w.user(), w.user(50_000)];
    await w.buy(u, id, 0, 200n * USD);
    const held = big(w.position(u, id).shares[0]!);
    await place(w, u, id, {
      outcome: 0,
      direction: EXIT_DIRECTION.atOrBelow,
      triggerBps: 3_000,
      shares: held,
      minPayout: 1_000n * USD,
    });
    await w.buy(other, id, 1, 3_000n * USD);
    expect(chanceBps(w.q(id))[0]).toBeLessThanOrEqual(3_000);
    const cranker = crankerKey(w);
    await w.expectErr("ProceedsBelowMinimum", () => execute(w, u, id, 0, 1, cranker));

    // Replace it with a reachable minimum; meanwhile the owner sold half by hand.
    await place(w, u, id, {
      outcome: 0,
      direction: EXIT_DIRECTION.atOrBelow,
      triggerBps: 3_000,
      shares: held,
      minPayout: USD,
    });
    await w.sell(u, id, 0, held / 2n);
    const rest = big(w.position(u, id).shares[0]!);
    const logs = await execute(w, u, id, 0, 1, cranker);
    expect(big(only<ExecutedData>(logs, "ExitOrderExecuted").shares)).toBe(rest);
    expect(big(w.position(u, id).shares[0]!)).toBe(0n);
    w.checkInvariants("after a stop loss");
  });

  it("checks the order when placed, and only while the market trades", async () => {
    const w = await World.create();
    const id = await w.open();
    const u = w.user();
    await w.buy(u, id, 1, 50n * USD);
    const held = big(w.position(u, id).shares[1]!);
    const base = { outcome: 1, direction: 0, triggerBps: 6_000, shares: held, minPayout: 0n };
    await w.expectErr("InvalidParam", () => place(w, u, id, { ...base, triggerBps: 0 }));
    await w.expectErr("InvalidParam", () => place(w, u, id, { ...base, triggerBps: 10_000 }));
    await w.expectErr("InvalidParam", () => place(w, u, id, { ...base, direction: 2 }));
    await w.expectErr("InsufficientShares", () => place(w, u, id, { ...base, shares: held + 1n }));
    await w.expectErr("InsufficientShares", () => place(w, u, id, { ...base, outcome: 0 }));
    await w.expectErr("InvalidOutcome", () => place(w, u, id, { ...base, outcome: 2 }));

    await place(w, u, id, { ...base, triggerBps: 100 }); // due at once
    w.warpToClose(id);
    const cranker = crankerKey(w);
    await w.expectErr("NotTradable", () => execute(w, u, id, 1, 0, cranker));
    await w.expectErr("NotTradable", () => place(w, u, id, base));
  });

  it("a session key places and the owner cancels; strangers cancel only after the market is final", async () => {
    const w = await World.create();
    const id = await w.open();
    const u = w.user();
    await w.buy(u, id, 0, 40n * USD);
    const held = big(w.position(u, id).shares[0]!);
    const s = await w.session(u, 10n * USD, HOUR);
    const order = exitOrderPda(marketPda(id), u.keypair.publicKey, 0, EXIT_DIRECTION.atOrBelow);
    await place(
      w,
      u,
      id,
      {
        outcome: 0,
        direction: EXIT_DIRECTION.atOrBelow,
        triggerBps: 2_000,
        shares: held,
        minPayout: 0n,
      },
      s,
    );
    expect(w.h.exists(order)).toBe(true);
    const stranger = crankerKey(w);
    await w.expectErr("NotAuthorized", () => cancel(w, u, id, 0, 1, stranger));
    const logs = await cancel(w, u, id, 0, 1);
    expect(events(logs, "ExitOrderCancelled")).toHaveLength(1);
    expect(w.h.exists(order)).toBe(false);

    // A new order outlives trading; once the market resolves anyone may clear it.
    await place(w, u, id, {
      outcome: 0,
      direction: EXIT_DIRECTION.atOrBelow,
      triggerBps: 2_000,
      shares: held,
      minPayout: 0n,
    });
    w.warpToResolve(id);
    await w.resolve(id, 0);
    const solBefore = lamports(w, u.keypair.publicKey);
    const rent = lamports(w, order);
    await cancel(w, u, id, 0, 1, stranger);
    expect(w.h.exists(order)).toBe(false);
    expect(lamports(w, u.keypair.publicKey) - solBefore, "the rent went to the owner").toBe(rent);
    w.checkInvariants("after cancels");
  });
});
