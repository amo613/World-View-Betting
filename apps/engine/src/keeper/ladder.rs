//! The resolve-then-retry-then-void ladder policy (spec 0007 AC-3). Pure: given a
//! failure and the attempt number, decide retry-with-backoff, void-now (terminal),
//! or void-at-grace (transient exhausted). The IO (submitting, persisting
//! resolution_attempts) is the keeper loop; this is the classification.

/// On chain void reason codes (mirror of the program constants).
pub const VOID_NON_RESOLVABLE: u8 = 1;
pub const VOID_AMBIGUOUS: u8 = 2;
pub const VOID_FEED_GAP: u8 = 5;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FailureKind {
    /// The bound source was unreachable (transient).
    FeedUnreachable,
    /// No fresh price source, so no quorum (transient, spec 0006 AC-6).
    NoQuorum,
    /// The value matched zero or several outcomes (terminal).
    Ambiguous,
    /// The binding is corrupt / cannot be evaluated (terminal).
    InvalidBinding,
    /// A WebSocket gap over the resolution window a REST backfill cannot repair (terminal).
    FeedGap,
}

impl FailureKind {
    pub fn is_transient(self) -> bool {
        matches!(self, FailureKind::FeedUnreachable | FailureKind::NoQuorum)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LadderStep {
    /// Retry at this unix time (exponential backoff).
    RetryAt(i64),
    /// Void immediately with this reason (terminal failure).
    VoidNow(u8),
    /// Grace exhausted: void as non-resolvable.
    VoidAtGrace(u8),
}

/// Exponential backoff: ~1m, 5m, 15m, 1h, then hourly (spec 0007 config target).
pub fn backoff_secs(attempt_no: u32) -> i64 {
    const STEPS: [i64; 4] = [60, 300, 900, 3_600];
    *STEPS.get(attempt_no as usize).unwrap_or(&3_600)
}

/// Classify a failed attempt into the next ladder step.
pub fn classify(
    kind: FailureKind,
    attempt_no: u32,
    now: i64,
    resolve_at: i64,
    grace_secs: i64,
) -> LadderStep {
    if !kind.is_transient() {
        let reason = match kind {
            FailureKind::FeedGap => VOID_FEED_GAP,
            _ => VOID_AMBIGUOUS, // ambiguous or invalid binding: corruption
        };
        return LadderStep::VoidNow(reason);
    }
    let next = now + backoff_secs(attempt_no);
    if next >= resolve_at + grace_secs {
        LadderStep::VoidAtGrace(VOID_NON_RESOLVABLE)
    } else {
        LadderStep::RetryAt(next)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const GRACE: i64 = 24 * 3_600;

    #[test]
    fn terminal_failures_void_now_with_the_right_reason() {
        assert_eq!(
            classify(FailureKind::Ambiguous, 0, 0, 0, GRACE),
            LadderStep::VoidNow(VOID_AMBIGUOUS)
        );
        assert_eq!(
            classify(FailureKind::InvalidBinding, 0, 0, 0, GRACE),
            LadderStep::VoidNow(VOID_AMBIGUOUS)
        );
        assert_eq!(
            classify(FailureKind::FeedGap, 0, 0, 0, GRACE),
            LadderStep::VoidNow(VOID_FEED_GAP)
        );
    }

    #[test]
    fn transient_failures_retry_on_backoff() {
        let resolve_at = 1_000;
        assert_eq!(
            classify(FailureKind::FeedUnreachable, 0, 1_000, resolve_at, GRACE),
            LadderStep::RetryAt(1_060)
        );
        assert_eq!(
            classify(FailureKind::NoQuorum, 1, 1_000, resolve_at, GRACE),
            LadderStep::RetryAt(1_300)
        );
        assert_eq!(
            classify(FailureKind::NoQuorum, 3, 1_000, resolve_at, GRACE),
            LadderStep::RetryAt(4_600)
        );
    }

    #[test]
    fn transient_voids_once_the_grace_is_exhausted() {
        let resolve_at = 1_000;
        let near_grace = resolve_at + GRACE - 10; // a retry would land past the grace
        assert_eq!(
            classify(
                FailureKind::FeedUnreachable,
                5,
                near_grace,
                resolve_at,
                GRACE
            ),
            LadderStep::VoidAtGrace(VOID_NON_RESOLVABLE)
        );
    }
}
