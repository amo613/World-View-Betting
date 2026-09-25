//! Pure keeper decision rules (spec 0004; the retry-then-void ladder is 0007; the
//! halts are spec 0018 AC-6). Kept free of IO so the policy is unit tested; the loop
//! in mod.rs executes it.
use crate::chain::accounts::MarketState;

/// Market.status values, mirrored from the program (constants.rs).
pub const MARKET_OPEN: u8 = 0;
pub const MARKET_SUSPENDED: u8 = 1;
pub const MARKET_CLOSED: u8 = 2;
pub const MARKET_RESOLVED: u8 = 3;
pub const MARKET_VOID: u8 = 4;

/// Market.hold_kind values (constants.rs).
pub const HOLD_EARLY: u8 = 1;
pub const HOLD_ADMIN: u8 = 2;

/// Market.resolution_mode values (constants.rs).
pub const MODE_DIRECT: u8 = 0;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KeeperAction {
    /// Nothing to do (already final, not yet due, held by the admin, or not ours to resolve).
    Idle,
    /// Fetch the bound feed and resolve.
    Resolve,
    /// Too many failed attempts: void and refund (spec 0007 ladder).
    Void,
}

/// Decide what the keeper should do for one market right now. Only direct markets
/// resolve here (optimistic ones go through proposals, spec 0017). An early halt
/// still settles at its resolve time; only an admin hold pauses the ladder until the
/// admin acts (spec 0018 AC-6). A market that waits closed after a rejected
/// proposal settles like an open one.
pub fn decide_action(m: &MarketState, now: i64, attempts: u32, max_attempts: u32) -> KeeperAction {
    if !matches!(m.status, MARKET_OPEN | MARKET_SUSPENDED | MARKET_CLOSED) {
        return KeeperAction::Idle;
    }
    if m.resolution_mode != MODE_DIRECT || m.hold_kind == HOLD_ADMIN || m.proposal_live {
        return KeeperAction::Idle;
    }
    if now < m.resolve_at {
        return KeeperAction::Idle;
    }
    if attempts >= max_attempts {
        return KeeperAction::Void;
    }
    KeeperAction::Resolve
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chain::accounts::market_fixture;

    fn market(status: u8) -> MarketState {
        market_fixture(1, status, 100)
    }

    #[test]
    fn idle_until_due_and_only_while_live() {
        assert_eq!(
            decide_action(&market(MARKET_OPEN), 50, 0, 3),
            KeeperAction::Idle
        ); // not due
        assert_eq!(
            decide_action(&market(MARKET_RESOLVED), 200, 0, 3),
            KeeperAction::Idle
        );
        assert_eq!(
            decide_action(&market(MARKET_VOID), 200, 0, 3),
            KeeperAction::Idle
        );
        assert_eq!(
            decide_action(&market(MARKET_OPEN), 100, 0, 3),
            KeeperAction::Resolve
        ); // due now
        assert_eq!(
            decide_action(&market(MARKET_CLOSED), 100, 0, 3),
            KeeperAction::Resolve
        );
    }

    #[test]
    fn an_early_halt_resolves_but_an_admin_hold_waits() {
        let mut m = market(MARKET_SUSPENDED);
        m.hold_kind = HOLD_EARLY;
        assert_eq!(decide_action(&m, 100, 0, 3), KeeperAction::Resolve);
        m.hold_kind = HOLD_ADMIN;
        assert_eq!(decide_action(&m, 100, 0, 3), KeeperAction::Idle);
        assert_eq!(
            decide_action(&m, 100, 9, 3),
            KeeperAction::Idle,
            "not even the ladder's void"
        );
    }

    #[test]
    fn optimistic_markets_and_live_proposals_are_not_the_keepers() {
        let mut m = market(MARKET_OPEN);
        m.resolution_mode = 1;
        assert_eq!(decide_action(&m, 200, 0, 3), KeeperAction::Idle);
        let mut m = market(MARKET_OPEN);
        m.proposal_live = true;
        assert_eq!(decide_action(&m, 200, 0, 3), KeeperAction::Idle);
    }

    #[test]
    fn voids_after_max_attempts() {
        assert_eq!(
            decide_action(&market(MARKET_OPEN), 200, 2, 3),
            KeeperAction::Resolve
        );
        assert_eq!(
            decide_action(&market(MARKET_OPEN), 200, 3, 3),
            KeeperAction::Void
        );
    }
}
