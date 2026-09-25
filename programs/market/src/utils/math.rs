//! Checked arithmetic that maps overflow to the program's error.
use anchor_lang::prelude::*;

use crate::errors::MarketError;

pub fn add_u64(a: u64, b: u64) -> Result<u64> {
    a.checked_add(b)
        .ok_or_else(|| error!(MarketError::MathOverflow))
}

pub fn sub_u64(a: u64, b: u64) -> Result<u64> {
    a.checked_sub(b)
        .ok_or_else(|| error!(MarketError::MathOverflow))
}
