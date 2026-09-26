//! Seeds, codes, and limits of the pool program (specs 0018 and 0017). The pool
//! money math itself lives in `crates/pool`.

pub const CONFIG_SEED: &[u8] = b"config";
pub const COLLATERAL_VAULT_SEED: &[u8] = b"vault_collateral";
pub const SEED_RESERVE_SEED: &[u8] = b"seed_reserve";
pub const MARKET_SEED: &[u8] = b"market";
pub const POSITION_SEED: &[u8] = b"position";
pub const SESSION_SEED: &[u8] = b"session";
pub const PROPOSAL_SEED: &[u8] = b"proposal";
pub const BOND_ESCROW_SEED: &[u8] = b"bond_escrow";
pub const EXIT_ORDER_SEED: &[u8] = b"exit_order";

pub const BPS: u128 = 10_000;
pub const MAX_SESSION_SECONDS: i64 = 7 * 24 * 3_600;

/// Domain prefixes of the two oracle signed messages, so a signature can mean
/// nothing else: the direct resolution (spec 0004 AC-6) and the optimistic
/// proposal (spec 0017 AC-13).
pub const ATTEST_DOMAIN: &[u8; 7] = b"GEVATT1";
pub const PROPOSE_DOMAIN: &[u8; 8] = b"GEVPROP1";

/// Outcome count bounds (spec 0018 AC-9).
pub const MIN_OUTCOMES: u8 = 2;
pub const MAX_OUTCOMES: u8 = 8;

pub const MARKET_OPEN: u8 = 0;
pub const MARKET_SUSPENDED: u8 = 1;
pub const MARKET_CLOSED: u8 = 2;
pub const MARKET_RESOLVED: u8 = 3;
pub const MARKET_VOID: u8 = 4;

pub const WINNER_NONE: u8 = 255;

/// When an exit order sells (spec 0019 AC-32): once the chance is at or above its
/// trigger (take profit), or at or below it (stop loss).
pub const EXIT_AT_OR_ABOVE: u8 = 0;
pub const EXIT_AT_OR_BELOW: u8 = 1;

/// Why trading is halted (spec 0018 AC-6): an early halt still resolves at
/// `resolve_at`; only an admin hold pauses the resolution ladder.
pub const HOLD_NONE: u8 = 0;
pub const HOLD_EARLY: u8 = 1;
pub const HOLD_ADMIN: u8 = 2;

/// How a market resolves (spec 0017 AC-2).
pub const MODE_DIRECT: u8 = 0;
pub const MODE_OPTIMISTIC: u8 = 1;

/// How a market was resolved, carried by `MarketResolved` for the mirror.
pub const PATH_DIRECT: u8 = 0;
pub const PATH_OPTIMISTIC: u8 = 1;
pub const PATH_ADMIN: u8 = 2;

/// Void reason codes (spec 0007 AC-13, spec 0017), each with its caller allowlist.
pub const VOID_NON_RESOLVABLE: u8 = 1;
pub const VOID_AMBIGUOUS: u8 = 2;
pub const VOID_ADMIN: u8 = 3;
pub const VOID_TIMEOUT: u8 = 4;
pub const VOID_FEED_GAP: u8 = 5;
pub const VOID_EVENT_CANCELLED: u8 = 6;
pub const VOID_DISPUTE_TIMEOUT: u8 = 7;

/// Proposal lifecycle while its account lives (it closes when it settles).
pub const PROPOSAL_IN_CHALLENGE: u8 = 1;
pub const PROPOSAL_DISPUTED: u8 = 2;

/// Admin decisions on a proposal (spec 0017 AC-17), plus the expiry code the
/// `DisputeDecided` mirror uses.
pub const DECISION_UPHELD: u8 = 1;
pub const DECISION_OVERTURNED: u8 = 2;
pub const DECISION_REJECTED: u8 = 3;
pub const DECISION_VOID: u8 = 4;

/// Least remaining cost basis a position needs to dispute (spec 0017 AC-14): 1 tUSDC.
pub const DISPUTE_MIN_STAKE: u64 = 1_000_000;

/// The program floors `force_void_timeout_secs` here, so a public void can never
/// open inside the keeper's legitimate retry grace (spec 0007 AC-7).
pub const MIN_FORCE_VOID_TIMEOUT_SECS: i64 = 24 * 3_600;
/// Shortest challenge window and dispute timeout; devnet runs use minutes.
pub const MIN_WINDOW_SECS: i64 = 60;
