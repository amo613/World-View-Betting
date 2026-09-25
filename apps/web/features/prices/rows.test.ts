import { describe, expect, it } from "vitest";
import { changePct, filterInstruments, formatChange, formatPrice, isStaleQuote } from "./rows";
import type { PriceRow } from "../../lib/prices";

const row = (symbol: string, name: string, kind: "stock" | "crypto"): PriceRow => ({
  instrumentId: symbol,
  symbol,
  name,
  kind,
  exchange: "X",
  lon: 0,
  lat: 0,
  price: 1,
  prevClose: 1,
  changePct: 0,
  source: null,
  sourcesAgreeing: null,
  observedAt: null,
});

describe("prices section helpers", () => {
  it("filters by kind and matches the query on symbol or name", () => {
    const rows = [
      row("NVDA", "NVIDIA", "stock"),
      row("bitcoin", "Bitcoin", "crypto"),
      row("AAPL", "Apple", "stock"),
    ];
    expect(filterInstruments(rows, "stock", "").map((r) => r.symbol)).toEqual(["NVDA", "AAPL"]);
    expect(filterInstruments(rows, "stock", "app").map((r) => r.symbol)).toEqual(["AAPL"]);
    expect(filterInstruments(rows, "crypto", "BIT").map((r) => r.symbol)).toEqual(["bitcoin"]);
    expect(filterInstruments(rows, "crypto", "nvda")).toEqual([]);
  });

  it("formats prices with more decimals the smaller they are", () => {
    expect(formatPrice(86_310.66)).toBe("86,310.66");
    expect(formatPrice(227.4)).toBe("227.40");
    expect(formatPrice(0.42134)).toBe("0.4213");
    expect(formatPrice(null)).toBe("—");
  });

  it("formats and computes the change versus the previous close", () => {
    expect(changePct(101, 100)).toBe(1);
    expect(changePct(99.2, 100)).toBe(-0.8);
    expect(changePct(5, 0)).toBeNull();
    expect(formatChange(1.24)).toBe("+1.24%");
    expect(formatChange(-0.8)).toBe("−0.80%");
    expect(formatChange(null)).toBe("—");
  });

  it("marks a quote stale after three feed intervals or with no time", () => {
    expect(isStaleQuote(null, 60, 1_000)).toBe(true);
    expect(isStaleQuote(1_000 - 170, 60, 1_000)).toBe(false);
    expect(isStaleQuote(1_000 - 200, 60, 1_000)).toBe(true);
  });
});
