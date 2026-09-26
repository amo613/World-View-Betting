//! The keeper: once a market is due, resolve it from its bound feed (signing the
//! GEVATT1 attestation) or void it after the retry ladder. The decision policy is
//! in `rules`; the chain IO is a SolanaGateway. The live loop is wired in main.rs
//! once a gateway is configured.
pub mod early;
pub mod exits;
pub mod ladder;
pub mod rules;

pub use rules::{decide_action, KeeperAction};

use ed25519_dalek::SigningKey;

use crate::chain::accounts::MarketState;
use crate::chain::gateway::{GatewayError, SolanaGateway};
use crate::chain::{attestation_ix, market_pda, program::resolve_ix, program::void_market_ix};
use crate::feeds::{FeedError, FeedRegistry};
use crate::keeper::ladder::{classify, FailureKind, LadderStep, VOID_NON_RESOLVABLE};
use crate::oracle::{self, Binding, OracleError};
use shared::attestation::sign_attestation;

pub struct KeeperParams {
    pub max_attempts: u32,
    pub samples: usize,
    /// The program id bytes bound into the attestation message.
    pub program_id: [u8; 32],
    /// Permissionless-void grace after resolve_at; a transient failure whose next
    /// retry would land past this voids as non-resolvable (spec 0007 AC-3/AC-7).
    pub grace_secs: i64,
    /// Config.max_staleness_secs: the program accepts an attestation only when its
    /// observed_at lies within [resolve_at, resolve_at + this].
    pub max_staleness_secs: i64,
}

/// Map an oracle failure to the ladder's failure kind (spec 0007 AC-3). Unreachable
/// or glitchy feeds are transient (retry); an unknown source or an ambiguous /
/// no-quorum reading is terminal or non-resolvable per the ladder.
fn failure_kind(err: &OracleError) -> FailureKind {
    match err {
        OracleError::UnknownSource(_) => FailureKind::InvalidBinding,
        OracleError::Feed(FeedError::Http(_)) | OracleError::Feed(FeedError::Parse(_)) => {
            FailureKind::FeedUnreachable
        }
        OracleError::Feed(FeedError::NoData) => FailureKind::NoQuorum,
        OracleError::Feed(FeedError::Disagree(_)) => FailureKind::Ambiguous,
        OracleError::Resolve(_) => FailureKind::NoQuorum, // no samples / spread too wide
        OracleError::NoOutcome(_) => FailureKind::Ambiguous, // a reading no outcome holds
    }
}

#[derive(Debug, thiserror::Error)]
pub enum KeeperError {
    #[error(transparent)]
    Gateway(#[from] GatewayError),
    #[error(transparent)]
    Oracle(#[from] OracleError),
}

/// What one pass did. A resolve or void is only sent here: the caller confirms it on
/// chain before mirroring anything (spec 0007 AC-11).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum KeeperOutcome {
    Idle,
    Resolved {
        outcome: u8,
        sig: String,
    },
    /// Voided with the on-chain reason code (spec 0007): 1 non-resolvable, 2 ambiguous, 5 feed gap.
    Voided {
        reason: u8,
        sig: String,
    },
    /// A transient failure; retry at this unix time (the caller records the attempt).
    Retry(i64),
}

async fn void(
    gateway: &dyn SolanaGateway,
    market_id: u64,
    reason: u8,
) -> Result<KeeperOutcome, KeeperError> {
    let keeper = gateway.keeper_pubkey();
    let sig = gateway
        .submit(vec![void_market_ix(&keeper, market_id, reason)])
        .await?;
    Ok(KeeperOutcome::Voided { reason, sig })
}

/// Process one market: resolve it, retry it, void it, or leave it (spec 0007 AC-3).
/// On success the oracle reading and the GEVATT1 attestation are submitted together
/// with `resolve` (the Ed25519 instruction sits directly before it). On failure the
/// ladder classifies it: a transient failure retries with backoff (or voids as
/// non-resolvable once the grace is exhausted), a terminal failure voids now with
/// its specific reason. The attempt-count ladder is a secondary non-resolvable void.
#[allow(clippy::too_many_arguments)] // the market, its binding, clock, attempt and params are all needed
pub async fn process_market(
    gateway: &dyn SolanaGateway,
    registry: &FeedRegistry,
    oracle_key: &SigningKey,
    market: &MarketState,
    binding: &Binding,
    now: i64,
    attempts: u32,
    params: &KeeperParams,
) -> Result<KeeperOutcome, KeeperError> {
    match decide_action(market, now, attempts, params.max_attempts) {
        KeeperAction::Idle => Ok(KeeperOutcome::Idle),
        // A reading of "the value now" taken past the staleness window can never be
        // accepted: void without spending a fetch. An anchored window still resolves.
        KeeperAction::Resolve
            if now > market.resolve_at + params.max_staleness_secs
                && registry
                    .get(&binding.source_id)
                    .and_then(|a| a.as_of(&binding.query))
                    .is_none() =>
        {
            void(gateway, market.market_id, VOID_NON_RESOLVABLE).await
        }
        KeeperAction::Resolve => match oracle::resolve(registry, binding, params.samples).await {
            // Too late for the program to accept, and waiting only makes it later: the
            // market can no longer resolve from its data, so it voids (spec 0007 AC-3).
            Ok(res) if res.observed_at > market.resolve_at + params.max_staleness_secs => {
                void(gateway, market.market_id, VOID_NON_RESOLVABLE).await
            }
            Ok(res) => {
                let keeper = gateway.keeper_pubkey();
                let market_pk = market_pda(market.market_id).to_bytes();
                let att = sign_attestation(
                    oracle_key,
                    &params.program_id,
                    &market_pk,
                    res.outcome,
                    res.value,
                    res.observed_at,
                );
                let sig = gateway
                    .submit(vec![
                        attestation_ix(&att),
                        resolve_ix(
                            &keeper,
                            market.market_id,
                            res.outcome,
                            res.value,
                            res.observed_at,
                        ),
                    ])
                    .await?;
                Ok(KeeperOutcome::Resolved {
                    outcome: res.outcome,
                    sig,
                })
            }
            Err(e) => match classify(
                failure_kind(&e),
                attempts,
                now,
                market.resolve_at,
                params.grace_secs,
            ) {
                LadderStep::RetryAt(t) => Ok(KeeperOutcome::Retry(t)),
                LadderStep::VoidNow(reason) | LadderStep::VoidAtGrace(reason) => {
                    void(gateway, market.market_id, reason).await
                }
            },
        },
        // Attempt-count ladder exhausted: void as non-resolvable (spec 0007, not feed_gap).
        KeeperAction::Void => void(gateway, market.market_id, VOID_NON_RESOLVABLE).await,
    }
}

/// A due market with no usable oracle binding can never resolve: void it as
/// non-resolvable once it is due, exactly like an exhausted retry ladder (spec 0007
/// AC-3, the no stuck market guarantee). Positions are refunded at cost by `claim`.
pub async fn void_unbound(
    gateway: &dyn SolanaGateway,
    market: &MarketState,
    now: i64,
    attempts: u32,
    params: &KeeperParams,
) -> Result<KeeperOutcome, KeeperError> {
    match decide_action(market, now, attempts, params.max_attempts) {
        KeeperAction::Idle => Ok(KeeperOutcome::Idle),
        KeeperAction::Resolve | KeeperAction::Void => {
            void(gateway, market.market_id, VOID_NON_RESOLVABLE).await
        }
    }
}

#[cfg(test)]
mod integration_tests {
    use std::sync::Arc;

    use anchor_lang::solana_program::pubkey::Pubkey;
    use ed25519_dalek::SigningKey;
    use shared::resolution::Comparator;

    use super::*;
    use crate::chain::accounts::{config_fixture, market_fixture};
    use crate::chain::gateway::MockGateway;
    use crate::chain::program;
    use crate::feeds::MockAdapter;
    use rules::MARKET_OPEN;

    fn setup() -> (Pubkey, SigningKey, FeedRegistry, Binding, KeeperParams) {
        let keeper = Pubkey::new_unique();
        let oracle_key = SigningKey::from_bytes(&[5u8; 32]);
        let mut registry = FeedRegistry::new();
        registry.register(Arc::new(MockAdapter::fixed("gdelt", 80)));
        let binding = Binding::threshold("gdelt", "conflict", Comparator::Ge, 50, 0);
        let params = KeeperParams {
            max_attempts: 3,
            samples: 3,
            program_id: program::program_id().to_bytes(),
            grace_secs: 24 * 3_600,
            // The mock feed stamps the real clock: no staleness bound unless a test sets one.
            max_staleness_secs: i64::MAX / 4,
        };
        (keeper, oracle_key, registry, binding, params)
    }

    #[tokio::test]
    async fn resolves_due_market_with_attestation_then_resolve() {
        let (keeper, oracle_key, registry, binding, params) = setup();
        let oracle_pk = Pubkey::new_from_array(oracle_key.verifying_key().to_bytes());
        let market = market_fixture(1, MARKET_OPEN, 100);
        let gw = MockGateway::new(
            keeper,
            config_fixture(keeper, oracle_pk),
            vec![market.clone()],
        );

        let outcome = process_market(
            &gw,
            &registry,
            &oracle_key,
            &market,
            &binding,
            150,
            0,
            &params,
        )
        .await
        .unwrap();

        assert_eq!(
            outcome,
            KeeperOutcome::Resolved {
                outcome: 0,
                sig: "mock-signature".into()
            }
        ); // 80 >= 50 holds -> outcome A
        let batches = gw.submitted_batches();
        assert_eq!(batches.len(), 1);
        assert_eq!(batches[0].len(), 2); // Ed25519 attestation, then resolve
        assert_eq!(
            batches[0][0].program_id,
            crate::chain::attestation_ix::ed25519_program_id()
        );
        assert_eq!(batches[0][1].data[..8], program::discriminator("resolve"));
        assert_eq!(batches[0][1].data[8], 0); // winning_outcome A
    }

    #[tokio::test]
    async fn a_spot_market_past_the_window_voids_without_a_fetch() {
        let (keeper, oracle_key, registry, binding, mut params) = setup();
        params.max_staleness_secs = 3_600;
        let oracle_pk = Pubkey::new_from_array(oracle_key.verifying_key().to_bytes());
        let market = market_fixture(1, MARKET_OPEN, 100);
        let gw = MockGateway::new(
            keeper,
            config_fixture(keeper, oracle_pk),
            vec![market.clone()],
        );
        // now = resolve_at + 2 h: past the one hour window before any reading is taken.
        let outcome = process_market(
            &gw,
            &registry,
            &oracle_key,
            &market,
            &binding,
            100 + 7_200,
            0,
            &params,
        )
        .await
        .unwrap();
        assert_eq!(
            outcome,
            KeeperOutcome::Voided {
                reason: VOID_NON_RESOLVABLE,
                sig: "mock-signature".into()
            }
        );
    }

    #[tokio::test]
    async fn a_reading_too_late_for_the_program_voids_instead_of_looping() {
        // resolve_at 100 with a one hour staleness window: the feed's reading (stamped
        // now) can never be accepted again, so the market voids as non-resolvable
        // instead of failing the same stale resolve every tick (spec 0007 AC-3).
        let (keeper, oracle_key, registry, binding, mut params) = setup();
        params.max_staleness_secs = 3_600;
        let oracle_pk = Pubkey::new_from_array(oracle_key.verifying_key().to_bytes());
        let market = market_fixture(1, MARKET_OPEN, 100);
        let gw = MockGateway::new(
            keeper,
            config_fixture(keeper, oracle_pk),
            vec![market.clone()],
        );
        let outcome = process_market(
            &gw,
            &registry,
            &oracle_key,
            &market,
            &binding,
            150,
            0,
            &params,
        )
        .await
        .unwrap();
        assert_eq!(
            outcome,
            KeeperOutcome::Voided {
                reason: VOID_NON_RESOLVABLE,
                sig: "mock-signature".into()
            }
        );
        let batches = gw.submitted_batches();
        assert_eq!(batches.len(), 1);
        assert_eq!(
            batches[0][0].data[..8],
            program::discriminator("void_market")
        );
    }

    #[tokio::test]
    async fn a_due_market_without_a_binding_is_voided_non_resolvable_never_left_open() {
        let (keeper, oracle_key, _registry, _binding, params) = setup();
        let oracle_pk = Pubkey::new_from_array(oracle_key.verifying_key().to_bytes());
        let market = market_fixture(7, MARKET_OPEN, 100);
        let gw = MockGateway::new(
            keeper,
            config_fixture(keeper, oracle_pk),
            vec![market.clone()],
        );
        // Not due yet: nothing happens.
        assert_eq!(
            void_unbound(&gw, &market, 50, 0, &params).await.unwrap(),
            KeeperOutcome::Idle
        );
        assert!(gw.submitted_batches().is_empty());
        // Due: one void_market with reason 1 (non-resolvable), nothing else.
        assert_eq!(
            void_unbound(&gw, &market, 150, 0, &params).await.unwrap(),
            KeeperOutcome::Voided {
                reason: VOID_NON_RESOLVABLE,
                sig: "mock-signature".into()
            }
        );
        let batches = gw.submitted_batches();
        assert_eq!(batches.len(), 1);
        assert_eq!(batches[0].len(), 1);
        assert_eq!(
            batches[0][0].data[..8],
            program::void_market_ix(&keeper, 7, 1).data[..8]
        );
        assert_eq!(batches[0][0].data[8], VOID_NON_RESOLVABLE);
    }

    #[tokio::test]
    async fn an_admin_hold_and_an_optimistic_market_are_left_alone() {
        let (keeper, oracle_key, registry, binding, params) = setup();
        let oracle_pk = Pubkey::new_from_array(oracle_key.verifying_key().to_bytes());
        let mut held = market_fixture(1, rules::MARKET_SUSPENDED, 100);
        held.hold_kind = rules::HOLD_ADMIN;
        let mut optimistic = market_fixture(2, MARKET_OPEN, 100);
        optimistic.resolution_mode = 1;
        let gw = MockGateway::new(
            keeper,
            config_fixture(keeper, oracle_pk),
            vec![held.clone(), optimistic.clone()],
        );
        for m in [&held, &optimistic] {
            let out = process_market(&gw, &registry, &oracle_key, m, &binding, 150, 9, &params)
                .await
                .unwrap();
            assert_eq!(out, KeeperOutcome::Idle);
        }
        assert!(gw.submitted_batches().is_empty());
    }

    #[tokio::test]
    async fn an_early_halted_market_resolves_at_its_resolve_time() {
        let (keeper, oracle_key, registry, binding, params) = setup();
        let oracle_pk = Pubkey::new_from_array(oracle_key.verifying_key().to_bytes());
        let mut m = market_fixture(3, rules::MARKET_SUSPENDED, 100);
        m.hold_kind = rules::HOLD_EARLY;
        let gw = MockGateway::new(keeper, config_fixture(keeper, oracle_pk), vec![m.clone()]);
        let out = process_market(&gw, &registry, &oracle_key, &m, &binding, 150, 0, &params)
            .await
            .unwrap();
        assert!(matches!(out, KeeperOutcome::Resolved { outcome: 0, .. }));
    }

    #[tokio::test]
    async fn idle_when_not_due_and_submits_nothing() {
        let (keeper, oracle_key, registry, binding, params) = setup();
        let oracle_pk = Pubkey::new_from_array(oracle_key.verifying_key().to_bytes());
        let market = market_fixture(1, MARKET_OPEN, 100);
        let gw = MockGateway::new(
            keeper,
            config_fixture(keeper, oracle_pk),
            vec![market.clone()],
        );

        let outcome = process_market(
            &gw,
            &registry,
            &oracle_key,
            &market,
            &binding,
            50,
            0,
            &params,
        )
        .await
        .unwrap();
        assert_eq!(outcome, KeeperOutcome::Idle);
        assert!(gw.submitted_batches().is_empty());
    }

    #[tokio::test]
    async fn voids_after_the_retry_ladder() {
        let (keeper, oracle_key, registry, binding, params) = setup();
        let oracle_pk = Pubkey::new_from_array(oracle_key.verifying_key().to_bytes());
        let market = market_fixture(1, MARKET_OPEN, 100);
        let gw = MockGateway::new(
            keeper,
            config_fixture(keeper, oracle_pk),
            vec![market.clone()],
        );

        let outcome = process_market(
            &gw,
            &registry,
            &oracle_key,
            &market,
            &binding,
            150,
            3,
            &params,
        )
        .await
        .unwrap();
        assert_eq!(
            outcome,
            KeeperOutcome::Voided {
                reason: ladder::VOID_NON_RESOLVABLE,
                sig: "mock-signature".into()
            }
        ); // reason 1, not the old hardcoded 2
        let batches = gw.submitted_batches();
        assert_eq!(batches[0].len(), 1);
        assert_eq!(
            batches[0][0].data[..8],
            program::discriminator("void_market")
        );
        assert_eq!(batches[0][0].data[8], 1); // void_non_resolvable
    }

    #[tokio::test]
    async fn terminal_failure_voids_now_with_its_reason() {
        let (keeper, oracle_key, registry, _binding, params) = setup();
        let oracle_pk = Pubkey::new_from_array(oracle_key.verifying_key().to_bytes());
        let market = market_fixture(1, MARKET_OPEN, 100);
        let gw = MockGateway::new(
            keeper,
            config_fixture(keeper, oracle_pk),
            vec![market.clone()],
        );
        // A binding to an unknown source is terminal (InvalidBinding) -> void now as ambiguous (2).
        let bad = Binding::threshold("nope", "x", Comparator::Ge, 0, 0);
        let outcome = process_market(&gw, &registry, &oracle_key, &market, &bad, 150, 0, &params)
            .await
            .unwrap();
        assert_eq!(
            outcome,
            KeeperOutcome::Voided {
                reason: ladder::VOID_AMBIGUOUS,
                sig: "mock-signature".into()
            }
        );
        assert_eq!(gw.submitted_batches()[0][0].data[8], 2);
    }

    #[tokio::test]
    async fn transient_failure_retries_without_submitting() {
        let (keeper, oracle_key, _registry, _binding, params) = setup();
        let oracle_pk = Pubkey::new_from_array(oracle_key.verifying_key().to_bytes());
        let market = market_fixture(1, MARKET_OPEN, 100);
        let gw = MockGateway::new(
            keeper,
            config_fixture(keeper, oracle_pk),
            vec![market.clone()],
        );
        // MockAdapter::new parses the query; a non-numeric query is a transient parse failure.
        let mut registry = FeedRegistry::new();
        registry.register(Arc::new(MockAdapter::new("gdelt")));
        let bad = Binding::threshold("gdelt", "not-a-number", Comparator::Ge, 50, 0);
        // now well before resolve_at + grace, attempt 0 -> retry with backoff, nothing submitted.
        let outcome = process_market(&gw, &registry, &oracle_key, &market, &bad, 150, 0, &params)
            .await
            .unwrap();
        assert_eq!(outcome, KeeperOutcome::Retry(150 + ladder::backoff_secs(0)));
        assert!(gw.submitted_batches().is_empty());
    }
}
