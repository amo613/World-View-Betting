// The trade quote, exactly as programs/market/src/instructions/user.rs computes a
// buy or a sell on the pool (spec 0018 AC-1, AC-4): the fee off the gross, the net
// through the pool math of packages/domain/src/pricing/pool.ts (byte identical with
// the program's crates/pool, AC-12), the fee's pool part into the bonus. One
// function for the ticket preview, the build route's chain re-quote and the devnet
// acceptance script, so the number you see is the number the program checks.
import {
  MIN_TRADE,
  PoolError,
  buyShares,
  chanceBps,
  payoutPerShareE6,
  sellGross,
  totalFee,
} from "@gev/domain/pool";

export { minOutOf, TOLERANCE_BPS } from "@gev/domain/program";

const BPS = 10_000n;

/** The pool fields a quote needs (the Market account; the mirror carries the same values). */
export interface QuoteMarket {
  /** Every outcome's shares, the seed's included. */
  q: bigint[];
  poolAmount: bigint;
  bonusAmount: bigint;
}

/** The fee rates (Config.trading_fee_bps and fee_pool_bps). */
export interface FeeRates {
  tradingFeeBps: number;
  feePoolBps: number;
}

/** The seller's holding in the outcome (Position.shares and cost_basis). */
export interface Holding {
  shares: bigint;
  costBasis: bigint;
}

export type QuoteReason = "too_small" | "insufficient_shares" | "invalid";

export interface BuyQuote {
  kind: "buy";
  outcome: number;
  /** What the trader pays (e6, fee included), the fee, and what enters the pool. */
  amount: bigint;
  fee: bigint;
  net: bigint;
  shares: bigint;
  /** Average price per share, fee included, in bps of 1 tUSDC. */
  avgPriceBps: number;
  chanceBeforeBps: number;
  chanceAfterBps: number;
  /** What one share of this outcome pays if the market ended right after the trade (e6). */
  payoutPerShareAfterE6: bigint;
  ok: boolean;
  reason?: QuoteReason;
  /** The pool after the trade. */
  after: QuoteMarket;
}

export interface SellQuote {
  kind: "sell";
  outcome: number;
  shares: bigint;
  /** The pool's gross before the fee, the fee, and `payout`: what the trader receives. */
  gross: bigint;
  fee: bigint;
  payout: bigint;
  avgPriceBps: number;
  chanceBeforeBps: number;
  chanceAfterBps: number;
  ok: boolean;
  reason?: QuoteReason;
  after: QuoteMarket;
}

/** The chance of every outcome, `q_i^2 / sum q^2` in bps (spec 0018 AC-5). */
export const chanceOf = (m: Pick<QuoteMarket, "q">): number[] => chanceBps(m.q);

/** The pot a settlement would split now. */
export const potOf = (m: QuoteMarket): bigint => m.poolAmount + m.bonusAmount;

/** What one share of `outcome` pays if the market ended now (e6), exactly the formula
 * a winner is paid (spec 0018 AC-5, AC-7). */
export const payoutIfNowE6 = (m: QuoteMarket, outcome: number): bigint =>
  payoutPerShareE6(potOf(m), m.q[outcome] ?? 0n);

/** No user has bet against `outcome` yet: every other outcome holds only the seed. */
export const noCounterBet = (
  m: Pick<QuoteMarket, "q">,
  outcome: number,
  seedShares: bigint,
): boolean => m.q.every((qj, j) => j === outcome || qj <= seedShares);

const withOutcome = (q: bigint[], outcome: number, delta: bigint): bigint[] =>
  q.map((v, j) => (j === outcome ? v + delta : v));

/** A buy of `amount` (e6, fee included). Never throws: a bad outcome or a too small
 * amount comes back as `ok: false`. */
export function quoteBuy(
  m: QuoteMarket,
  outcome: number,
  amount: bigint,
  fees: FeeRates,
): BuyQuote {
  const chance = chanceOf(m);
  const fee = amount > 0n ? totalFee(amount, fees.tradingFeeBps) : 0n;
  const net = amount - fee;
  const base: BuyQuote = {
    kind: "buy",
    outcome,
    amount,
    fee,
    net,
    shares: 0n,
    avgPriceBps: 0,
    chanceBeforeBps: chance[outcome] ?? 0,
    chanceAfterBps: chance[outcome] ?? 0,
    payoutPerShareAfterE6: 0n,
    ok: false,
    after: m,
  };
  if (outcome < 0 || outcome >= m.q.length) return { ...base, reason: "invalid" };
  if (amount < MIN_TRADE) return { ...base, reason: "too_small" };
  let shares: bigint;
  try {
    shares = buyShares(m.q, outcome, net);
  } catch {
    return { ...base, reason: "invalid" };
  }
  if (shares <= 0n) return { ...base, reason: "too_small" };
  const poolPart = (fee * BigInt(fees.feePoolBps)) / BPS;
  const after: QuoteMarket = {
    q: withOutcome(m.q, outcome, shares),
    poolAmount: m.poolAmount + net,
    bonusAmount: m.bonusAmount + poolPart,
  };
  return {
    ...base,
    shares,
    avgPriceBps: Number((amount * BPS) / shares),
    chanceAfterBps: chanceOf(after)[outcome] ?? 0,
    payoutPerShareAfterE6: payoutIfNowE6(after, outcome),
    ok: true,
    after,
  };
}

/** A sell of `shares` from `held`; `payout` is net of the fee. */
export function quoteSell(
  m: QuoteMarket,
  outcome: number,
  shares: bigint,
  held: Holding,
  fees: FeeRates,
): SellQuote {
  const chance = chanceOf(m);
  const base: SellQuote = {
    kind: "sell",
    outcome,
    shares,
    gross: 0n,
    fee: 0n,
    payout: 0n,
    avgPriceBps: 0,
    chanceBeforeBps: chance[outcome] ?? 0,
    chanceAfterBps: chance[outcome] ?? 0,
    ok: false,
    after: m,
  };
  if (outcome < 0 || outcome >= m.q.length || shares <= 0n) return { ...base, reason: "invalid" };
  if (shares > held.shares) return { ...base, reason: "insufficient_shares" };
  // Like the buy: a pool that holds fewer shares than asked is no quote, never a throw.
  let gross: bigint;
  try {
    gross = sellGross(m.q, outcome, shares);
  } catch (e) {
    const short = e instanceof PoolError && e.code === "InsufficientShares";
    return { ...base, reason: short ? "insufficient_shares" : "invalid" };
  }
  if (gross < MIN_TRADE) return { ...base, reason: "too_small" };
  const fee = totalFee(gross, fees.tradingFeeBps);
  const payout = gross - fee;
  const poolPart = (fee * BigInt(fees.feePoolBps)) / BPS;
  const after: QuoteMarket = {
    q: withOutcome(m.q, outcome, -shares),
    poolAmount: m.poolAmount - gross,
    bonusAmount: m.bonusAmount + poolPart,
  };
  return {
    ...base,
    gross,
    fee,
    payout,
    avgPriceBps: Number((payout * BPS) / shares),
    chanceAfterBps: chanceOf(after)[outcome] ?? 0,
    ok: true,
    after,
  };
}

/** What a holding is worth if sold right now (the sale's payout, 0 below the minimum). */
export function sellValue(m: QuoteMarket, outcome: number, held: Holding, fees: FeeRates): bigint {
  if (held.shares <= 0n) return 0n;
  const q = quoteSell(m, outcome, held.shares, held, fees);
  return q.ok ? q.payout : 0n;
}

/** What a holding pays if its outcome wins and the market ended now (e6): the
 * winner's formula `floor(shares * pot / q_i)` (spec 0018 AC-7, before any share of
 * a capped seed's excess). */
export const payoutIfWinsE6 = (m: QuoteMarket, outcome: number, shares: bigint): bigint => {
  const qi = m.q[outcome] ?? 0n;
  return qi === 0n ? 0n : (shares * potOf(m)) / qi;
};
