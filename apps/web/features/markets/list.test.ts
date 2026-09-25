import { describe, expect, it } from "vitest";
import { MARKET_STATUS, RESOLUTION_MODE } from "@gev/domain/program";
import type { MarketView } from "@/features/trade/types";
import { listMarkets, matchesQuery, timeLeft } from "./list";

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
  volume24h: 0n,
  traders: 0,
  spark: [],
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

  it("writes the time left compactly", () => {
    expect(timeLeft(NOW + 14 * 3_600 + 22 * 60, NOW)).toBe("14h 22m");
    expect(timeLeft(NOW + 86_400 + 13 * 3_600, NOW)).toBe("1d 13h");
    expect(timeLeft(NOW + 45 * 60, NOW)).toBe("45m");
    expect(timeLeft(NOW - 1, NOW)).toBeNull();
  });
});
