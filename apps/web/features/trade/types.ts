// The market shape the trading UI renders. Amounts are e6 base units as bigint
// (the server maps the mirror rows to this). Every market is a parimutuel pool
// (spec 0018): `q` holds each outcome's shares (the seed's included), the pot is
// `poolAmount + bonusAmount`, and a position holds per outcome shares and cost basis.
import type { Settlement } from "@gev/domain/pool";

export interface PositionView {
  outcome: number;
  shares: bigint;
  costBasis: bigint;
}

export interface MarketView {
  marketId: string;
  title: string;
  subtitle?: string;
  /** 0 Open, 1 Suspended, 2 Closed, 3 Resolved, 4 Void (constants.rs). */
  status: number;
  /** Market.hold_kind: 0 none, 1 early halt, 2 admin hold (spec 0018 AC-6). */
  holdKind: number;
  /** 0 direct (the data resolves it), 1 optimistic (a proposal, spec 0017). */
  resolutionMode: number;
  /** Market.winning_outcome; undefined while unresolved (255 sentinel, WINNER_NONE). */
  winningOutcome?: number;
  /** length 2..8 (Market.outcome_count). */
  outcomeLabels: string[];
  /** Market.q[0..outcomeCount]: every outcome's shares, the seed's included. */
  q: bigint[];
  /** The chance pushed by the realtime odds channel (spec 0012), shown ahead of the next refetch. */
  livePricesBps?: number[];
  poolAmount: bigint;
  bonusAmount: bigint;
  /** The platform's start share per outcome (Market.seed_shares). */
  seedShares: bigint;
  costBasisTotal: bigint;
  /** The fixed settlement once the market is final (every claim follows from it). */
  settlement?: Settlement;
  resolveAt: number;
  /** Unix seconds (Market.opened_ts, Market.trading_closes_at); 0 = unknown. */
  openedTs: number;
  tradingClosesAt: number;
  /** Map location in degrees; undefined when unset, so a clicked event can link
   * markets by proximity (spec 0005 AC-5). */
  latitude?: number;
  longitude?: number;
  /** This wallet's per outcome positions; sparse (only outcomes ever traded). */
  positions: PositionView[];
  /** What the list and the market popup show beside the pool (lib/markets.ts). */
  info?: MarketInfo;
}

/** A live proposal of an optimistic market (spec 0017), as cards and pins show it. */
export interface LiveProposal {
  status: "in_challenge" | "disputed";
  outcome: number;
  /** Unix seconds; 0 when unknown. */
  challengeEndsAt: number;
}

export interface MarketInfo {
  category: string | null;
  /** The template or event kind (price, hazard, free_form, truth_posts…). */
  kind: string | null;
  /** ISO2 of `markets.country`. */
  country: string | null;
  isAi: boolean;
  /** The creator's wallet when they keep a public profile (spec 0019 AC-15). */
  creator: string | null;
  /** e6 traded in the last 24 hours. */
  volume24h: bigint;
  /** Distinct wallets that ever traded it. */
  traders: number;
  /** Outcome 0's chance in bps, one point per hour of the last 24 hours with a trade. */
  spark: number[];
  /** Every outcome's chance (bps) after the last trade at least 1 hour and 24 hours
   * ago; null when the market had no trade that early (it then started even). */
  prices1h: number[] | null;
  prices24h: number[] | null;
  /** e6 traded and trades made in the last 6 hours. */
  volume6h: bigint;
  trades6h: number;
  proposal: LiveProposal | null;
}

export const outcomeCount = (m: MarketView): number => m.outcomeLabels.length;

export const positionFor = (m: MarketView, outcome: number): PositionView | undefined =>
  m.positions.find((p) => p.outcome === outcome);

export interface TradeIntent {
  marketId: string;
  side: "buy" | "sell";
  outcome: number;
  /** buy: amount in e6; sell: shares in e6. */
  amount: bigint;
  minOut: bigint;
}
