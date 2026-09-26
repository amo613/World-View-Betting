import { describe, expect, it } from "vitest";
import { bigMoves, leads } from "./moved";

describe("moved before the news (spec 0019 AC-28)", () => {
  it("finds moves of ten points within an hour", () => {
    const ticks = [
      { t: 0, bps: 5_000 },
      { t: 600, bps: 5_400 },
      { t: 1_200, bps: 6_200 }, // +12 within the hour
      { t: 9_000, bps: 6_000 },
      { t: 20_000, bps: 5_500 }, // 5 points over three hours: no
    ];
    expect(bigMoves(ticks)).toEqual([{ at: 1_200, from: 5_000, to: 6_200 }]);
  });

  it("marks a move that came before any related headline", () => {
    const m = { at: 10_000, from: 5_000, to: 6_500 };
    expect(leads([m], [{ at: 13_600, headline: "Deal reached" }])).toEqual([
      { move: m, newsAt: 13_600, headline: "Deal reached", leadMinutes: 60 },
    ]);
    // News just before the move: the move followed the news.
    expect(
      leads(
        [m],
        [
          { at: 9_000, headline: "a" },
          { at: 13_600, headline: "b" },
        ],
      )[0]!.leadMinutes,
    ).toBeNull();
    // News ten minutes later is no lead.
    expect(leads([m], [{ at: 10_600, headline: "c" }])[0]!.leadMinutes).toBeNull();
    expect(leads([m], [])[0]!.newsAt).toBeNull();
  });
});
