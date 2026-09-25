import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  bondForPot,
  buyShares,
  ceilC,
  chanceBps,
  claimAmount,
  costBasisRemoved,
  floorC,
  isqrt,
  MIN_TRADE,
  payoutPerShareE6,
  PoolError,
  reserveNeeded,
  routePlatform,
  sellGross,
  settleVoid,
  settleWinner,
  splitBonds,
  splitFee,
  totalFee,
  type Settlement,
} from "./pool";

// The shared vectors are built from the Rust pool math (crates/pool/tests/vectors.rs):
// matching them proves the web quote and the program agree to the base unit (spec 0018 AC-12).
type Raw = Record<string, Array<Record<string, unknown>>>;
const vectors = JSON.parse(
  readFileSync(new URL("../../../../tests/vectors/pool.json", import.meta.url), "utf8"),
) as Raw;

const big = (v: unknown) => BigInt(v as string);
const bigs = (v: unknown) => (v as string[]).map(BigInt);
const settlement = (v: unknown): Settlement => {
  const s = v as Record<string, string | number>;
  return {
    payoutMode: Number(s.payout_mode),
    winPot: big(s.win_pot),
    winDivisor: big(s.win_divisor),
    refundPot: big(s.refund_pot),
    refundDivisor: big(s.refund_divisor),
    seedDue: big(s.seed_due),
  };
};
const rows = (key: string) => {
  const r = vectors[key];
  if (!r || r.length === 0) throw new Error(`no vectors for ${key}`);
  return r;
};

describe("pool math matches the Rust vectors (spec 0018 AC-12)", () => {
  it("floor and ceil of C(q)", () => {
    for (const v of rows("c")) {
      expect(floorC(bigs(v.q))).toBe(big(v.floor));
      expect(ceilC(bigs(v.q))).toBe(big(v.ceil));
    }
  });

  it("buy shares", () => {
    for (const v of rows("buy")) expect(buyShares(bigs(v.q), Number(v.i), big(v.m))).toBe(big(v.x));
  });

  it("sell gross", () => {
    for (const v of rows("sell"))
      expect(sellGross(bigs(v.q), Number(v.i), big(v.x))).toBe(big(v.gross));
  });

  it("chance in basis points", () => {
    for (const v of rows("chance")) expect(chanceBps(bigs(v.q))).toEqual(v.bps);
  });

  it("fees, split and reserve routing", () => {
    for (const v of rows("fee")) expect(totalFee(big(v.gross), Number(v.bps))).toBe(big(v.fee));
    for (const v of rows("split")) {
      expect(
        splitFee(big(v.fee), Number(v.pool_bps), Number(v.creator_bps), v.eligible as boolean),
      ).toEqual({
        platform: big(v.platform),
        pool: big(v.pool),
        creator: big(v.creator),
      });
    }
    for (const v of rows("route")) {
      expect(routePlatform(big(v.platform), big(v.balance), big(v.target))).toEqual({
        toReserve: big(v.to_reserve),
        toTreasury: big(v.to_treasury),
      });
    }
  });

  it("settlements and claims", () => {
    for (const v of rows("settle")) {
      const w = settleWinner(big(v.pot), big(v.q_w), big(v.seed), big(v.seed_cost), big(v.t));
      const vd = settleVoid(big(v.pot), big(v.seed), big(v.seed_cost), big(v.t));
      expect(w).toEqual(settlement(v.winner));
      expect(vd).toEqual(settlement(v.void));
      expect(claimAmount(w, big(v.shares), big(v.cost_basis))).toBe(big(v.claim_winner));
      expect(claimAmount(vd, 0n, big(v.cost_basis))).toBe(big(v.claim_void));
    }
  });

  it("bonds and cost basis", () => {
    for (const v of rows("bond"))
      expect(bondForPot(big(v.proposal_bond), Number(v.bond_pot_bps), big(v.pot))).toBe(
        big(v.bond),
      );
    for (const v of rows("split_bonds")) {
      expect(splitBonds(big(v.right), big(v.wrong))).toEqual({
        toRight: big(v.to_right),
        toReserve: big(v.to_reserve),
      });
    }
    for (const v of rows("reserve_needed")) {
      expect(
        reserveNeeded(
          big(v.seed_cost),
          bigs(v.pending_pots),
          big(v.proposal_bond),
          Number(v.bond_pot_bps),
          v.optimistic as boolean,
        ),
      ).toBe(big(v.needed));
    }
    for (const v of rows("cost_basis_removed")) {
      expect(costBasisRemoved(big(v.cost_basis), big(v.held), big(v.sold))).toBe(big(v.removed));
    }
  });
});

describe("pool behavior", () => {
  const U = 1_000_000n;

  it("isqrt is the floor root", () => {
    for (const n of [0n, 1n, 2n, 3n, 4n, 15n, 16n, 17n, 10n ** 30n, 2n ** 127n]) {
      const r = isqrt(n);
      expect(r * r <= n).toBe(true);
      expect((r + 1n) * (r + 1n) > n).toBe(true);
    }
  });

  it("rejects a sale above the outcome's shares and a bad outcome", () => {
    expect(() => sellGross([5n, 5n], 0, 6n)).toThrow(PoolError);
    expect(() => buyShares([5n, 5n], 2, MIN_TRADE)).toThrow(PoolError);
  });

  it("shows the payout per share if it ended now", () => {
    // Pot 25.01 over 18.03 yes shares pays about 1.387 per share.
    expect(payoutPerShareE6(25_010_000n, 18_030_000n)).toBe(1_387_132n);
    expect(payoutPerShareE6(1n, 0n)).toBe(0n);
  });

  it("a first 10 tUSDC bet on a 10/10 seed moves yes to about 82.8 %", () => {
    const x = buyShares([10n * U, 10n * U], 0, 10n * U);
    expect(chanceBps([10n * U + x, 10n * U])[0]).toBe(8284);
  });
});
