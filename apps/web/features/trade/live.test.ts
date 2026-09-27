import { describe, expect, it } from "vitest";
import { capToPool, isOddsState, mergeLiveOdds } from "./live";
import type { MarketView } from "./types";

const market = (id: string, q: bigint[]): MarketView =>
  ({
    marketId: id,
    title: `Market #${id}`,
    status: 0,
    outcomeLabels: q.map((_, i) => `O${i}`),
    q,
    poolAmount: 14_142_136n,
    bonusAmount: 0n,
    seedShares: 10_000_000n,
    costBasisTotal: 0n,
    positions: [],
  }) as unknown as MarketView;

describe("live odds merge (spec 0012 AC-3, spec 0018)", () => {
  it("applies the frame's chance and pool to its market only, leaving the array untouched otherwise", () => {
    const list = [market("1", [10n, 10n]), market("2", [5n, 5n, 5n])];
    const frame = {
      market_id: 2,
      prices_bps: [5000, 3000, 2000],
      q: ["7", "8", "9"],
      pool_amount: "30",
      bonus_amount: "2",
    };
    const out = mergeLiveOdds(list, frame);
    expect(out).not.toBe(list);
    expect(out[0]).toBe(list[0]);
    expect(out[1]?.livePricesBps).toEqual([5000, 3000, 2000]);
    expect(out[1]?.q).toEqual([7n, 8n, 9n]);
    expect([out[1]?.poolAmount, out[1]?.bonusAmount]).toEqual([30n, 2n]);
    // The same frame again changes nothing: the same array comes back.
    expect(mergeLiveOdds(out, { ...frame, market_id: "2" })).toBe(out);
  });

  it("a frame without the pool keeps the row's pool and only moves the chance", () => {
    const list = [market("1", [10n, 10n])];
    const out = mergeLiveOdds(list, { market_id: 1, prices_bps: [6000, 4000] });
    expect(out[0]?.q).toEqual([10n, 10n]);
    expect(out[0]?.livePricesBps).toEqual([6000, 4000]);
  });

  it("caps a holding the new pool cannot contain: the wallet's own sale arrives by frame before the refetch", () => {
    // Market 48314 on 2026-09-27: 169.4111 shares of outcome 1 sold in full, the
    // frame shows q_1 back at the seed's 10 shares while the row still holds them.
    const held = { outcome: 1, shares: 169_411_100n, costBasis: 120_000_000n };
    const kept = { outcome: 0, shares: 68_931_277n, costBasis: 40_000_000n };
    const list = [{ ...market("48314", [78_931_277n, 179_411_100n]), positions: [kept, held] }];
    const out = mergeLiveOdds(list, {
      market_id: 48314,
      prices_bps: [9841, 159],
      q: ["78931277", "10000000"],
    });
    expect(out[0]?.positions).toEqual([kept, { outcome: 1, shares: 0n, costBasis: 0n }]);
    // The row that still fits is the same object.
    expect(out[0]?.positions[0]).toBe(kept);
  });

  it("a partial sale keeps what the pool still holds, the cost basis reduced pro rata as the program books it", () => {
    const pos = { outcome: 0, shares: 100_000_000n, costBasis: 50_000_000n };
    const list = [{ ...market("7", [110_000_000n, 10_000_000n]), positions: [pos] }];
    // 50 of the 100 sold: q_0 = seed 10 + 50 left.
    const out = mergeLiveOdds(list, {
      market_id: 7,
      prices_bps: [9730, 270],
      q: ["60000000", "10000000"],
    });
    expect(out[0]?.positions).toEqual([
      { outcome: 0, shares: 50_000_000n, costBasis: 25_000_000n },
    ]);
    // Rows within the pool are left alone: the same array.
    expect(capToPool([pos], [110_000_000n, 10_000_000n], 10_000_000n)).toStrictEqual([pos]);
    const rows = [pos];
    expect(capToPool(rows, [110_000_000n, 10_000_000n], 10_000_000n)).toBe(rows);
  });

  it("ignores a frame of the wrong size or with a malformed q", () => {
    const list = [market("1", [10n, 10n])];
    expect(mergeLiveOdds(list, { market_id: 1, prices_bps: [10000] })).toBe(list);
    const out = mergeLiveOdds(list, { market_id: 1, prices_bps: [6000, 4000], q: ["x", "1"] });
    expect(out[0]?.q).toEqual([10n, 10n]);
    expect(isOddsState({ market_id: 1, prices_bps: [1, 2] })).toBe(true);
    expect(isOddsState({ market_id: 1, prices_bps: ["1"] })).toBe(false);
    expect(isOddsState(null)).toBe(false);
  });
});
