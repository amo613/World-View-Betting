// Parimutuel pool money math (spec 0018), the TypeScript mirror of `crates/pool`
// (the Rust source of truth the program and the engine share). Same formulas, same
// integer rounding, every rounding in the pool's favor; `pool.test.ts` holds both to
// `tests/vectors/pool.json`. Amounts and shares are tUSDC base units (1e6 = 1).

export const MAX_OUTCOMES = 8;
export const MAX_Q = 1_000_000_000_000_000n;
export const MIN_TRADE = 10_000n;
export const BPS = 10_000n;
export const E6 = 1_000_000n;
export const PAYOUT_WINNERS = 1;
export const PAYOUT_REFUNDS = 2;

export type PoolErrorCode = "BadOutcome" | "TooLarge" | "InsufficientShares";

export class PoolError extends Error {
  constructor(readonly code: PoolErrorCode) {
    super(code);
    this.name = "PoolError";
  }
}

/** Floor square root, Newton from above (the Rust `isqrt`). */
export const isqrt = (n: bigint): bigint => {
  if (n < 0n) throw new RangeError("isqrt of a negative number");
  if (n < 2n) return n;
  const bits = n.toString(2).length;
  let x = 1n << BigInt(Math.ceil(bits / 2));
  for (;;) {
    const y = (x + n / x) >> 1n;
    if (y >= x) return x;
    x = y;
  }
};

export const sumSq = (q: readonly bigint[]): bigint => {
  let s = 0n;
  for (const v of q) {
    if (v > MAX_Q) throw new PoolError("TooLarge");
    s += v * v;
  }
  return s;
};

/** The pool value `C(q)` rounded down. */
export const floorC = (q: readonly bigint[]): bigint => isqrt(sumSq(q));

/** The pool value `C(q)` rounded up (0 for an empty pool). */
export const ceilC = (q: readonly bigint[]): bigint => {
  const s = sumSq(q);
  return s === 0n ? 0n : isqrt(s - 1n) + 1n;
};

/** Shares a buy of outcome `i` with net money `m` receives (0 when too small). */
export const buyShares = (q: readonly bigint[], i: number, m: bigint): bigint => {
  if (i < 0 || i >= q.length) throw new PoolError("BadOutcome");
  if (m > MAX_Q) throw new PoolError("TooLarge");
  const total = sumSq(q);
  const qi = q[i] ?? 0n;
  const rest = total - qi * qi;
  const target = isqrt(total) + m;
  const t2 = target * target;
  if (t2 <= rest) return 0n;
  const root = isqrt(t2 - rest);
  if (root <= qi) return 0n;
  const x = root - qi;
  if (qi + x > MAX_Q) throw new PoolError("TooLarge");
  return x;
};

/** Gross money a sale of `x` shares of outcome `i` returns, never below 0. */
export const sellGross = (q: readonly bigint[], i: number, x: bigint): bigint => {
  if (i < 0 || i >= q.length) throw new PoolError("BadOutcome");
  const qi = q[i] ?? 0n;
  if (x > qi) throw new PoolError("InsufficientShares");
  const before = floorC(q);
  const after = ceilC(q.map((v, k) => (k === i ? v - x : v)));
  return before > after ? before - after : 0n;
};

/** Chance of each outcome in basis points, `floor(q_i^2 * 10000 / sum q^2)`. */
export const chanceBps = (q: readonly bigint[]): number[] => {
  const total = sumSq(q);
  return q.map((v) => (total === 0n ? 0 : Number((v * v * BPS) / total)));
};

export const totalFee = (gross: bigint, feeBps: number): bigint => (gross * BigInt(feeBps)) / BPS;

export interface FeeSplit {
  platform: bigint;
  pool: bigint;
  creator: bigint;
}

export const splitFee = (
  fee: bigint,
  poolBps: number,
  creatorBps: number,
  creatorEligible: boolean,
): FeeSplit => {
  const pool = (fee * BigInt(poolBps)) / BPS;
  const creator = creatorEligible ? (fee * BigInt(creatorBps)) / BPS : 0n;
  return { platform: fee - pool - creator, pool, creator };
};

/** The platform part fills the seed reserve up to its target; the rest goes to the treasury. */
export const routePlatform = (platform: bigint, reserveBalance: bigint, reserveTarget: bigint) => {
  const room = reserveTarget > reserveBalance ? reserveTarget - reserveBalance : 0n;
  const toReserve = platform < room ? platform : room;
  return { toReserve, toTreasury: platform - toReserve };
};

export const costBasisRemoved = (costBasis: bigint, held: bigint, sold: bigint): bigint =>
  held === 0n ? 0n : (costBasis * sold) / held;

export interface Settlement {
  payoutMode: number;
  winPot: bigint;
  winDivisor: bigint;
  refundPot: bigint;
  refundDivisor: bigint;
  seedDue: bigint;
}

const empty = (payoutMode: number, seedDue: bigint): Settlement => ({
  payoutMode,
  winPot: 0n,
  winDivisor: 0n,
  refundPot: 0n,
  refundDivisor: 0n,
  seedDue,
});

const min = (a: bigint, b: bigint) => (a < b ? a : b);

/** Settle a resolved pool (spec 0018 AC-7); see `crates/pool` `settle_winner`. */
export const settleWinner = (
  pot: bigint,
  qW: bigint,
  seed: bigint,
  seedCost: bigint,
  costBasisTotal: bigint,
): Settlement => {
  const usersOnWinner = qW > seed ? qW - seed : 0n;
  if (usersOnWinner === 0n) {
    if (costBasisTotal === 0n) return empty(PAYOUT_REFUNDS, pot);
    const seedDue = min(pot, seedCost);
    return {
      ...empty(PAYOUT_REFUNDS, seedDue),
      refundPot: pot - seedDue,
      refundDivisor: costBasisTotal,
    };
  }
  const natural = (pot * seed) / qW;
  const capped = min(natural, seedCost);
  if (costBasisTotal === 0n)
    return { ...empty(PAYOUT_WINNERS, natural), winPot: pot, winDivisor: qW };
  return {
    payoutMode: PAYOUT_WINNERS,
    winPot: pot,
    winDivisor: qW,
    refundPot: natural - capped,
    refundDivisor: costBasisTotal,
    seedDue: capped,
  };
};

/** Settle a voided pool (spec 0018 AC-8); see `crates/pool` `settle_void`. */
export const settleVoid = (
  pot: bigint,
  seed: bigint,
  seedCost: bigint,
  costBasisTotal: bigint,
): Settlement => {
  if (costBasisTotal === 0n) return empty(PAYOUT_REFUNDS, pot);
  const usersPot = pot > seed ? pot - seed : 0n;
  if (usersPot >= costBasisTotal) {
    const leftover = usersPot - costBasisTotal;
    const seedExtra = min(leftover, seedCost > seed ? seedCost - seed : 0n);
    const extra = leftover - seedExtra;
    return {
      ...empty(PAYOUT_REFUNDS, pot - usersPot + seedExtra),
      refundPot: costBasisTotal + extra,
      refundDivisor: costBasisTotal,
    };
  }
  return {
    ...empty(PAYOUT_REFUNDS, pot - usersPot),
    refundPot: usersPot,
    refundDivisor: costBasisTotal,
  };
};

/** What one position receives from a settled pool. */
export const claimAmount = (s: Settlement, winningShares: bigint, costBasis: bigint): bigint => {
  let due = 0n;
  if (s.payoutMode === PAYOUT_WINNERS && s.winDivisor > 0n)
    due += (winningShares * s.winPot) / s.winDivisor;
  if (s.refundDivisor > 0n) due += (costBasis * s.refundPot) / s.refundDivisor;
  return due;
};

/** Bond for a proposal and its dispute (spec 0017 AC-13). */
export const bondForPot = (proposalBond: bigint, bondPotBps: number, pot: bigint): bigint => {
  const scaled = (pot * BigInt(bondPotBps)) / BPS;
  return proposalBond > scaled ? proposalBond : scaled;
};

/** What the seed reserve must hold before another market opens (spec 0018 AC-10: the
 * draft gate and the admin warning); see `crates/pool` `reserve_needed`. */
export const reserveNeeded = (
  seedCost: bigint,
  pendingPots: readonly bigint[],
  proposalBond: bigint,
  bondPotBps: number,
  newIsOptimistic: boolean,
): bigint =>
  seedCost +
  pendingPots.reduce((a, p) => a + bondForPot(proposalBond, bondPotBps, p), 0n) +
  (newIsOptimistic ? bondForPot(proposalBond, bondPotBps, seedCost) : 0n);

/** Bond payout after a decided dispute (spec 0017 AC-17). */
export const splitBonds = (rightBond: bigint, wrongBond: bigint) => {
  const half = wrongBond / 2n;
  return { toRight: rightBond + half, toReserve: wrongBond - half };
};

/** Display: what one winning share pays if the market ended now, in base units per share. */
export const payoutPerShareE6 = (pot: bigint, qi: bigint): bigint =>
  qi === 0n ? 0n : (pot * E6) / qi;
