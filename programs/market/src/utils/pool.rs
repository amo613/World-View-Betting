//! The pool money math of spec 0018 lives once in `crates/pool` (shared byte for
//! byte with the engine, mirrored by `packages/domain/src/pricing/pool.ts`); this
//! adapter only maps its errors into the program's error codes.
use anchor_lang::prelude::*;
use pool::PoolError;

use crate::errors::MarketError;

pub use pool::{
    bond_for_pot, claim_amount, cost_basis_removed, route_platform, settle_void, settle_winner,
    split_bonds, split_fee, total_fee, Settlement, MIN_TRADE,
};

fn map(e: PoolError) -> Error {
    match e {
        PoolError::BadOutcome => error!(MarketError::InvalidOutcome),
        PoolError::TooLarge => error!(MarketError::QCap),
        PoolError::InsufficientShares => error!(MarketError::InsufficientShares),
        PoolError::Overflow => error!(MarketError::MathOverflow),
    }
}

pub fn buy_shares(q: &[u64], i: usize, m: u64) -> Result<u64> {
    pool::buy_shares(q, i, m).map_err(map)
}

pub fn sell_gross(q: &[u64], i: usize, x: u64) -> Result<u64> {
    pool::sell_gross(q, i, x).map_err(map)
}

pub fn floor_c(q: &[u64]) -> Result<u64> {
    pool::floor_c(q).map_err(map)
}

pub fn ceil_c(q: &[u64]) -> Result<u64> {
    pool::ceil_c(q).map_err(map)
}

/// Chance per outcome in basis points, padded to the event's eight slots.
pub fn chance_bps(q: &[u64]) -> Result<[u16; 8]> {
    let mut out = [0u16; 8];
    pool::chance_bps(q, &mut out[..q.len()]).map_err(map)?;
    Ok(out)
}
