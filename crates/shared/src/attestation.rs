//! The oracle's two signed messages: the GEVATT1 resolution attestation (spec 0004
//! AC-6) and the GEVPROP1 proposal attestation (spec 0017 AC-13). The byte layouts
//! are a hard contract with the on chain program
//! (programs/market/src/utils/attestation.rs) and the TS signer
//! (packages/domain/src/program/attestation.ts). All three agree byte for byte.
use ed25519_dalek::{Signer, SigningKey, VerifyingKey};

/// Domain prefix so the oracle signature can mean nothing else.
pub const ATTEST_DOMAIN: &[u8; 7] = b"GEVATT1";
/// domain(7) + program_id(32) + market(32) + winning_outcome(1) + observed_value(8) + observed_at(8)
pub const ATTEST_MESSAGE_LEN: usize = 7 + 32 + 32 + 1 + 8 + 8;

/// The exact bytes the oracle signs.
pub fn attestation_message(
    program_id: &[u8; 32],
    market: &[u8; 32],
    winning_outcome: u8,
    observed_value: i64,
    observed_at: i64,
) -> Vec<u8> {
    let mut m = Vec::with_capacity(ATTEST_MESSAGE_LEN);
    m.extend_from_slice(ATTEST_DOMAIN);
    m.extend_from_slice(program_id);
    m.extend_from_slice(market);
    m.push(winning_outcome);
    m.extend_from_slice(&observed_value.to_le_bytes());
    m.extend_from_slice(&observed_at.to_le_bytes());
    m
}

/// A signed attestation ready to be placed in the resolve transaction as an
/// Ed25519 program instruction directly before `resolve`.
#[derive(Clone, Debug)]
pub struct SignedAttestation {
    pub message: Vec<u8>,
    pub signature: [u8; 64],
    pub signer: [u8; 32],
}

/// Sign the outcome with the oracle key (32 byte Ed25519 seed).
pub fn sign_attestation(
    oracle: &SigningKey,
    program_id: &[u8; 32],
    market: &[u8; 32],
    winning_outcome: u8,
    observed_value: i64,
    observed_at: i64,
) -> SignedAttestation {
    let message = attestation_message(
        program_id,
        market,
        winning_outcome,
        observed_value,
        observed_at,
    );
    let signature = oracle.sign(&message).to_bytes();
    SignedAttestation {
        message,
        signature,
        signer: oracle.verifying_key().to_bytes(),
    }
}

/// Domain prefix of a proposal signature (spec 0017 AC-13).
pub const PROPOSE_DOMAIN: &[u8; 8] = b"GEVPROP1";
/// domain(8) + program_id(32) + market(32) + round(4) + outcome(1) + observed_value(8) + evidence_hash(32)
pub const PROPOSE_MESSAGE_LEN: usize = 8 + 32 + 32 + 4 + 1 + 8 + 32;

/// The exact bytes the oracle signs for a proposal.
pub fn proposal_message(
    program_id: &[u8; 32],
    market: &[u8; 32],
    round: u32,
    outcome: u8,
    observed_value: i64,
    evidence_hash: &[u8; 32],
) -> Vec<u8> {
    let mut m = Vec::with_capacity(PROPOSE_MESSAGE_LEN);
    m.extend_from_slice(PROPOSE_DOMAIN);
    m.extend_from_slice(program_id);
    m.extend_from_slice(market);
    m.extend_from_slice(&round.to_le_bytes());
    m.push(outcome);
    m.extend_from_slice(&observed_value.to_le_bytes());
    m.extend_from_slice(evidence_hash);
    m
}

/// Sign a proposal with the oracle key; the result goes into the same Ed25519
/// instruction as an attestation, directly before `propose_outcome`.
pub fn sign_proposal(
    oracle: &SigningKey,
    program_id: &[u8; 32],
    market: &[u8; 32],
    round: u32,
    outcome: u8,
    observed_value: i64,
    evidence_hash: &[u8; 32],
) -> SignedAttestation {
    let message = proposal_message(
        program_id,
        market,
        round,
        outcome,
        observed_value,
        evidence_hash,
    );
    let signature = oracle.sign(&message).to_bytes();
    SignedAttestation {
        message,
        signature,
        signer: oracle.verifying_key().to_bytes(),
    }
}

/// Verify a signed attestation against a signer key (the program checks the signer
/// equals config.oracle_pubkey; the Ed25519 program checks the signature).
pub fn verify(att: &SignedAttestation) -> bool {
    let Ok(vk) = VerifyingKey::from_bytes(&att.signer) else {
        return false;
    };
    let sig = ed25519_dalek::Signature::from_bytes(&att.signature);
    vk.verify_strict(&att.message, &sig).is_ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn message_layout_is_exact() {
        let program_id = [1u8; 32];
        let market = [2u8; 32];
        let m = attestation_message(&program_id, &market, 1, -7, 1_800_000_000);
        assert_eq!(m.len(), ATTEST_MESSAGE_LEN);
        assert_eq!(&m[0..7], b"GEVATT1");
        assert_eq!(&m[7..39], &program_id);
        assert_eq!(&m[39..71], &market);
        assert_eq!(m[71], 1);
        assert_eq!(&m[72..80], &(-7i64).to_le_bytes());
        assert_eq!(&m[80..88], &1_800_000_000i64.to_le_bytes());
    }

    #[test]
    fn proposal_layout_is_exact() {
        let m = proposal_message(&[1u8; 32], &[2u8; 32], 3, 1, -9, &[4u8; 32]);
        assert_eq!(m.len(), PROPOSE_MESSAGE_LEN);
        assert_eq!(&m[0..8], b"GEVPROP1");
        assert_eq!(&m[8..40], &[1u8; 32]);
        assert_eq!(&m[40..72], &[2u8; 32]);
        assert_eq!(&m[72..76], &3u32.to_le_bytes());
        assert_eq!(m[76], 1);
        assert_eq!(&m[77..85], &(-9i64).to_le_bytes());
        assert_eq!(&m[85..117], &[4u8; 32]);
        let oracle = SigningKey::from_bytes(&[8u8; 32]);
        let signed = sign_proposal(&oracle, &[1u8; 32], &[2u8; 32], 3, 1, -9, &[4u8; 32]);
        assert!(verify(&signed));
    }

    #[test]
    fn sign_and_verify_round_trip() {
        let oracle = SigningKey::from_bytes(&[9u8; 32]);
        let att = sign_attestation(&oracle, &[1u8; 32], &[2u8; 32], 0, 42, 1_800_000_000);
        assert!(verify(&att));
        assert_eq!(att.signer, oracle.verifying_key().to_bytes());
        // a tampered outcome breaks verification
        let mut bad = att.clone();
        bad.message[71] ^= 1;
        assert!(!verify(&bad));
    }
}
