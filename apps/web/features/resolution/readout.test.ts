import { describe, expect, it } from "vitest";
import {
  ago,
  bucketText,
  externalLine,
  formatValue,
  graceText,
  liveLine,
  resolvedLine,
  ruleLines,
  type Readout,
} from "./readout";

const base: Readout = {
  market: "7",
  mode: "direct",
  status: "open",
  kind: "price",
  source: { id: "quotes", name: "Price quotes", url: "https://finance.yahoo.com", fallback: null },
  metric: "price",
  query: "ethereum",
  unit: "$",
  rule: { kind: "threshold", comparator: ">", line: 2710 },
  tolerance: 13.55,
  live: { value: 2650.12, observed_at: 1_000, outcome: 1 },
  live_error: null,
  resolve_at: 5_000,
  grace_secs: 86_400,
  revision: null,
  resolved: null,
  void_reason: null,
  external: null,
  checked_at: 1_180,
};

describe("resolution readout (spec 0019 AC-9)", () => {
  it("writes values in the source's unit", () => {
    expect(formatValue(2650.12, "$")).toBe("$2,650.12");
    expect(formatValue(0.1234, "$")).toBe("$0.1234");
    expect(formatValue(18.9, "°C")).toBe("18.9 °C");
    expect(formatValue(29.5, "%")).toBe("29.5%");
    expect(formatValue(5.33, "Kp")).toBe("Kp 5.33");
    expect(formatValue(55, "detections")).toBe("55 detections");
    expect(formatValue(0, "category")).toBe("below hurricane");
  });

  it("states the line with the outcome labels", () => {
    expect(ruleLines(base, ["Yes", "No"])).toEqual([
      "Yes if the value is above $2,710.00, else No",
    ]);
  });

  it("states each bucket", () => {
    const r: Readout = {
      ...base,
      unit: "goals",
      rule: {
        kind: "buckets",
        buckets: [
          { lo: null, hi: 0 },
          { lo: 0, hi: null },
        ],
      },
    };
    expect(ruleLines(r, ["Away or draw", "Home"])).toEqual([
      "Away or draw: below 0 goals",
      "Home: 0 goals or more",
    ]);
    expect(bucketText({ lo: 10, hi: 50 }, "")).toBe("10 to under 50");
  });

  it("names the evidence sites of a judged market", () => {
    const r: Readout = {
      ...base,
      rule: {
        kind: "judgment",
        hints: ["vatican.va", "reuters.com"],
        window_start: 1,
        window_end: 2,
      },
    };
    expect(ruleLines(r, ["Yes", "No"])[0]).toContain("from vatican.va, reuters.com");
  });

  it("shows the live value and where it points, or why there is none", () => {
    expect(liveLine(base, ["Yes", "No"], 1_180)).toBe(
      "Now $2,650.12 (3 min ago) · No if it resolved now",
    );
    expect(liveLine({ ...base, live: null, live_error: "no data returned" }, [], 0)).toBe(
      "No live reading: no data returned",
    );
    expect(liveLine({ ...base, live: null }, [], 0)).toBeNull();
    expect(ago(0, 7_300)).toBe("2 h ago");
  });

  it("shows the deciding value after resolution", () => {
    const r: Readout = { ...base, live: null, resolved: { value: 2712.3, at: 9, outcome: 0 } };
    expect(resolvedLine(r, ["Yes", "No"], () => "Sep 26")).toBe("Decided $2,712.30 on Sep 26: Yes");
    expect(resolvedLine(base, ["Yes", "No"], () => "")).toBeNull();
  });

  it("labels an outside venue's price as a reference", () => {
    expect(externalLine(base)).toBeNull();
    expect(
      externalLine({
        ...base,
        external: {
          venue: "Polymarket",
          url: "https://polymarket.com/event/x",
          question: "Will Lula win?",
          yes_bps: 4_250,
          volume_24h: 1,
        },
      }),
    ).toBe("Polymarket: Yes 42.5% on “Will Lula win?”");
  });

  it("writes the grace compactly", () => {
    expect(graceText(86_400)).toBe("1 d");
    expect(graceText(600)).toBe("10 min");
    expect(graceText(7_200)).toBe("2 h");
  });
});
