// A win to share (spec 0019 AC-17): a resolved market where the wallet held the
// winning outcome. A claimed win reads its exact payout and cost basis from the
// claim; an unclaimed one what it will claim (the domain's claimable rule). Pure.
import { claimable } from "@gev/domain/portfolio";
import { MARKET_STATUS } from "@gev/domain/program";
import type { MarketView } from "@/features/trade/types";

export interface Win {
  marketId: string;
  question: string;
  outcome: string;
  /** e6 */
  payout: bigint;
  /** e6 */
  cost: bigint;
  /** Payout over cost, e.g. 2.4 for "2.4x"; null without a cost. */
  multiple: number | null;
  claimed: boolean;
}

export function winOf(
  m: MarketView,
  claim: { payout: bigint; costBasis: bigint } | null,
): Win | null {
  if (m.status !== MARKET_STATUS.RESOLVED || m.winningOutcome === undefined) return null;
  const outcome = m.outcomeLabels[m.winningOutcome] ?? `Outcome ${m.winningOutcome + 1}`;
  const held = m.positions.some((p) => p.outcome === m.winningOutcome && p.shares > 0n);
  let payout: bigint;
  let cost: bigint;
  if (claim && claim.payout > 0n) {
    payout = claim.payout;
    cost = claim.costBasis;
  } else if (held) {
    payout = claimable(m.status, m.winningOutcome, m.settlement, m.positions);
    cost = m.positions.reduce((a, p) => a + p.costBasis, 0n);
  } else return null;
  if (payout <= cost) return null;
  return {
    marketId: m.marketId,
    question: m.title,
    outcome,
    payout,
    cost,
    multiple: cost > 0n ? Math.round((Number(payout) / Number(cost)) * 10) / 10 : null,
    claimed: !!claim && claim.payout > 0n,
  };
}

/** The post text for X. */
export function postText(w: Win): string {
  const x = w.multiple !== null ? ` (${w.multiple}x)` : "";
  return `I called it: "${w.question}" resolved ${w.outcome}${x} on God's Eye View, the prediction market on a live world map.`;
}

/** The X compose link for a share page. */
export const xIntent = (w: Win, url: string): string =>
  `https://x.com/intent/post?text=${encodeURIComponent(postText(w))}&url=${encodeURIComponent(url)}`;
