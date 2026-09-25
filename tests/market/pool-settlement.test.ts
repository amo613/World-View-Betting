// Spec 0018 resolution, void, claims and close against the compiled market.so:
// the formula payout with the seed cap and the dust bet case (AC-7), the void
// buffer (AC-8), eight outcomes end to end (AC-9), every claim equal to pool.ts to
// the base unit (AC-12), and the reserve getting the seed due and the dust (AC-3).
import type { Address } from "@solana/kit";
import { Keypair, type PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import {
  MIN_TRADE,
  PAYOUT_REFUNDS,
  PAYOUT_WINNERS,
  claimAmount,
  settleVoid,
  settleWinner,
  type Settlement,
} from "../../packages/domain/src/pricing/pool";
import {
  MARKET_STATUS,
  VOID_REASON,
  WINNER_NONE,
  marketPda,
  positionPda,
} from "../../packages/domain/src/program/client";
import { big } from "./harness";
import { HOUR, USD, World, only, type N, type User } from "./world";

const S = 10n * USD;
const C0 = 14_142_136n;

interface ResolvedData {
  winningOutcome: number;
  path: number;
  pot: N;
  payoutMode: number;
  winPot: N;
  winDivisor: N;
  refundPot: N;
  refundDivisor: N;
  seedDue: N;
}
interface ClaimedData {
  payout: N;
  outcome: number;
  sharesRedeemed: N;
  costBasis: N;
}

const lamports = (w: World, k: PublicKey): bigint =>
  BigInt(w.h.svm.getBalance(k.toBase58() as Address) ?? 0n);

/** The settlement the program must store, from pool.ts over the live market. */
function expectedSettlement(w: World, id: bigint, winner: number | null): Settlement {
  const m = w.market(id);
  const pot = w.pot(id);
  const T = big(m.costBasisTotal);
  return winner === null
    ? settleVoid(pot, big(m.seedShares), big(m.seedCost), T)
    : settleWinner(pot, w.q(id)[winner]!, big(m.seedShares), big(m.seedCost), T);
}

function storedSettlement(w: World, id: bigint): Settlement {
  const m = w.market(id);
  return {
    payoutMode: m.payoutMode,
    winPot: big(m.winPot),
    winDivisor: big(m.winDivisor),
    refundPot: big(m.refundPot),
    refundDivisor: big(m.refundDivisor),
    seedDue: big(m.seedDue),
  };
}

/** Each user's expected claim from pool.ts, taken before the claims close the positions. */
function expectedClaims(w: World, id: bigint, users: User[], st: Settlement): bigint[] {
  const m = w.market(id);
  return users.map((u) => {
    const p = w.position(u, id);
    const cb = p.costBasis.slice(0, m.outcomeCount).reduce((s, c) => s + big(c), 0n);
    const winning = m.status === MARKET_STATUS.RESOLVED ? big(p.shares[m.winningOutcome]!) : 0n;
    return claimAmount(st, winning, cb);
  });
}

/** Claim for everyone, checking each payout against the expectation and the Claimed event. */
async function claimAll(w: World, id: bigint, users: User[], expected: bigint[]): Promise<bigint> {
  let total = 0n;
  for (const [k, u] of users.entries()) {
    const before = w.h.tokenBalance(u.usdc);
    const ev = only<ClaimedData>(await w.claim(u, id), "Claimed");
    const got = w.h.tokenBalance(u.usdc) - before;
    expect(got, `claim of user ${k}`).toBe(expected[k]);
    expect(big(ev.payout)).toBe(got);
    expect(
      w.h.exists(positionPda(marketPda(id), u.keypair.publicKey)),
      "claim closes the position",
    ).toBe(false);
    total += got;
    w.checkInvariants(`after claim ${k}`);
  }
  return total;
}

describe("resolution pays the formula payout (AC-7)", () => {
  it("happy path: three traders, a sale, resolve, every claim exact, the pot fully accounted, close", async () => {
    const w = await World.create();
    const id = await w.open();
    const [anna, ben, carla] = [w.user(), w.user(), w.user()];
    await w.buy(anna, id, 0, 50n * USD);
    await w.buy(ben, id, 1, 30n * USD);
    await w.buy(carla, id, 0, 20n * USD);
    await w.sell(anna, id, 0, big(w.position(anna, id).shares[0]!) / 2n);
    w.checkInvariants("before resolve");

    w.warpToResolve(id);
    const st = expectedSettlement(w, id, 0);
    const pot = w.pot(id);
    const reserveBefore = w.reserve();
    const ev = only<ResolvedData>(await w.resolve(id, 0), "MarketResolved");
    expect(storedSettlement(w, id)).toEqual(st);
    expect(st.payoutMode).toBe(PAYOUT_WINNERS);
    expect(big(ev.pot)).toBe(pot);
    expect(big(ev.seedDue)).toBe(st.seedDue);
    expect(ev.path).toBe(0);
    expect(w.reserve() - reserveBefore, "the seed due moves to the reserve at finalization").toBe(
      st.seedDue,
    );
    expect(st.seedDue <= C0, "the seed never gets more than C0").toBe(true);
    expect(w.market(id).status).toBe(MARKET_STATUS.RESOLVED);
    w.checkInvariants("after resolve");

    const users = [anna, ben, carla];
    const expected = expectedClaims(w, id, users, st);
    // A winner gets at least 1 tUSDC per winning share.
    for (const u of [anna, carla]) {
      const shares = big(w.position(u, id).shares[0]!);
      expect(expected[users.indexOf(u)]! >= shares).toBe(true);
    }
    const paid = await claimAll(w, id, users, expected);
    const dust = pot - st.seedDue - paid;
    expect(dust >= 0n && dust <= 3n, `rounding dust ${dust}`).toBe(true);

    const keeperBefore = lamports(w, w.keeper.publicKey);
    const reserveBeforeClose = w.reserve();
    const closed = only<{ dust: N }>(await w.close(id), "MarketClosed");
    expect(big(closed.dust)).toBe(dust);
    expect(w.reserve() - reserveBeforeClose).toBe(dust);
    expect(w.h.exists(marketPda(id))).toBe(false);
    expect(
      lamports(w, w.keeper.publicKey) > keeperBefore,
      "the market rent returns to the keeper",
    ).toBe(true);
    expect(big(w.config().totalBooked)).toBe(0n);
    expect(w.collateral()).toBe(0n);
  });

  it("dust bet: 1,000 on yes, 0.01 on no, no wins; the dust bettor gets the formula payout, not the pot", async () => {
    const w = await World.create();
    const id = await w.open();
    const yes = w.h.user(2_000);
    const dust = w.user();
    await w.buy(yes, id, 0, 1_000n * USD);
    await w.buy(dust, id, 1, MIN_TRADE);
    w.warpToResolve(id);
    const st = expectedSettlement(w, id, 1);
    await w.resolve(id, 1);
    expect(storedSettlement(w, id)).toEqual(st);
    expect(st.seedDue, "the seed takes exactly its cost, never more").toBe(C0);
    const [yesGets, dustGets] = expectedClaims(w, id, [yes, dust], st);
    // About 89 tUSDC for the 0.01 bet (spec 0018 critical test), the loser gets
    // most of the seed excess back.
    expect(dustGets! > 85n * USD && dustGets! < 95n * USD, `dust bettor gets ${dustGets}`).toBe(
      true,
    );
    expect(yesGets! > 900n * USD, `yes bettor gets back ${yesGets}`).toBe(true);
    await claimAll(w, id, [yes, dust], [yesGets!, dustGets!]);
    await w.close(id);
    expect(big(w.config().totalBooked)).toBe(0n);
  });

  it("with no user on the winner the seed takes its cost and users get at least their stakes back", async () => {
    const w = await World.create();
    const id = await w.open();
    const [a, b] = [w.user(), w.user()];
    await w.buy(a, id, 0, 100n * USD);
    await w.buy(b, id, 0, 40n * USD);
    w.warpToResolve(id);
    const st = expectedSettlement(w, id, 1);
    expect(st.payoutMode).toBe(PAYOUT_REFUNDS);
    expect(st.seedDue).toBe(C0);
    await w.resolve(id, 1);
    expect(storedSettlement(w, id)).toEqual(st);
    const expected = expectedClaims(w, id, [a, b], st);
    expect(expected[0]! >= big(w.position(a, id).costBasis[0]!)).toBe(true);
    expect(expected[1]! >= big(w.position(b, id).costBasis[0]!)).toBe(true);
    const evs = await claimAll(w, id, [a, b], expected);
    expect(evs).toBe(expected[0]! + expected[1]!);
  });

  it("a market nobody traded returns the whole seed to the reserve", async () => {
    const w = await World.create();
    const before = w.reserve();
    const id = await w.open();
    w.warpToResolve(id);
    await w.resolve(id, 0);
    expect(big(w.market(id).seedDue)).toBe(C0);
    expect(w.reserve()).toBe(before);
    await w.close(id);
    expect(w.reserve()).toBe(before);
    const v = await w.open();
    await w.void(v, VOID_REASON.nonResolvable);
    expect(w.reserve()).toBe(before);
  });

  it("the seed excess goes to winners and losers alike (AC-7)", async () => {
    // A small pool: the seed's natural share P * s / q_w exceeds C0, and the excess
    // goes back to every user pro rata to cost basis, the loser included.
    const w = await World.create();
    const id = await w.open();
    const [win, lose] = [w.user(), w.user()];
    await w.buy(win, id, 0, 10n * USD);
    await w.buy(lose, id, 1, 10n * USD);
    w.warpToResolve(id);
    const st = expectedSettlement(w, id, 0);
    await w.resolve(id, 0);
    expect(st.seedDue).toBe(C0);
    expect(st.refundPot > 0n).toBe(true);
    const expected = expectedClaims(w, id, [win, lose], st);
    expect(
      expected[1]! > 0n && expected[1]! < USD,
      `the loser's share of the excess: ${expected[1]}`,
    ).toBe(true);
    await claimAll(w, id, [win, lose], expected);
    await w.close(id);
  });

  it("a loser's claim pays nothing but still closes the position so the market can close", async () => {
    // A larger winning side: the seed's natural share stays under C0, no excess.
    const w = await World.create();
    const id = await w.open();
    const [win, lose] = [w.user(), w.user()];
    await w.buy(win, id, 0, 100n * USD);
    await w.buy(lose, id, 1, 10n * USD);
    await w.expectErr("MarketNotFinalized", () => w.claim(win, id));
    w.warpToResolve(id);
    await w.resolve(id, 0);
    await w.expectErr("PositionsOpen", () => w.close(id));
    const st = storedSettlement(w, id);
    expect(st.refundPot).toBe(0n);
    const expected = expectedClaims(w, id, [win, lose], st);
    expect(expected[1], "no seed excess to share: the loser gets 0").toBe(0n);
    await claimAll(w, id, [win, lose], expected);
    expect(w.market(id).openPositions).toBe(0);
    await w.expectErr("AccountNotInitialized", () => w.claim(win, id));
    await w.close(id);
  });

  it("eight outcomes end to end (AC-9)", async () => {
    const w = await World.create();
    const id = await w.open({ outcomeCount: 8 });
    const users = Array.from({ length: 8 }, () => w.user());
    for (const [k, u] of users.entries()) await w.buy(u, id, k, BigInt(5 + k * 3) * USD);
    await w.buy(users[0]!, id, 5, 12n * USD);
    await w.sell(users[5]!, id, 5, big(w.position(users[5]!, id).shares[5]!) / 4n);
    w.checkInvariants("8-way trading");
    w.warpToResolve(id);
    const st = expectedSettlement(w, id, 5);
    const pot = w.pot(id);
    await w.resolve(id, 5);
    expect(storedSettlement(w, id)).toEqual(st);
    const expected = expectedClaims(w, id, users, st);
    const paid = await claimAll(w, id, users, expected);
    expect(pot - st.seedDue - paid <= 8n).toBe(true);
    await w.close(id);
    expect(big(w.config().totalBooked)).toBe(0n);
  });
});

describe("void refunds with the seed buffer (AC-8)", () => {
  it("refunds every cost basis in full while the buffer lasts; the seed keeps at least s", async () => {
    const w = await World.create();
    const id = await w.open();
    const [anna, carla] = [w.user(), w.user()];
    await w.buy(anna, id, 0, 10n * USD);
    await w.buy(carla, id, 0, 20n * USD);
    await w.sell(anna, id, 0, big(w.position(anna, id).shares[0]!)); // a small profitable early sale
    const st = expectedSettlement(w, id, null);
    const ev = only<{ reason: number; seedDue: N }>(
      await w.void(id, VOID_REASON.ambiguous),
      "MarketVoided",
    );
    expect(ev.reason).toBe(VOID_REASON.ambiguous);
    expect(storedSettlement(w, id)).toEqual(st);
    expect(w.market(id).status).toBe(MARKET_STATUS.VOID);
    expect(w.market(id).winningOutcome).toBe(WINNER_NONE);
    expect(st.seedDue >= S && st.seedDue <= C0).toBe(true);
    const expected = expectedClaims(w, id, [anna, carla], st);
    expect(expected[1], "Carla gets her full cost basis back").toBe(
      big(w.position(carla, id).costBasis[0]!),
    );
    await claimAll(w, id, [anna, carla], expected);
    await w.close(id);
  });

  it("pays pro rata once an early profit took more than the buffer; the seed keeps exactly s", async () => {
    // Same side pumps cannot beat the buffer (an early seller's profit tends to C0 - s
    // at most). A pump of the cheap counter outcome can: Ben makes "yes" huge, Anna
    // buys the cheap "no", Carla buys "no" big, Anna sells into her, then a void.
    const w = await World.create();
    const id = await w.open();
    const [ben, anna, carla] = [w.h.user(5_000), w.user(), w.h.user(5_000)];
    await w.buy(ben, id, 0, 1_000n * USD);
    await w.buy(anna, id, 1, 10n * USD);
    await w.buy(carla, id, 1, 1_000n * USD);
    const annaBefore = w.h.tokenBalance(anna.usdc);
    await w.sell(anna, id, 1, big(w.position(anna, id).shares[1]!));
    expect(
      w.h.tokenBalance(anna.usdc) - annaBefore > 100n * USD,
      "Anna's early profit is far above the 4.14 buffer",
    ).toBe(true);
    const T = big(w.market(id).costBasisTotal);
    const pot = w.pot(id);
    expect(pot - S < T, "the users' pot is short of their cost basis").toBe(true);
    const st = expectedSettlement(w, id, null);
    await w.void(id, VOID_REASON.nonResolvable);
    expect(storedSettlement(w, id)).toEqual(st);
    expect(st.seedDue, "the seed keeps exactly s").toBe(S);
    expect(st.refundPot).toBe(pot - S);
    const expected = expectedClaims(w, id, [ben, carla, anna], st);
    expect(expected[0]! < big(w.position(ben, id).costBasis[0]!), "Ben gets less than 100 %").toBe(
      true,
    );
    expect(expected[2], "Anna sold everything: nothing to refund").toBe(0n);
    const paid = await claimAll(w, id, [ben, carla, anna], expected);
    expect(pot - S - paid <= 3n).toBe(true);
    await w.close(id);
    expect(big(w.config().totalBooked)).toBe(0n);
  });

  it("force_void: nobody can void before the deadline, anyone can after it (reason 4)", async () => {
    const w = await World.create();
    const id = await w.open();
    const u = w.user();
    await w.buy(u, id, 1, 25n * USD);
    const stranger = Keypair.generate();
    w.h.airdrop(stranger.publicKey, 5);
    const deadline = Number(big(w.market(id).resolveAt)) + 7 * 24 * HOUR;
    w.h.setClock(deadline - 1);
    await w.expectErr("ForceVoidNotDue", () => w.forceVoid(id, stranger));
    w.h.setClock(deadline);
    const ev = only<{ reason: number }>(await w.forceVoid(id, stranger), "MarketVoided");
    expect(ev.reason).toBe(VOID_REASON.timeout);
    const st = storedSettlement(w, id);
    expect(st).toEqual(settleVoid(w.pot(id), S, C0, big(w.market(id).costBasisTotal)));
    const [refund] = expectedClaims(w, id, [u], st);
    // The full cost basis plus the pool's fee part above the seed's buffer.
    expect(refund! >= big(w.position(u, id).costBasis[1]!)).toBe(true);
    await claimAll(w, id, [u], [refund!]);
  });

  it("void reasons follow the caller allowlist", async () => {
    const w = await World.create();
    const stranger = Keypair.generate();
    w.h.airdrop(stranger.publicKey, 5);
    const id = await w.open();
    for (const r of [VOID_REASON.admin, VOID_REASON.timeout, VOID_REASON.disputeTimeout, 0, 8]) {
      await w.expectErr("InvalidVoidReason", () => w.void(id, r));
    }
    for (const r of [VOID_REASON.timeout, VOID_REASON.disputeTimeout]) {
      await w.expectErr("InvalidVoidReason", () => w.void(id, r, w.admin));
    }
    await w.expectErr("NotAuthorized", () => w.void(id, VOID_REASON.nonResolvable, stranger));
    for (const r of [
      VOID_REASON.nonResolvable,
      VOID_REASON.ambiguous,
      VOID_REASON.feedGap,
      VOID_REASON.eventCancelled,
    ]) {
      const m = await w.open();
      only<{ reason: number }>(await w.void(m, r), "MarketVoided");
      await w.expectErr("MarketFinalized", () => w.void(m, VOID_REASON.nonResolvable));
    }
    only<{ reason: number }>(await w.void(id, VOID_REASON.admin, w.admin), "MarketVoided");
    w.checkInvariants("after voids");
  });
});

describe("resolve guards (spec 0007 AC-4)", () => {
  it("rejects early, a wrong or missing oracle signature, a tampered outcome, a stale value, a non keeper", async () => {
    const w = await World.create();
    const id = await w.open({ outcomeCount: 3 });
    const send = async (o: Parameters<World["resolveIxs"]>[2], outcome = 0) => {
      const { ixs, signer } = await w.resolveIxs(id, outcome, o);
      return w.h.send(ixs, [signer]);
    };
    await w.expectErr("ResolveNotDue", () =>
      send({ observedAt: Number(big(w.market(id).resolveAt)) }),
    );
    w.warpToResolve(id);
    w.h.warp(10);
    const stranger = Keypair.generate();
    w.h.airdrop(stranger.publicKey, 5);
    await w.expectErr("InvalidAttestation", () => send({ oracle: stranger }));
    await w.expectErr("InvalidAttestation", () => send({ withSig: false }));
    await w.expectErr("InvalidAttestation", () => send({ signedOutcome: 1 }));
    await w.expectErr("AttestationStale", () =>
      send({ observedAt: Number(big(w.market(id).resolveAt)) + 3_601 }),
    );
    await w.expectErr("NotAuthorized", () => send({ keeper: stranger }));
    await w.expectErr("InvalidOutcome", () => send({}, 3));
    await send({}, 2);
    expect(w.market(id).winningOutcome).toBe(2);
    await w.expectErr("MarketFinalized", () => send({}, 2));
  });

  it("an optimistic market cannot be resolved directly", async () => {
    const w = await World.create();
    const id = await w.open({ optimistic: true });
    w.warpToResolve(id);
    await w.expectErr("WrongResolutionMode", () => w.resolve(id, 0));
  });
});
