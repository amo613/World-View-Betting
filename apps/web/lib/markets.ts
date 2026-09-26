// Markets for the trade UI from the mirror rows (spec 0016 AC-1: one database
// round trip, no chain client), with what the list and the popup show beside the
// pool: category, country, 24 hour volume, traders, an hourly chance line and a
// live proposal. The engine sweep and the submit path keep
// `markets` and `market_outcomes` current (later slot wins); with a wallet, the
// wallet's `positions` snapshot rows ride along so Sell and Portfolio show real
// holdings. A market whose outcome rows are not written yet (a brand new market
// the sweep has not reached) is left out rather than rendered with no pool.
import { sql } from "drizzle-orm";
import { HOLD_KIND, MARKET_STATUS, RESOLUTION_MODE } from "@gev/domain/program";
import { getDb } from "./db";
import type { LiveProposal, MarketView, PositionView } from "@/features/trade/types";

const STATUS: Record<string, number> = {
  open: MARKET_STATUS.OPEN,
  suspended: MARKET_STATUS.SUSPENDED,
  closed: MARKET_STATUS.CLOSED,
  resolved: MARKET_STATUS.RESOLVED,
  voided: MARKET_STATUS.VOID,
};

const HOLD: Record<string, number> = { early_halt: HOLD_KIND.earlyHalt, admin: HOLD_KIND.admin };

interface OutcomeJson {
  i: number;
  label: string;
  q: string | null;
}
interface PositionJson {
  i: number;
  shares: string | null;
  costBasis: string | null;
}
interface MarketRow {
  market_id: string;
  question: string;
  status: string;
  winning_outcome_index: number | null;
  outcome_count: number;
  hold_kind: string | null;
  resolution_mode: string | null;
  pool_amount: string;
  bonus_amount: string;
  seed_shares: string | null;
  cost_basis_total: string;
  payout_mode: number | null;
  win_pot: string | null;
  win_divisor: string | null;
  refund_pot: string | null;
  refund_divisor: string | null;
  seed_due: string | null;
  resolve_at: string | number | null;
  opened_at: string | number | null;
  trading_closes_at: string | number | null;
  latitude: string | null;
  longitude: string | null;
  outcomes: OutcomeJson[] | null;
  positions: PositionJson[] | null;
  category: string | null;
  kind: string | null;
  country: string | null;
  is_ai: boolean | null;
  creator: string | null;
  volume_24h: string | null;
  traders: number | null;
  spark: (number | null)[] | null;
  prices_1h: number[] | null;
  prices_24h: number[] | null;
  volume_6h: string | null;
  trades_6h: number | null;
  proposal: { status: string; outcome: number; endsAt: string | number | null } | null;
}

/** The live proposal row as cards show it; any other status is not live. */
export function liveProposal(p: MarketRow["proposal"]): LiveProposal | null {
  if (!p || (p.status !== "in_challenge" && p.status !== "disputed")) return null;
  return { status: p.status, outcome: p.outcome, challengeEndsAt: Number(p.endsAt ?? 0) };
}

const big = (v: string | null | undefined): bigint => BigInt(v ?? "0");
const numOrUndef = (v: string | null): number | undefined => (v === null ? undefined : Number(v));

function toView(r: MarketRow): MarketView | null {
  const outcomes = (r.outcomes ?? []).slice().sort((a, b) => a.i - b.i);
  if (
    outcomes.length !== r.outcome_count ||
    outcomes.some((o) => o.q === null) ||
    r.seed_shares === null
  )
    return null;
  const positions: PositionView[] = (r.positions ?? [])
    .map((p) => ({ outcome: p.i, shares: big(p.shares), costBasis: big(p.costBasis) }))
    .filter((p) => p.shares > 0n || p.costBasis > 0n)
    .sort((a, b) => a.outcome - b.outcome);
  return {
    marketId: r.market_id,
    title: r.question || `Market #${r.market_id}`,
    status: STATUS[r.status] ?? MARKET_STATUS.OPEN,
    holdKind: HOLD[r.hold_kind ?? ""] ?? HOLD_KIND.none,
    resolutionMode:
      r.resolution_mode === "optimistic" ? RESOLUTION_MODE.optimistic : RESOLUTION_MODE.direct,
    winningOutcome: r.winning_outcome_index ?? undefined,
    outcomeLabels: outcomes.map((o) => o.label),
    q: outcomes.map((o) => big(o.q)),
    poolAmount: big(r.pool_amount),
    bonusAmount: big(r.bonus_amount),
    seedShares: big(r.seed_shares),
    costBasisTotal: big(r.cost_basis_total),
    settlement:
      r.payout_mode === null
        ? undefined
        : {
            payoutMode: r.payout_mode,
            winPot: big(r.win_pot),
            winDivisor: big(r.win_divisor),
            refundPot: big(r.refund_pot),
            refundDivisor: big(r.refund_divisor),
            seedDue: big(r.seed_due),
          },
    resolveAt: Number(r.resolve_at ?? 0),
    openedTs: Number(r.opened_at ?? 0),
    tradingClosesAt: Number(r.trading_closes_at ?? 0),
    latitude: numOrUndef(r.latitude),
    longitude: numOrUndef(r.longitude),
    positions,
    info: {
      category: r.category,
      kind: r.kind,
      country: r.country,
      isAi: r.is_ai === true,
      creator: r.creator,
      volume24h: big(r.volume_24h),
      traders: r.traders ?? 0,
      spark: (r.spark ?? []).filter((v): v is number => typeof v === "number"),
      prices1h: r.prices_1h,
      prices24h: r.prices_24h,
      volume6h: big(r.volume_6h),
      trades6h: r.trades_6h ?? 0,
      proposal: liveProposal(r.proposal),
    },
  };
}

export interface MarketFilters {
  /** ISO2 of `markets.country` (spec 0016 AC-14b). */
  country?: string;
  /** `markets.instrument_id` for price markets (spec 0016 market sources). */
  instrumentId?: string;
  /** One market by its chain id (the share page, spec 0019 AC-17). */
  marketId?: string;
}

/** Every mirrored on chain market, newest first, with `wallet`'s positions when
 * given, optionally narrowed to a country or an instrument. */
export async function listMarkets(
  wallet?: string,
  filters: MarketFilters = {},
): Promise<MarketView[]> {
  const w = wallet ?? "";
  const country = filters.country?.toUpperCase() ?? null;
  const instrumentId =
    filters.instrumentId && /^\d+$/.test(filters.instrumentId) ? filters.instrumentId : null;
  const marketId = filters.marketId && /^\d+$/.test(filters.marketId) ? filters.marketId : null;
  const rows = (
    await getDb().execute(sql`
      select m.market_id::text as market_id, m.question, m.status::text as status, m.winning_outcome_index, m.outcome_count,
             m.hold_kind::text as hold_kind, m.resolution_mode::text as resolution_mode,
             m.pool_amount::text as pool_amount, m.bonus_amount::text as bonus_amount, m.seed_shares::text as seed_shares,
             m.cost_basis_total::text as cost_basis_total, m.payout_mode, m.win_pot::text as win_pot,
             m.win_divisor::text as win_divisor, m.refund_pot::text as refund_pot, m.refund_divisor::text as refund_divisor,
             m.seed_due::text as seed_due,
             extract(epoch from m.resolve_at)::bigint as resolve_at, extract(epoch from m.opened_at)::bigint as opened_at,
             extract(epoch from m.trading_closes_at)::bigint as trading_closes_at, m.latitude::text as latitude, m.longitude::text as longitude,
             (select json_agg(json_build_object('i', o.outcome_index, 'label', o.label, 'q', o.shares_out::text))
                from market_outcomes o where o.market_id = m.id) as outcomes,
             (select json_agg(json_build_object('i', p.outcome_index, 'shares', p.shares::text, 'costBasis', p.cost_basis::text))
                from positions p where p.market_id = m.id and p.wallet_pubkey = ${w}) as positions,
             m.category, m.kind::text as kind, m.country, m.is_ai,
             (select u.wallet_pubkey from users u where u.wallet_pubkey = m.creator_pubkey and u.public_profile limit 1) as creator,
             (select coalesce(sum(t.cost), 0)::text from trades t
                where t.market_id = m.id and t.created_at > now() - interval '24 hours') as volume_24h,
             (select count(distinct t.wallet_pubkey)::int from trades t where t.market_id = m.id) as traders,
             (select json_agg(x.p order by x.h) from (
                select date_trunc('hour', t.created_at) as h,
                       (array_agg((t.prices_after->>0)::int order by t.created_at desc))[1] as p
                from trades t where t.market_id = m.id and t.created_at > now() - interval '24 hours' group by 1) x) as spark,
             (select t.prices_after from trades t where t.market_id = m.id
                and t.created_at <= now() - interval '1 hour' order by t.created_at desc limit 1) as prices_1h,
             (select t.prices_after from trades t where t.market_id = m.id
                and t.created_at <= now() - interval '24 hours' order by t.created_at desc limit 1) as prices_24h,
             (select coalesce(sum(t.cost), 0)::text from trades t
                where t.market_id = m.id and t.created_at > now() - interval '6 hours') as volume_6h,
             (select count(*)::int from trades t
                where t.market_id = m.id and t.created_at > now() - interval '6 hours') as trades_6h,
             (select json_build_object('status', pr.status::text, 'outcome', pr.outcome_index,
                                       'endsAt', extract(epoch from pr.challenge_ends_at)::bigint)
                from market_proposals pr where pr.market_id = m.id order by pr.round desc limit 1) as proposal
      from markets m
      where m.market_pubkey is not null and m.market_id is not null
        and (${country}::text is null or m.country = ${country})
        and (${instrumentId}::text is null or m.instrument_id = ${instrumentId}::bigint)
        and (${marketId}::text is null or m.market_id = ${marketId}::numeric)
      order by m.market_id desc`)
  ).rows as unknown as MarketRow[];
  const out: MarketView[] = [];
  for (const r of rows) {
    const v = toView(r);
    if (v) out.push(v);
  }
  return out;
}
