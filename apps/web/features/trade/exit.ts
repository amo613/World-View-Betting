// Conditional exits in the ticket (spec 0019 AC-32), pure: which way an order
// points (a trigger above today's chance takes profit, below it stops a loss), what
// the shares would pay were the chance exactly at the trigger (the other outcomes
// unchanged), and the minimum payout the order carries: that estimate less 10 %,
// so moves in the other outcomes do not block it.
import { EXIT_DIRECTION } from "@gev/domain/program";
import { BPS, isqrt, sellGross, totalFee } from "@gev/domain/pool";

export const MIN_TRIGGER_BPS = 100;
export const MAX_TRIGGER_BPS = 9_900;
/** The share of the estimated payout an order insists on. */
export const MIN_PAYOUT_SHARE_BPS = 9_000n;

export const exitDirection = (chanceNowBps: number, triggerBps: number): number =>
  triggerBps > chanceNowBps ? EXIT_DIRECTION.atOrAbove : EXIT_DIRECTION.atOrBelow;

export const validTrigger = (triggerBps: number): boolean =>
  Number.isInteger(triggerBps) && triggerBps >= MIN_TRIGGER_BPS && triggerBps <= MAX_TRIGGER_BPS;

/** The payout after the fee of selling `shares` of outcome `i` once its chance is
 * `triggerBps`, with the other outcomes as they are: q_i solves
 * q_i^2 / (q_i^2 + rest) = t. */
export function payoutAtChance(
  q: readonly bigint[],
  i: number,
  triggerBps: number,
  shares: bigint,
  feeBps: number,
): bigint {
  const rest = q.reduce((s, v, k) => (k === i ? s : s + v * v), 0n);
  const t = BigInt(triggerBps);
  const qi = isqrt((t * rest) / (BPS - t));
  if (shares <= 0n || shares > qi) return 0n;
  const at = q.map((v, k) => (k === i ? qi : v));
  const gross = sellGross(at, i, shares);
  return gross - totalFee(gross, feeBps);
}

export const minPayoutOf = (estimate: bigint): bigint => (estimate * MIN_PAYOUT_SHARE_BPS) / BPS;

/** An open exit order as the ticket lists it. */
export interface ExitOrderDto {
  outcome: number;
  direction: number;
  triggerBps: number;
  sharesE6: string;
  minPayoutE6: string;
  createdTs: number;
}
