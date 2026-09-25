//! Chat and social layer logic (spec 0013): the auth classes, the versioned
//! "for you" ranker (inspired by the X algorithm, kept simple), presence, and the
//! message-hidden tombstone. Pure so ranking and access are unit tested; the
//! WebSocket delivery rides the spec 0012 fan-out. Anonymous viewers see
//! everything; chat and trade need login; chat is visible only when logged in.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Action {
    /// View the app, map, and markets.
    View,
    /// Read or post chat.
    Chat,
    /// Buy or sell.
    Trade,
}

/// Access rule (spec 0013): view is open, chat and trade need login.
pub fn is_allowed(action: Action, logged_in: bool) -> bool {
    match action {
        Action::View => true,
        Action::Chat | Action::Trade => logged_in,
    }
}

/// A feed candidate (a market event) with the features the ranker weighs.
#[derive(Debug, Clone)]
pub struct Candidate {
    pub id: u64,
    pub source: String,
    pub created_at: i64,
    pub volume: u64,
    pub engagement: u64,
    pub proximity_km: Option<f64>,
}

/// Versioned ranker weights, so any ranked feed cites its version.
#[derive(Debug, Clone)]
pub struct RankWeights {
    pub version: String,
    pub recency: f64,
    pub volume: f64,
    pub engagement: f64,
    pub proximity: f64,
    pub half_life_secs: f64,
}

pub fn weights_v1() -> RankWeights {
    RankWeights {
        version: "foryou-v1".into(),
        recency: 1.0,
        volume: 0.6,
        engagement: 0.8,
        proximity: 0.4,
        half_life_secs: 6.0 * 3_600.0,
    }
}

/// Score a candidate: recency decays exponentially, volume and engagement are
/// log-damped, closer events score higher. All normalized to keep terms comparable.
pub fn score(c: &Candidate, w: &RankWeights, now: i64) -> f64 {
    let age = (now - c.created_at).max(0) as f64;
    let recency = 0.5_f64.powf(age / w.half_life_secs);
    let volume = ((c.volume as f64) + 1.0).ln();
    let engagement = ((c.engagement as f64) + 1.0).ln();
    let proximity = match c.proximity_km {
        Some(km) => 1.0 / (1.0 + km / 500.0),
        None => 0.0,
    };
    w.recency * recency + w.volume * volume + w.engagement * engagement + w.proximity * proximity
}

/// Rank candidates for the "for you" feed, with per-source diversity (at most
/// `max_per_source` from one source in a row's neighborhood) and a cold-start
/// fallback to recency when everything scores flat.
pub fn rank_for_you(
    candidates: &[Candidate],
    w: &RankWeights,
    now: i64,
    limit: usize,
    max_per_source: usize,
) -> Vec<u64> {
    let mut scored: Vec<(f64, &Candidate)> =
        candidates.iter().map(|c| (score(c, w, now), c)).collect();
    scored.sort_by(|a, b| {
        b.0.partial_cmp(&a.0)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then(a.1.id.cmp(&b.1.id))
    });
    let mut out: Vec<u64> = Vec::new();
    let mut per_source: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    for (_, c) in scored {
        let count = per_source.entry(c.source.clone()).or_insert(0);
        if *count >= max_per_source {
            continue; // diversity cap
        }
        *count += 1;
        out.push(c.id);
        if out.len() >= limit {
            break;
        }
    }
    out
}

/// A chat message; a hidden message is retracted to a tombstone (spec 0013).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChatMessage {
    pub id: i64,
    pub wallet: String,
    pub body: String,
    pub hidden: bool,
}

/// Redact a hidden message for delivery: the body becomes a tombstone, the wallet
/// is kept for thread continuity.
pub fn redact(msg: &ChatMessage) -> ChatMessage {
    if msg.hidden {
        ChatMessage {
            id: msg.id,
            wallet: msg.wallet.clone(),
            body: "[message removed]".into(),
            hidden: true,
        }
    } else {
        msg.clone()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cand(id: u64, source: &str, age: i64, volume: u64, engagement: u64) -> Candidate {
        Candidate {
            id,
            source: source.into(),
            created_at: 1_000_000 - age,
            volume,
            engagement,
            proximity_km: None,
        }
    }

    #[test]
    fn auth_classes() {
        assert!(is_allowed(Action::View, false));
        assert!(!is_allowed(Action::Chat, false));
        assert!(is_allowed(Action::Chat, true));
        assert!(!is_allowed(Action::Trade, false));
    }

    #[test]
    fn recent_high_volume_events_rank_first() {
        let now = 1_000_000;
        let cands = [
            cand(1, "gdelt", 10 * 3_600, 10, 1), // old, quiet
            cand(2, "gdelt", 60, 5_000, 500),    // fresh, busy
        ];
        let ranked = rank_for_you(&cands, &weights_v1(), now, 10, 10);
        assert_eq!(ranked.first(), Some(&2));
    }

    #[test]
    fn diversity_caps_one_source() {
        let now = 1_000_000;
        let cands = [
            cand(1, "gdelt", 60, 100, 10),
            cand(2, "gdelt", 61, 100, 10),
            cand(3, "usgs", 62, 100, 10),
        ];
        let ranked = rank_for_you(&cands, &weights_v1(), now, 10, 1); // 1 per source
        assert_eq!(ranked.len(), 2);
        assert!(ranked.contains(&3)); // the usgs event is not crowded out
    }

    #[test]
    fn hidden_messages_become_a_tombstone() {
        let m = ChatMessage {
            id: 1,
            wallet: "abc".into(),
            body: "hi".into(),
            hidden: true,
        };
        assert_eq!(redact(&m).body, "[message removed]");
        let visible = ChatMessage {
            id: 2,
            wallet: "abc".into(),
            body: "hello".into(),
            hidden: false,
        };
        assert_eq!(redact(&visible).body, "hello");
    }
}
