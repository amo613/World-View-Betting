// Spec 0018 against the real compiled market.so in LiteSVM: opening a pool with its
// seed from the reserve (AC-3), buying and selling on the pinned pool math with the
// exact token movements (AC-1, AC-11), the fee split and the reserve refill (AC-3,
// AC-4), the chance in the Traded event (AC-5), and byte parity with pool.ts (AC-12).
import { Keypair } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import {
  MAX_Q,
  MIN_TRADE,
  buyShares,
  ceilC,
  chanceBps,
  costBasisRemoved,
  routePlatform,
  sellGross,
  splitFee,
  totalFee,
} from "../../packages/domain/src/pricing/pool";
import {
  MARKET_STATUS,
  RESOLUTION_MODE,
  WINNER_NONE,
  marketPda,
} from "../../packages/domain/src/program/client";
import { big } from "./harness";
import { HOUR, RESERVE_FUNDING, USD, World, only, type N } from "./world";

interface TradedData {
  market: { toBase58(): string };
  outcome: number;
  kind: number;
  shares: N;
  amount: N;
  priceBps: number;
  fee: N;
  poolFee: N;
  creatorFee: N;
  reserveFee: N;
  treasuryFee: N;
  costBasisRemoved: N;
  pricesBpsAfter: number[];
  qAfter: N[];
  poolAmountAfter: N;
  bonusAmountAfter: N;
  sharesAfter: N;
  costBasisAfter: N;
}

const S = 10n * USD; // the default start share
const C0_BINARY = 14_142_136n;

describe("open_market seeds the pool from the reserve (AC-3, AC-9)", () => {
  it("draws C0 = ceil_C(q0) into the collateral vault and books it", async () => {
    const w = await World.create();
    const logs = w.h.send([await w.openIx(100n)], [w.keeper]);
    w.nextId = 101n;
    const m = w.market(100n);
    expect(m.status).toBe(MARKET_STATUS.OPEN);
    expect(m.winningOutcome).toBe(WINNER_NONE);
    expect(w.q(100n)).toEqual([S, S]);
    expect(big(m.seedShares)).toBe(S);
    expect(big(m.seedCost)).toBe(C0_BINARY);
    expect(big(m.poolAmount)).toBe(C0_BINARY);
    expect(big(m.bonusAmount)).toBe(0n);
    expect(m.openPositions).toBe(0);
    expect(w.reserve()).toBe(RESERVE_FUNDING - C0_BINARY);
    expect(w.collateral()).toBe(C0_BINARY);
    const ev = only<{ seedShares: N; seedCost: N; outcomeCount: number; resolutionMode: number }>(
      logs,
      "MarketOpened",
    );
    expect(big(ev.seedCost)).toBe(C0_BINARY);
    expect(big(ev.seedShares)).toBe(S);
    expect(ev.resolutionMode).toBe(RESOLUTION_MODE.direct);
    w.checkInvariants("after open");
  });

  it("opens 2..8 outcomes, each seeded with s, and costs sqrt(n) * s", async () => {
    const w = await World.create();
    for (const n of [3, 5, 8]) {
      const before = w.reserve();
      const id = await w.open({ outcomeCount: n });
      const q = Array.from({ length: n }, () => S);
      expect(w.q(id)).toEqual(q);
      expect(big(w.market(id).seedCost)).toBe(ceilC(q));
      expect(before - w.reserve()).toBe(ceilC(q));
    }
    // n = 8 costs 28.28 tUSDC, the worst case loss is 18.28 (spec 0018 Consequences).
    expect(ceilC(Array.from({ length: 8 }, () => S))).toBe(28_284_272n);
    await w.expectErr("InvalidParam", async () =>
      w.h.send([await w.openIx(900n, { outcomeCount: 9 })], [w.keeper]),
    );
    await w.expectErr("InvalidParam", async () =>
      w.h.send([await w.openIx(901n, { outcomeCount: 1 })], [w.keeper]),
    );
    w.checkInvariants("after n-way opens");
  });

  it("takes an engine seed override inside the bounds and rejects one outside", async () => {
    const w = await World.create();
    const id = await w.open({ seedShares: 50n * USD });
    expect(w.q(id)).toEqual([50n * USD, 50n * USD]);
    expect(big(w.market(id).seedCost)).toBe(ceilC([50n * USD, 50n * USD]));
    await w.expectErr("InvalidParam", async () =>
      w.h.send([await w.openIx(902n, { seedShares: 101n * USD })], [w.keeper]),
    );
    await w.expectErr("InvalidParam", async () =>
      w.h.send([await w.openIx(903n, { seedShares: USD - 1n })], [w.keeper]),
    );
  });

  it("rejects a short reserve, a non keeper, bad times and a paused config", async () => {
    const poor = await World.create(undefined, 14_000_000n); // less than C0
    await poor.expectErr("ReserveLow", async () =>
      poor.h.send([await poor.openIx(1n)], [poor.keeper]),
    );

    const w = await World.create();
    const stranger = Keypair.generate();
    w.h.airdrop(stranger.publicKey, 10);
    await w.expectErr("NotAuthorized", async () =>
      w.h.send([await w.openIx(2n, {}, stranger.publicKey)], [stranger]),
    );
    await w.expectErr("InvalidParam", async () =>
      w.h.send([await w.openIx(3n, { closesIn: 0 })], [w.keeper]),
    );
    await w.expectErr("InvalidParam", async () =>
      w.h.send([await w.openIx(4n, { resolveGap: -1 })], [w.keeper]),
    );
    await w.updateConfig((c) => (c.paused = true));
    await w.expectErr("Paused", async () => w.h.send([await w.openIx(5n)], [w.keeper]));
  });
});

describe("buy on the pool (AC-1, AC-4, AC-5, AC-12)", () => {
  it("buys the exact pool.ts shares and moves every part of the money", async () => {
    const w = await World.create();
    const id = await w.open();
    const u = w.user();
    const amount = 100n * USD;
    const fee = totalFee(amount, 150);
    const net = amount - fee;
    const split = splitFee(fee, 2_500, 2_500, false);
    const x = buyShares([S, S], 0, net);
    const userBefore = w.h.tokenBalance(u.usdc);
    const reserveBefore = w.reserve();

    const ev = only<TradedData>(await w.buy(u, id, 0, amount), "Traded");

    expect(fee).toBe(1_500_000n);
    expect(split).toEqual({ platform: 1_125_000n, pool: 375_000n, creator: 0n });
    expect(big(ev.shares)).toBe(x);
    expect(w.q(id)).toEqual([S + x, S]);
    const m = w.market(id);
    expect(big(m.poolAmount)).toBe(C0_BINARY + net);
    expect(big(m.bonusAmount)).toBe(split.pool);
    expect(big(m.costBasisTotal)).toBe(net);
    expect(m.openPositions).toBe(1);
    expect(userBefore - w.h.tokenBalance(u.usdc)).toBe(amount);
    // The reserve is above its 500 tUSDC target, so the platform part goes to the treasury.
    expect(w.reserve()).toBe(reserveBefore);
    expect(w.treasuryBalance()).toBe(split.platform);
    expect(w.collateral()).toBe(C0_BINARY + net + split.pool);
    const pos = w.position(u, id);
    expect(big(pos.shares[0]!)).toBe(x);
    expect(big(pos.costBasis[0]!)).toBe(net);
    expect(pos.rentPayer.toBase58()).toBe(u.keypair.publicKey.toBase58());

    // The event carries the pool after the trade (AC-5).
    expect(ev.kind).toBe(0);
    expect(big(ev.amount)).toBe(amount);
    expect(big(ev.fee)).toBe(fee);
    expect([big(ev.poolFee), big(ev.creatorFee), big(ev.reserveFee), big(ev.treasuryFee)]).toEqual([
      375_000n,
      0n,
      0n,
      1_125_000n,
    ]);
    expect(ev.pricesBpsAfter.slice(0, 2)).toEqual(chanceBps([S + x, S]));
    expect(ev.pricesBpsAfter.slice(2)).toEqual([0, 0, 0, 0, 0, 0]);
    expect(ev.qAfter.slice(0, 2).map(big)).toEqual([S + x, S]);
    expect(big(ev.poolAmountAfter)).toBe(C0_BINARY + net);
    expect(big(ev.bonusAmountAfter)).toBe(split.pool);
    expect(big(ev.sharesAfter)).toBe(x);
    expect(big(ev.costBasisAfter)).toBe(net);
    expect(ev.priceBps).toBe(Number((net * 10_000n) / x));
    w.checkInvariants("after buy");
  });

  it("moves the chance the way the simulation does: 10 tUSDC on a fresh yes/no pool", async () => {
    const w = await World.create((c) => (c.tradingFeeBps = 0));
    const id = await w.open();
    const ev = only<TradedData>(await w.buy(w.user(), id, 0, 10n * USD), "Traded");
    expect(ev.pricesBpsAfter[0]).toBe(8_284); // spec 0018 rationale: about 82.8 %
  });

  it("accumulates a second buy on the same position without a second rent", async () => {
    const w = await World.create();
    const id = await w.open();
    const u = w.user();
    await w.buy(u, id, 1, 40n * USD);
    const first = w.position(u, id);
    const q = w.q(id);
    const net = 25n * USD - totalFee(25n * USD, 150);
    const x = buyShares(q, 1, net);
    await w.buy(u, id, 1, 25n * USD);
    const pos = w.position(u, id);
    expect(big(pos.shares[1]!)).toBe(big(first.shares[1]!) + x);
    expect(big(pos.costBasis[1]!)).toBe(big(first.costBasis[1]!) + net);
    expect(w.market(id).openPositions).toBe(1);
    w.checkInvariants("after second buy");
  });

  it("enforces the minimum trade, slippage, the share cap and the outcome range (AC-11)", async () => {
    const w = await World.create();
    const id = await w.open();
    const u = w.user();
    await w.expectErr("TradeTooSmall", () => w.buy(u, id, 0, MIN_TRADE - 1n));
    const net = 5n * USD - totalFee(5n * USD, 150);
    const x = buyShares(w.q(id), 0, net);
    await w.expectErr("SharesBelowMinimum", () => w.buy(u, id, 0, 5n * USD, { minOut: x + 1n }));
    await w.buy(u, id, 0, 5n * USD, { minOut: x });
    await w.expectErr("InvalidOutcome", () => w.buy(u, id, 2, 5n * USD));
    const whale = w.h.user(1_100_000_000); // 1.1e9 tUSDC
    await w.expectErr("QCap", () => w.buy(whale, id, 0, MAX_Q + (20n * MAX_Q) / 1_000n));
    // Exactly the minimum works.
    await w.buy(u, id, 1, MIN_TRADE);
    w.checkInvariants("after limits");
  });
});

describe("sell on the pool (AC-1, AC-4, AC-11)", () => {
  it("sells at the exact pool.ts gross, splits the fee and releases cost basis pro rata", async () => {
    const w = await World.create();
    const id = await w.open();
    const u = w.user();
    await w.buy(u, id, 0, 200n * USD);
    const held = big(w.position(u, id).shares[0]!);
    const cb = big(w.position(u, id).costBasis[0]!);
    const q = w.q(id);
    const sold = held / 3n;
    const gross = sellGross(q, 0, sold);
    const fee = totalFee(gross, 150);
    const split = splitFee(fee, 2_500, 2_500, false);
    const before = {
      user: w.h.tokenBalance(u.usdc),
      treasury: w.treasuryBalance(),
      collateral: w.collateral(),
      m: w.market(id),
    };

    const ev = only<TradedData>(await w.sell(u, id, 0, sold), "Traded");

    expect(big(ev.amount)).toBe(gross);
    expect(w.h.tokenBalance(u.usdc) - before.user).toBe(gross - fee);
    expect(w.treasuryBalance() - before.treasury).toBe(split.platform);
    expect(before.collateral - w.collateral()).toBe(gross - split.pool);
    const m = w.market(id);
    expect(big(m.poolAmount)).toBe(big(before.m.poolAmount) - gross);
    expect(big(m.bonusAmount)).toBe(big(before.m.bonusAmount) + split.pool);
    const removed = costBasisRemoved(cb, held, sold);
    expect(big(ev.costBasisRemoved)).toBe(removed);
    expect(big(w.position(u, id).costBasis[0]!)).toBe(cb - removed);
    expect(big(m.costBasisTotal)).toBe(cb - removed);
    expect(w.q(id)).toEqual([q[0]! - sold, q[1]!]);
    expect(ev.pricesBpsAfter.slice(0, 2)).toEqual(chanceBps(w.q(id)));
    w.checkInvariants("after sell");
  });

  it("never returns more than was paid on a buy and the same sale", async () => {
    const w = await World.create((c) => (c.tradingFeeBps = 0));
    const id = await w.open({ outcomeCount: 3 });
    const u = w.user();
    for (const amount of [MIN_TRADE * 3n, 7n * USD + 13n, 333n * USD + 7n]) {
      const before = w.h.tokenBalance(u.usdc);
      const ev = only<TradedData>(await w.buy(u, id, 1, amount), "Traded");
      await w.sell(u, id, 1, big(ev.shares));
      expect(w.h.tokenBalance(u.usdc) <= before, `round trip of ${amount}`).toBe(true);
    }
    w.checkInvariants("after round trips");
  });

  it("rejects a sale above the position, a sale below the minimum gross, and a proceeds floor", async () => {
    const w = await World.create();
    const id = await w.open();
    const u = w.user();
    await w.buy(u, id, 0, 50n * USD);
    const held = big(w.position(u, id).shares[0]!);
    await w.expectErr("InsufficientShares", () => w.sell(u, id, 0, held + 1n));
    await w.expectErr("InsufficientShares", () => w.sell(u, id, 1, 1n));
    // One base unit returns (almost) nothing: rejected as too small, never an underflow.
    expect(sellGross(w.q(id), 0, 1n) < MIN_TRADE).toBe(true);
    await w.expectErr("TradeTooSmall", () => w.sell(u, id, 0, 1n));
    const gross = sellGross(w.q(id), 0, held);
    const payout = gross - totalFee(gross, 150);
    await w.expectErr("ProceedsBelowMinimum", () =>
      w.sell(u, id, 0, held, { minOut: payout + 1n }),
    );
    await w.sell(u, id, 0, held, { minOut: payout });
    expect(big(w.position(u, id).costBasis[0]!)).toBe(0n);
    expect(big(w.market(id).costBasisTotal)).toBe(0n);
    w.checkInvariants("after sell limits");
  });

  it("a stranger cannot sell someone else's position", async () => {
    const w = await World.create();
    const id = await w.open();
    const owner = w.user();
    const thief = w.user();
    await w.buy(owner, id, 0, 50n * USD);
    const { sellIx } = await import("../../packages/domain/src/program/client");
    const ix = await sellIx(
      w.h.program,
      id,
      { ...w.trade(owner), authority: thief.keypair.publicKey },
      0,
      1_000_000n,
      0n,
    );
    w.h.expectError("NotAuthorized", () => w.h.send([ix], [thief.keypair]));
  });
});

describe("fee split and the reserve refill (AC-3, AC-4)", () => {
  it("pays the creator 25 %, the pool 25 %, the platform 50 %; a self trade folds the creator part", async () => {
    const w = await World.create();
    const creator = Keypair.generate();
    w.h.airdrop(creator.publicKey, 10);
    const creatorUsdc = w.h.tokenAccount(creator.publicKey, 1_000n * USD);
    const id = await w.open({ creator: creator.publicKey });
    const u = w.user();
    const ev = only<TradedData>(await w.buy(u, id, 0, 100n * USD, { creatorUsdc }), "Traded");
    expect([big(ev.poolFee), big(ev.creatorFee), big(ev.treasuryFee)]).toEqual([
      375_000n,
      375_000n,
      750_000n,
    ]);
    expect(w.h.tokenBalance(creatorUsdc)).toBe(1_000n * USD + 375_000n);

    // The creator's own trade: no creator fee, the platform takes 75 %.
    const self = { keypair: creator, usdc: creatorUsdc };
    const before = w.h.tokenBalance(creatorUsdc);
    const selfEv = only<TradedData>(await w.buy(self, id, 1, 100n * USD), "Traded");
    expect([big(selfEv.poolFee), big(selfEv.creatorFee), big(selfEv.treasuryFee)]).toEqual([
      375_000n,
      0n,
      1_125_000n,
    ]);
    expect(before - w.h.tokenBalance(creatorUsdc)).toBe(100n * USD);

    // A sell pays the creator too.
    const held = big(w.position(u, id).shares[0]!);
    const gross = sellGross(w.q(id), 0, held / 2n);
    const sellEv = only<TradedData>(await w.sell(u, id, 0, held / 2n, { creatorUsdc }), "Traded");
    expect(big(sellEv.creatorFee)).toBe(splitFee(totalFee(gross, 150), 2_500, 2_500, true).creator);

    // Leaving out the creator's account when it is owed a part fails.
    await w.expectErr("NotAuthorized", () => w.buy(u, id, 0, 10n * USD));
    // A wrong account for the creator fails too: a third party's, or the buyer's own
    // (Anchor rejects the duplicate mutable account before the handler runs).
    const other = w.user();
    await w.expectErr("NotAuthorized", () =>
      w.buy(u, id, 0, 10n * USD, { creatorUsdc: other.usdc }),
    );
    await w.expectErr("ConstraintDuplicateMutableAccount", () =>
      w.buy(u, id, 0, 10n * USD, { creatorUsdc: u.usdc }),
    );
    w.checkInvariants("after creator fees");
  });

  it("fills the reserve up to its target from the platform part, then pays the treasury", async () => {
    // 20 tUSDC funding: after one yes/no seed the reserve holds 5.857864.
    const w = await World.create(undefined, 20n * USD);
    const id = await w.open();
    const r0 = w.reserve();
    expect(r0).toBe(20n * USD - C0_BINARY);
    const u = w.user();
    // Target 500: the whole platform part refills the reserve.
    const ev = only<TradedData>(await w.buy(u, id, 0, 100n * USD), "Traded");
    expect([big(ev.reserveFee), big(ev.treasuryFee)]).toEqual([1_125_000n, 0n]);
    expect(w.reserve()).toBe(r0 + 1_125_000n);
    // Lower the target to 400,000 above the balance: the next part splits at the target.
    const target = w.reserve() + 400_000n;
    await w.updateConfig((c) => (c.reserveTarget = target));
    const split = routePlatform(1_125_000n, w.reserve(), target);
    expect(split).toEqual({ toReserve: 400_000n, toTreasury: 725_000n });
    const ev2 = only<TradedData>(await w.buy(u, id, 1, 100n * USD), "Traded");
    expect([big(ev2.reserveFee), big(ev2.treasuryFee)]).toEqual([400_000n, 725_000n]);
    expect(w.reserve()).toBe(target);
    // At the target everything goes to the treasury.
    const ev3 = only<TradedData>(await w.buy(u, id, 1, 100n * USD), "Traded");
    expect([big(ev3.reserveFee), big(ev3.treasuryFee)]).toEqual([0n, 1_125_000n]);
    w.checkInvariants("after refill");
  });

  it("anyone can fund the reserve; update_config is admin only and validated", async () => {
    const w = await World.create();
    const before = w.reserve();
    const ev = only<{ amount: N; balanceAfter: N }>(
      await w.fundReserve(25n * USD),
      "ReserveFunded",
    );
    expect(big(ev.balanceAfter)).toBe(before + 25n * USD);
    expect(w.reserve()).toBe(before + 25n * USD);
    const stranger = w.user();
    await w.expectErr("NotAuthorized", () =>
      w.updateConfig((c) => (c.tradingFeeBps = 100), stranger.keypair),
    );
    await w.expectErr("InvalidParam", () => w.updateConfig((c) => (c.feePoolBps = 3_000))); // split no longer sums to 100 %
    await w.expectErr("InvalidParam", () => w.updateConfig((c) => (c.seedMin = 0n)));
    await w.expectErr("InvalidParam", () => w.updateConfig((c) => (c.challengeWindowSecs = 59)));
    await w.expectErr("InvalidParam", () =>
      w.updateConfig((c) => (c.forceVoidTimeoutSecs = 23 * HOUR)),
    );
    await w.expectErr("InvalidParam", () =>
      w.updateConfig((c) => {
        c.challengeWindowSecs = 4 * 24 * HOUR;
        c.disputeTimeoutSecs = 3 * 24 * HOUR;
      }),
    );
    expect(w.market(await w.open()).status).toBe(MARKET_STATUS.OPEN);
  });

  it("stores the market address the mirror expects", async () => {
    const w = await World.create();
    const id = await w.open();
    const ev = only<TradedData>(await w.buy(w.user(), id, 1, 10n * USD), "Traded");
    expect(ev.market.toBase58()).toBe(marketPda(id).toBase58());
  });
});
