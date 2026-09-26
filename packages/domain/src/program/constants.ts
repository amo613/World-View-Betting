// Program constants for client components (no @anchor-lang/core import here, so
// React client bundles stay lean). The IDL and its TS type come from
// `anchor build` (copied by `npm run program:sync-idl`).
import idl from "./market.json" with { type: "json" };

export const MARKET_IDL = idl;
export const MARKET_PROGRAM_ADDRESS: string = (idl as { address: string }).address;

/** Market.status (constants.rs). */
export const MARKET_STATUS = { OPEN: 0, SUSPENDED: 1, CLOSED: 2, RESOLVED: 3, VOID: 4 } as const;
/** Why trading is halted (spec 0018 AC-6): an early halt still resolves at resolve_at;
 * only an admin hold pauses the resolution ladder. */
export const HOLD_KIND = { none: 0, earlyHalt: 1, admin: 2 } as const;
/** Market.resolution_mode (spec 0017 AC-2). */
export const RESOLUTION_MODE = { direct: 0, optimistic: 1 } as const;
/** MarketResolved.path: how the market was resolved. */
export const RESOLUTION_PATH = { direct: 0, optimistic: 1, admin: 2 } as const;
/** Market.payout_mode once finalized. */
export const PAYOUT_MODE = { unsettled: 0, winners: 1, refunds: 2 } as const;
/** Market.winning_outcome sentinel while unresolved. */
export const WINNER_NONE = 255;
/** Void reason codes, must match programs/market/src/constants.rs exactly.
 * 1 non-resolvable (retries exhausted), 2 ambiguous, 3 admin (takedown),
 * 4 timeout (permissionless force_void), 5 feed gap (source offline),
 * 6 event cancelled (spec 0017 AC-3), 7 dispute timeout (spec 0017 AC-18). */
export const VOID_REASON = {
  nonResolvable: 1,
  ambiguous: 2,
  admin: 3,
  timeout: 4,
  feedGap: 5,
  eventCancelled: 6,
  disputeTimeout: 7,
} as const;
/** Proposal.status while the proposal account lives (spec 0017). */
export const PROPOSAL_STATUS = { inChallenge: 1, disputed: 2 } as const;
/** decide_dispute decisions (spec 0017 AC-17). */
export const DECISION = { upheld: 1, overturned: 2, rejected: 3, void: 4 } as const;
/** When an exit order sells (spec 0019 AC-32): at or above its trigger (take
 * profit), or at or below it (stop loss). */
export const EXIT_DIRECTION = { atOrAbove: 0, atOrBelow: 1 } as const;
/** Least remaining cost basis a position needs to dispute: 1 tUSDC (spec 0017 AC-14). */
export const DISPUTE_MIN_STAKE = 1_000_000n;

export const USD = 1_000_000n;
export const fromE6 = (v: bigint | number | string): number => Number(v) / 1_000_000;
/** The slippage a ticket accepts between its quote and the program's check (1 %). */
export const TOLERANCE_BPS = 100n;

/** The least output accepted for a quoted output: the quote minus the tolerance. */
export const minOutOf = (quoted: bigint): bigint => (quoted * (10_000n - TOLERANCE_BPS)) / 10_000n;

export const toE6 = (usd: number): bigint => {
  const e6 = Math.round(usd * 1_000_000);
  // A non finite or out of range amount (someone types 1e303) is no amount, never a crash.
  return Number.isSafeInteger(e6) ? BigInt(e6) : 0n;
};

/** The trading fee and its split (spec 0018 AC-4): 150 bps of every buy and sell,
 * 50 % platform, 25 % pool bonus, 25 % creator. The ticket previews with these;
 * the chain Config holds the values the program uses. */
export const TRADING_FEE_BPS = 150;
export const FEE_PLATFORM_BPS = 5_000;
export const FEE_POOL_BPS = 2_500;
export const FEE_CREATOR_BPS = 2_500;

/** The Config the deploy writes (specs 0018 and 0017). Devnet runs may shorten the
 * challenge window and the dispute timeout through update_config. */
export const POOL_CONFIG = {
  tradingFeeBps: TRADING_FEE_BPS,
  feePlatformBps: FEE_PLATFORM_BPS,
  feePoolBps: FEE_POOL_BPS,
  feeCreatorBps: FEE_CREATOR_BPS,
  seedSharesPerOutcome: 10n * USD, // s = 10 shares per outcome
  seedMin: 1n * USD,
  seedMax: 100n * USD,
  reserveTarget: 500n * USD,
  proposalBond: 10n * USD,
  bondPotBps: 100, // 1 % of the pot
  maxStalenessSecs: 3_600,
  forceVoidTimeoutSecs: 7 * 24 * 3_600,
  challengeWindowSecs: 2 * 3_600,
  disputeTimeoutSecs: 72 * 3_600,
} as const;
