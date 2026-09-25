//! Build the Ed25519 program instruction that must sit directly before `resolve`.
//! The byte layout is the exact contract the program checks in
//! utils/attestation.rs (offsets and the u16::MAX "same instruction" markers).
use std::str::FromStr;

use anchor_lang::solana_program::{instruction::Instruction, pubkey::Pubkey};
use shared::attestation::SignedAttestation;

const ED25519_PROGRAM_ID: &str = "Ed25519SigVerify111111111111111111111111111";
const HEADER_LEN: u16 = 16;
const PUBKEY_OFFSET: u16 = HEADER_LEN; // 16
const SIGNATURE_OFFSET: u16 = PUBKEY_OFFSET + 32; // 48
const MESSAGE_OFFSET: u16 = SIGNATURE_OFFSET + 64; // 112
const SAME_INSTRUCTION: u16 = u16::MAX;

pub fn ed25519_program_id() -> Pubkey {
    Pubkey::from_str(ED25519_PROGRAM_ID).expect("valid ed25519 program id")
}

/// The Ed25519 verify instruction over one signed attestation.
pub fn attestation_ix(att: &SignedAttestation) -> Instruction {
    let msg_len = att.message.len() as u16;
    let mut data = Vec::with_capacity(MESSAGE_OFFSET as usize + att.message.len());
    data.push(1); // number of signatures
    data.push(0); // padding
    data.extend_from_slice(&SIGNATURE_OFFSET.to_le_bytes());
    data.extend_from_slice(&SAME_INSTRUCTION.to_le_bytes());
    data.extend_from_slice(&PUBKEY_OFFSET.to_le_bytes());
    data.extend_from_slice(&SAME_INSTRUCTION.to_le_bytes());
    data.extend_from_slice(&MESSAGE_OFFSET.to_le_bytes());
    data.extend_from_slice(&msg_len.to_le_bytes());
    data.extend_from_slice(&SAME_INSTRUCTION.to_le_bytes());
    data.extend_from_slice(&att.signer);
    data.extend_from_slice(&att.signature);
    data.extend_from_slice(&att.message);
    Instruction {
        program_id: ed25519_program_id(),
        accounts: vec![],
        data,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ed25519_dalek::SigningKey;
    use shared::attestation::sign_attestation;

    #[test]
    fn layout_matches_program_offsets() {
        let oracle = SigningKey::from_bytes(&[3u8; 32]);
        let att = sign_attestation(&oracle, &[1u8; 32], &[2u8; 32], 1, 5, 1_800_000_000);
        let ix = attestation_ix(&att);
        let d = &ix.data;
        assert_eq!(d[0], 1); // one signature
        assert_eq!(u16::from_le_bytes([d[2], d[3]]), SIGNATURE_OFFSET);
        assert_eq!(u16::from_le_bytes([d[6], d[7]]), PUBKEY_OFFSET);
        assert_eq!(u16::from_le_bytes([d[10], d[11]]), MESSAGE_OFFSET);
        assert_eq!(
            u16::from_le_bytes([d[12], d[13]]) as usize,
            att.message.len()
        );
        assert_eq!(&d[16..48], &att.signer);
        assert_eq!(&d[48..112], &att.signature);
        assert_eq!(&d[112..], &att.message[..]);
    }
}
