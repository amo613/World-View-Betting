//! Events for the chain mirror (spec 0016): every row the mirror writes comes from
//! an event, never from an account read, so each event carries the state after it.
use anchor_lang::prelude::*;

#[event]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MarketOpened {
    pub market: Pubkey,
    pub market_id: u64,
    pub outcome_count: u8,
    pub resolution_mode: u8,
    pub seed_shares: u64,
    pub seed_cost: u64,
    pub resolve_at: i64,
    pub trading_closes_at: i64,
    pub creator: Pubkey,
    pub timestamp: i64,
}

#[event]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Traded {
    pub market: Pubkey,
    pub owner: Pubkey,
    pub outcome: u8,
    pub kind: u8,       // 0 buy, 1 sell
    pub shares: u64,    // shares bought or sold
    pub amount: u64,    // gross paid (buy) or gross proceeds before the fee (sell)
    pub price_bps: u16, // average price per share: net / shares (buy), gross / shares (sell)
    pub fee: u64,       // total fee; pool_fee + creator_fee + reserve_fee + treasury_fee == fee
    pub pool_fee: u64,
    pub creator_fee: u64,
    pub reserve_fee: u64,
    pub treasury_fee: u64,
    pub cost_basis_removed: u64, // released on a sell (0 on a buy)
    // The pool after this trade (spec 0018 AC-5): chance per outcome, every q_i,
    // and the two money parts, so the mirror stores a snapshot, never a sum.
    pub prices_bps_after: [u16; 8],
    pub q_after: [u64; 8],
    pub pool_amount_after: u64,
    pub bonus_amount_after: u64,
    // The owner's position in this outcome after the trade.
    pub shares_after: u64,
    pub cost_basis_after: u64,
    pub timestamp: i64,
}

/// Status or hold changed without a finalization: a halt, a reopening, an early
/// proposal's suspension, or a rejected proposal's return to trading.
#[event]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MarketStatusChanged {
    pub market: Pubkey,
    pub status: u8,
    pub hold_kind: u8,
    pub timestamp: i64,
}

#[event]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MarketResolved {
    pub market: Pubkey,
    pub winning_outcome: u8,
    pub observed_value: i64,
    pub path: u8, // 0 direct resolve, 1 optimistic finalize, 2 admin decision
    pub pot: u64,
    pub payout_mode: u8,
    pub win_pot: u64,
    pub win_divisor: u64,
    pub refund_pot: u64,
    pub refund_divisor: u64,
    pub seed_due: u64,
    pub timestamp: i64,
}

#[event]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MarketVoided {
    pub market: Pubkey,
    pub reason: u8,
    pub pot: u64,
    pub refund_pot: u64,
    pub refund_divisor: u64,
    pub seed_due: u64,
    pub timestamp: i64,
}

#[event]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Claimed {
    pub market: Pubkey,
    pub owner: Pubkey,
    pub payout: u64,
    // The winning outcome and the shares it paid; 255 and 0 on a void, where
    // `payout` is the refund (mirrored into `refunds`).
    pub outcome: u8,
    pub shares_redeemed: u64,
    pub cost_basis: u64, // the position's remaining cost basis at claim
    pub timestamp: i64,
}

#[event]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MarketClosed {
    pub market: Pubkey,
    pub market_id: u64,
    pub dust: u64, // residual rounding moved to the reserve
    pub timestamp: i64,
}

#[event]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ReserveFunded {
    pub funder: Pubkey,
    pub amount: u64,
    pub balance_after: u64,
    pub timestamp: i64,
}

#[event]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SessionCreated {
    pub owner: Pubkey,
    pub session_key: Pubkey,
    pub expires_ts: i64,
    pub max_spend_usd: u64,
    pub timestamp: i64,
}

#[event]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct SessionRevoked {
    pub owner: Pubkey,
    pub session_key: Pubkey,
    pub spent_usd: u64,
    pub timestamp: i64,
}

// --- Optimistic resolution (spec 0017) --------------------------------------

#[event]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProposalCreated {
    pub market: Pubkey,
    pub proposal: Pubkey,
    pub round: u32,
    pub proposer: Pubkey,
    pub outcome: u8,
    pub observed_value: i64,
    pub evidence_hash: [u8; 32],
    pub bond: u64,
    pub is_early: bool,
    pub proposed_at: i64,
    pub challenge_ends_at: i64,
}

#[event]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProposalDisputed {
    pub market: Pubkey,
    pub proposal: Pubkey,
    pub round: u32,
    pub disputer: Pubkey,
    pub bond: u64,
    pub reason_hash: [u8; 32],
    pub disputed_at: i64,
}

#[event]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProposalFinalized {
    pub market: Pubkey,
    pub proposal: Pubkey,
    pub round: u32,
    pub outcome: u8,
    pub bond_returned: u64,
    pub timestamp: i64,
}

#[event]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DisputeDecided {
    pub market: Pubkey,
    pub proposal: Pubkey,
    pub round: u32,
    pub decision: u8, // 1 upheld, 2 overturned, 3 rejected, 4 void
    pub outcome: u8,  // the final outcome (upheld, overturned), else 255
    pub to_disputer: u64,
    pub to_reserve: u64,
    pub timestamp: i64,
}

#[event]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DisputeExpired {
    pub market: Pubkey,
    pub proposal: Pubkey,
    pub round: u32,
    pub to_disputer: u64,
    pub to_reserve: u64,
    pub timestamp: i64,
}

/// An exit order placed or replaced (spec 0019 AC-32).
#[event]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ExitOrderPlaced {
    pub market: Pubkey,
    pub owner: Pubkey,
    pub outcome: u8,
    pub direction: u8,
    pub trigger_bps: u16,
    pub shares: u64,
    pub min_payout: u64,
    pub timestamp: i64,
}

#[event]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ExitOrderCancelled {
    pub market: Pubkey,
    pub owner: Pubkey,
    pub outcome: u8,
    pub direction: u8,
    pub timestamp: i64,
}

/// An exit order sold; the sale itself is the `Traded` (kind 1) before it.
#[event]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ExitOrderExecuted {
    pub market: Pubkey,
    pub owner: Pubkey,
    pub outcome: u8,
    pub direction: u8,
    pub trigger_bps: u16,
    pub chance_bps: u16,
    pub shares: u64,
    pub payout: u64,
    pub cranker: Pubkey,
    pub timestamp: i64,
}
