//! Redis due queue scheduler logic (spec 0006 AC-3), ported from
//! Solana-Stock-Comparison. Pure: it decides what to poll and when from an
//! adaptive interval, viewer aware priority and a global tick budget. The Redis
//! sorted set IO that stores next-due times is wired at deploy; this is the policy.

pub const MIN_INTERVAL_S: u32 = 2;

#[derive(Debug, Clone)]
pub struct SourceState {
    pub source: String,
    pub base_interval_s: u32,
    pub next_due: i64,
    /// Clients currently watching a market or layer bound to this source.
    pub viewers: u32,
    /// Recent write-rate signal (volatility / activity).
    pub activity: u32,
}

/// Poll sooner when viewers or activity are high, floored at MIN_INTERVAL_S.
pub fn adaptive_interval(base_s: u32, viewers: u32, activity: u32) -> u32 {
    let mut interval = base_s as f64;
    if viewers > 0 {
        interval /= 1.0 + (viewers.min(8) as f64) * 0.5; // up to a 5x speedup
    }
    if activity > 10 {
        interval *= 0.66;
    }
    (interval.round() as u32).max(MIN_INTERVAL_S)
}

/// The sources due now, viewer-priority first then oldest-due, capped by the budget.
pub fn due_sources(states: &[SourceState], now: i64, budget: usize) -> Vec<String> {
    let mut due: Vec<&SourceState> = states.iter().filter(|s| s.next_due <= now).collect();
    due.sort_by(|a, b| b.viewers.cmp(&a.viewers).then(a.next_due.cmp(&b.next_due)));
    due.into_iter()
        .take(budget)
        .map(|s| s.source.clone())
        .collect()
}

/// Next due time after a poll completes.
pub fn reschedule(state: &SourceState, now: i64) -> i64 {
    now + adaptive_interval(state.base_interval_s, state.viewers, state.activity) as i64
}

/// A viewer opening a market or layer marks its source due sooner (never later).
pub fn bump_due(next_due: i64, now: i64, soon_s: i64) -> i64 {
    (now + soon_s).min(next_due)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(source: &str, base: u32, next_due: i64, viewers: u32, activity: u32) -> SourceState {
        SourceState {
            source: source.into(),
            base_interval_s: base,
            next_due,
            viewers,
            activity,
        }
    }

    #[test]
    fn interval_shrinks_with_viewers_and_activity_but_floors() {
        assert_eq!(adaptive_interval(60, 0, 0), 60);
        assert!(adaptive_interval(60, 4, 0) < 60); // more viewers -> sooner
        assert!(adaptive_interval(60, 8, 20) < adaptive_interval(60, 8, 0)); // activity -> sooner
        assert_eq!(adaptive_interval(2, 8, 50), MIN_INTERVAL_S); // never below the floor
    }

    #[test]
    fn due_respects_budget_and_viewer_priority() {
        let states = [
            s("gdelt", 60, 100, 0, 0),
            s("coingecko", 30, 90, 5, 0), // watched
            s("usgs", 300, 200, 0, 0),    // not due
        ];
        let due = due_sources(&states, 150, 5);
        assert_eq!(due, vec!["coingecko".to_string(), "gdelt".to_string()]); // watched first, usgs excluded
        assert_eq!(due_sources(&states, 150, 1), vec!["coingecko".to_string()]);
        // budget caps
    }

    #[test]
    fn reschedule_and_bump() {
        let st = s("coingecko", 30, 100, 0, 0);
        assert_eq!(reschedule(&st, 150), 180);
        assert_eq!(bump_due(500, 150, 10), 160); // brought sooner
        assert_eq!(bump_due(155, 150, 10), 155); // never pushed later
    }
}
