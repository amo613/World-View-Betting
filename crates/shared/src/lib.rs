//! Shared logic between the engine and the on chain program: the GEVATT1
//! resolution attestation and the GEVPROP1 proposal attestation (byte identical to
//! the program's check), the pure data resolution guards, the outcome partition,
//! and the e6 amount helpers. The pool money math lives in `crates/pool`. Chain IO and the Solana client
//! live in the engine; this crate stays free of heavy dependencies so it builds
//! fast and is easy to test.
pub mod admin;
pub mod amounts;
pub mod attestation;
pub mod resolution;
pub mod validation;

/// Service name reported by the engine health endpoint.
pub const CRATE_NAME: &str = "gev-engine";
