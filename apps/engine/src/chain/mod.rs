//! Solana chain glue for the keeper and the finalized mirror: program address,
//! PDAs, instruction builders, the Ed25519 attestation instruction, on chain
//! account decoding, and the gateway abstraction.
pub mod accounts;
pub mod attestation_ix;
pub mod events;
pub mod gateway;
pub mod program;
pub mod sync;

pub use attestation_ix::attestation_ix;
pub use program::market_pda;
