//! Oracle signature check (spec 0004 AC-6, spec 0017 AC-13): the transaction carries
//! an Ed25519 program instruction over the signed bytes right before `resolve` or
//! `propose_outcome`. The program reads it through the instructions sysvar and
//! checks program id, layout, signer (the oracle key), and the exact message. The
//! runtime already verified the signature; here we bind it to exactly this message
//! and key. Adapted from TikTok-Battle-Bet's signed tick check.
use anchor_lang::prelude::*;
use solana_instructions_sysvar::{load_current_index_checked, load_instruction_at_checked};
use solana_sdk_ids::ed25519_program;

use crate::constants::{ATTEST_DOMAIN, PROPOSE_DOMAIN};
use crate::errors::MarketError;

const HEADER_LEN: usize = 16;
const PUBKEY_OFFSET: usize = HEADER_LEN;
const SIGNATURE_OFFSET: usize = PUBKEY_OFFSET + 32;
const MESSAGE_OFFSET: usize = SIGNATURE_OFFSET + 64;
const SAME_INSTRUCTION: u16 = u16::MAX;

/// The signed message: domain || program_id || market || winning_outcome || observed_value || observed_at.
pub fn attestation_message(
    program_id: &Pubkey,
    market: &Pubkey,
    winning_outcome: u8,
    observed_value: i64,
    observed_at: i64,
) -> Vec<u8> {
    let mut m = Vec::with_capacity(ATTEST_DOMAIN.len() + 32 + 32 + 1 + 8 + 8);
    m.extend_from_slice(ATTEST_DOMAIN);
    m.extend_from_slice(program_id.as_ref());
    m.extend_from_slice(market.as_ref());
    m.push(winning_outcome);
    m.extend_from_slice(&observed_value.to_le_bytes());
    m.extend_from_slice(&observed_at.to_le_bytes());
    m
}

/// The signed proposal: domain || program_id || market || round || outcome ||
/// observed_value || evidence_hash (spec 0017 AC-13).
pub fn proposal_message(
    program_id: &Pubkey,
    market: &Pubkey,
    round: u32,
    outcome: u8,
    observed_value: i64,
    evidence_hash: &[u8; 32],
) -> Vec<u8> {
    let mut m = Vec::with_capacity(PROPOSE_DOMAIN.len() + 32 + 32 + 4 + 1 + 8 + 32);
    m.extend_from_slice(PROPOSE_DOMAIN);
    m.extend_from_slice(program_id.as_ref());
    m.extend_from_slice(market.as_ref());
    m.extend_from_slice(&round.to_le_bytes());
    m.push(outcome);
    m.extend_from_slice(&observed_value.to_le_bytes());
    m.extend_from_slice(evidence_hash);
    m
}

fn u16_at(data: &[u8], at: usize) -> u16 {
    u16::from_le_bytes([data[at], data[at + 1]])
}

/// The instruction immediately before the current one must be the Ed25519 check
/// of exactly this message by `oracle`.
pub fn verify_attestation(
    instructions_sysvar: &AccountInfo,
    oracle: &Pubkey,
    expected: &[u8],
) -> Result<()> {
    let current = load_current_index_checked(instructions_sysvar)? as usize;
    require!(current > 0, MarketError::InvalidAttestation);
    let ix = load_instruction_at_checked(current - 1, instructions_sysvar)?;
    require!(
        ix.program_id.to_bytes() == ed25519_program::ID.to_bytes(),
        MarketError::InvalidAttestation
    );
    let data = &ix.data;
    require!(
        data.len() == MESSAGE_OFFSET + expected.len(),
        MarketError::InvalidAttestation
    );
    require!(data[0] == 1, MarketError::InvalidAttestation);
    require!(
        u16_at(data, 2) as usize == SIGNATURE_OFFSET,
        MarketError::InvalidAttestation
    );
    require!(
        u16_at(data, 4) == SAME_INSTRUCTION,
        MarketError::InvalidAttestation
    );
    require!(
        u16_at(data, 6) as usize == PUBKEY_OFFSET,
        MarketError::InvalidAttestation
    );
    require!(
        u16_at(data, 8) == SAME_INSTRUCTION,
        MarketError::InvalidAttestation
    );
    require!(
        u16_at(data, 10) as usize == MESSAGE_OFFSET,
        MarketError::InvalidAttestation
    );
    require!(
        u16_at(data, 12) as usize == expected.len(),
        MarketError::InvalidAttestation
    );
    require!(
        u16_at(data, 14) == SAME_INSTRUCTION,
        MarketError::InvalidAttestation
    );
    require!(
        data[PUBKEY_OFFSET..SIGNATURE_OFFSET] == oracle.to_bytes(),
        MarketError::InvalidAttestation
    );
    require!(
        data[MESSAGE_OFFSET..] == expected[..],
        MarketError::InvalidAttestation
    );
    Ok(())
}
