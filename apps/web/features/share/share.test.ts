import { describe, expect, it } from "vitest";
import { MARKET_STATUS, RESOLUTION_MODE } from "@gev/domain/program";
import type { MarketView } from "@/features/trade/types";
import { postText, winOf, xIntent } from "./share";

const market = (over: Partial<MarketView> = {}): MarketView => ({
  marketId: "9",
  title: "Will BTC trade above $90,000?",
  status: MARKET_STATUS.RESOLVED,
  holdKind: 0,
  resolutionMode: RESOLUTION_MODE.direct,
  outcomeLabels: ["Yes", "No"],
  q: [1n, 1n],
  poolAmount: 0n,
  bonusAmount: 0n,
  seedShares: 0n,
  costBasisTotal: 0n,
  resolveAt: 0,
  openedTs: 0,
  tradingClosesAt: 0,
  winningOutcome: 0,
  positions: [],
  ...over,
});

describe("share a win (spec 0019 AC-17)", () => {
  it("reads a claimed win from its claim", () => {
    const w = winOf(market(), { payout: 24_000_000n, costBasis: 10_000_000n });
    expect(w).toMatchObject({ outcome: "Yes", payout: 24_000_000n, multiple: 2.4, claimed: true });
  });

  it("shows nothing for a loss, an open market or a wallet without the winner", () => {
    expect(winOf(market(), { payout: 5n, costBasis: 10n })).toBeNull();
    expect(winOf(market({ status: MARKET_STATUS.OPEN }), null)).toBeNull();
    expect(
      winOf(market({ positions: [{ outcome: 1, shares: 5n, costBasis: 5n }] }), null),
    ).toBeNull();
  });

  it("writes the post and the X link", () => {
    const w = winOf(market(), { payout: 24_000_000n, costBasis: 10_000_000n })!;
    expect(postText(w)).toContain('"Will BTC trade above $90,000?" resolved Yes (2.4x)');
    const link = xIntent(w, "https://gev.example/share/9/abc");
    expect(link.startsWith("https://x.com/intent/post?text=")).toBe(true);
    expect(link).toContain(encodeURIComponent("https://gev.example/share/9/abc"));
  });
});
