import { describe, expect, it } from "vitest";
import { MARKET_STATUS, RESOLUTION_MODE } from "@gev/domain/program";
import type { MarketView } from "@/features/trade/types";
import { chanceMove, inBounds, listMarkets, matchesQuery, nearMe, timeLeft } from "./list";

const NOW = 1_790_000_000;

function market(id: string, over: Partial<MarketView> = {}): MarketView {
  return {
    marketId: id,
    title: `Market ${id}`,
    status: MARKET_STATUS.OPEN,
    holdKind: 0,
    resolutionMode: RESOLUTION_MODE.direct,
    outcomeLabels: ["Yes", "No"],
    q: [1_000_000n, 1_000_000n],
    poolAmount: 0n,
    bonusAmount: 0n,
    seedShares: 1_000_000n,
    costBasisTotal: 0n,
    resolveAt: NOW + 7_200,
    openedTs: NOW - 3_600,
    tradingClosesAt: NOW + 3_600,
    positions: [],
    ...over,
  };
}

const info = (over: Partial<NonNullable<MarketView["info"]>> = {}): MarketView["info"] => ({
  category: null,
  kind: null,
  country: null,
  isAi: false,
  creator: null,
  volume24h: 0n,
  traders: 0,
  spark: [],
  prices1h: null,
  prices24h: null,
  volume6h: 0n,
  trades6h: 0,
  proposal: null,
  ...over,
});

describe("market list", () => {
  it("searches the question, outcomes, category, kind and country, every word", () => {
    const m = market("1", {
      title: "Will Russia strike Kyiv's power grid?",
      info: info({ category: "Conflict", kind: "free_form", country: "UA" }),
    });
    expect(matchesQuery(m, "kyiv grid")).toBe(true);
    expect(matchesQuery(m, "conflict ua")).toBe(true);
    expect(matchesQuery(m, "free form")).toBe(true);
    expect(matchesQuery(m, "kyiv bitcoin")).toBe(false);
    expect(matchesQuery(m, "  ")).toBe(true);
  });

  it("filters data and optimistic markets, the ones ending within a day and the mapped ones", () => {
    const data = market("1");
    const opt = market("2", { resolutionMode: RESOLUTION_MODE.optimistic });
    const later = market("3", { tradingClosesAt: NOW + 3 * 86_400 });
    const mapped = market("4", { latitude: 50.45, longitude: 30.52 });
    const all = [data, opt, later, mapped];
    const ids = (f: Parameters<typeof listMarkets>[2]) =>
      listMarkets(all, "", f, NOW).map((m) => m.marketId);
    expect(ids("optimistic")).toEqual(["2"]);
    expect(ids("data").sort()).toEqual(["1", "3", "4"]);
    expect(ids("ending").sort()).toEqual(["1", "2", "4"]);
    expect(ids("map")).toEqual(["4"]);
  });

  it("puts tradable markets first, the busiest first, and settled ones last", () => {
    const quiet = market("1", { tradingClosesAt: NOW + 600 });
    const busy = market("2", { info: info({ volume24h: 50_000_000n }) });
    const closed = market("3", { tradingClosesAt: NOW - 60 });
    const done = market("4", { status: MARKET_STATUS.RESOLVED, tradingClosesAt: NOW - 600 });
    expect(listMarkets([done, closed, quiet, busy], "", "all", NOW).map((m) => m.marketId)).toEqual(
      ["2", "1", "3", "4"],
    );
  });

  it("narrows the map filter to markets closing within an hour in the view", () => {
    const kyiv = { latitude: 50.45, longitude: 30.52 };
    const soon = market("1", { ...kyiv, tradingClosesAt: NOW + 1_800 });
    const later = market("2", { ...kyiv, tradingClosesAt: NOW + 7_200 });
    const away = market("3", { latitude: -33.9, longitude: 151.2, tradingClosesAt: NOW + 600 });
    const europe: [number, number, number, number] = [-10, 35, 40, 70];
    const ids = (b: [number, number, number, number] | null) =>
      listMarkets([soon, later, away], "", "map", NOW, "busy", b).map((m) => m.marketId);
    expect(ids(europe)).toEqual(["1"]);
    expect(ids(null).sort()).toEqual(["1", "2", "3"]);
    // A view across the antimeridian keeps Sydney.
    expect(inBounds(away, [150, -40, -170, -20])).toBe(true);
    expect(inBounds(soon, [150, -40, -170, -20])).toBe(false);
  });

  it("lists the markets near the viewer, nearest first", () => {
    const berlin = market("1", { latitude: 52.52, longitude: 13.4 });
    const hamburg = market("2", { latitude: 53.55, longitude: 9.99 });
    const tokyo = market("3", { latitude: 35.68, longitude: 139.69 });
    const nowhere = market("4");
    expect(
      nearMe([tokyo, hamburg, nowhere, berlin], { latitude: 52.4, longitude: 13.0 }).map(
        (m) => m.marketId,
      ),
    ).toEqual(["1", "2"]);
  });

  it("writes the time left compactly", () => {
    expect(timeLeft(NOW + 14 * 3_600 + 22 * 60, NOW)).toBe("14h 22m");
    expect(timeLeft(NOW + 86_400 + 13 * 3_600, NOW)).toBe("1d 13h");
    expect(timeLeft(NOW + 45 * 60, NOW)).toBe("45m");
    expect(timeLeft(NOW - 1, NOW)).toBeNull();
  });

  it("measures a move against the price a day ago, or an even start without one", () => {
    expect(chanceMove([6_200, 3_800], [5_000, 5_000])).toBe(1_200);
    expect(chanceMove([7_000, 3_000], null)).toBe(2_000);
    expect(chanceMove([2_500, 2_500, 5_000], [3_333, 3_333, 3_334])).toBe(1_666);
  });

  it("ranks movers by their 24 hour move and hot markets by 6 hour volume, skipping thin pools", () => {
    const pool = 50_000_000n;
    // q of 3 to 1 gives 90 % Yes (q squared over the sum of squares).
    const mover = market("1", {
      poolAmount: pool,
      q: [3_000_000n, 1_000_000n],
      info: info({ volume24h: 1n, prices24h: [5_000, 5_000] }),
    });
    const calm = market("2", {
      poolAmount: pool,
      info: info({ volume24h: 1n, prices24h: [5_000, 5_000] }),
    });
    const thin = market("3", {
      q: [3_000_000n, 1_000_000n],
      info: info({ volume24h: 1n, prices24h: [5_000, 5_000] }),
    });
    const hot = market("4", { poolAmount: pool, info: info({ volume6h: 9n, trades6h: 3 }) });
    const warm = market("5", { poolAmount: pool, info: info({ volume6h: 2n, trades6h: 8 }) });
    const all = [calm, thin, mover, hot, warm];
    expect(listMarkets(all, "", "all", NOW, "movers").map((m) => m.marketId)).toEqual(["1", "2"]);
    expect(listMarkets(all, "", "all", NOW, "hot").map((m) => m.marketId)).toEqual(["4", "5"]);
  });
});
