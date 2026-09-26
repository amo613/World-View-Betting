use anchor_lang::prelude::*;

#[error_code]
pub enum MarketError {
    #[msg("Math overflow")]
    MathOverflow,
    #[msg("Invalid parameter")]
    InvalidParam,
    #[msg("Invalid outcome")]
    InvalidOutcome,
    #[msg("Not authorized")]
    NotAuthorized,
    #[msg("Config is paused")]
    Paused,
    #[msg("Market is not tradable")]
    NotTradable,
    #[msg("Market is already finalized")]
    MarketFinalized,
    #[msg("Market is not finalized")]
    MarketNotFinalized,
    #[msg("Trade below the minimum of 0.01")]
    TradeTooSmall,
    #[msg("Shares out below minimum")]
    SharesBelowMinimum,
    #[msg("Proceeds below minimum")]
    ProceedsBelowMinimum,
    #[msg("Insufficient shares")]
    InsufficientShares,
    #[msg("Share count above the pool cap")]
    QCap,
    #[msg("Seed reserve cannot cover this")]
    ReserveLow,
    #[msg("Booked money exceeds the vault")]
    Insolvent,
    #[msg("Resolve is not yet due")]
    ResolveNotDue,
    #[msg("Oracle attestation is invalid")]
    InvalidAttestation,
    #[msg("Oracle attestation is stale")]
    AttestationStale,
    #[msg("Session mismatch")]
    SessionMismatch,
    #[msg("Session expired")]
    SessionExpired,
    #[msg("Session spend exceeded")]
    SessionSpendExceeded,
    #[msg("Void reason not allowed for this caller")]
    InvalidVoidReason,
    #[msg("Force void is not yet due")]
    ForceVoidNotDue,
    #[msg("Market still has open positions to claim")]
    PositionsOpen,
    #[msg("Market is held by the admin")]
    MarketHeld,
    #[msg("Wrong resolution mode for this instruction")]
    WrongResolutionMode,
    #[msg("A proposal is live on this market")]
    ProposalLive,
    #[msg("Proposal is not in the required state")]
    ProposalState,
    #[msg("Challenge window has closed")]
    ChallengeClosed,
    #[msg("Challenge window is still open")]
    ChallengeOpen,
    #[msg("Position stake too low to dispute")]
    DisputeStakeTooLow,
    #[msg("Dispute timeout has not passed")]
    DisputeNotExpired,
    #[msg("Invalid decision")]
    InvalidDecision,
    #[msg("Exit order trigger not reached")]
    ExitNotDue,
}
