//! Realtime fan-out policy (spec 0012): channel routing, conflation, and
//! backpressure. Pure so the scale behavior is unit tested; the Redis pub/sub
//! gateway and the WebSocket sockets are the IO wired at deploy. One subscription
//! per channel fans out to every viewer; a burst conflates to the latest for
//! stateful channels, and a slow client's queue drops oldest rather than blocking.

pub mod bus;
pub mod healing;
pub mod mapcache;
pub mod viewers;
pub mod ws;

#[derive(Debug, Clone, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize)]
pub enum Channel {
    /// Latest odds for a market (stateful: conflate to newest).
    MarketOdds(u64),
    /// Live viewer count for a market (stateful).
    ViewerCount(u64),
    /// Presence roster for a room (stateful).
    Presence(String),
    /// Trade stream for a market (event: never conflate).
    Trades(u64),
    /// Chat messages for a room (event).
    Chat(String),
    /// Market lifecycle events (event).
    Lifecycle(u64),
    /// A wallet's portfolio changed (stateful: the latest change marker; the web refetches).
    UserPortfolio(String),
    /// A user's new notifications (event), keyed by the user id and served only to a
    /// socket signed in as that user (spec 0019 AC-23, spec 0020 AC-21).
    Inbox(String),
}

impl Channel {
    /// A stateful channel carries a latest-value snapshot; an event channel a log.
    pub fn is_conflatable(&self) -> bool {
        matches!(
            self,
            Channel::MarketOdds(_)
                | Channel::ViewerCount(_)
                | Channel::Presence(_)
                | Channel::UserPortfolio(_)
        )
    }

    /// The pub/sub topic key (spec 0012 grammar: `market:{id}:<sub>`, `room:{room}:<sub>`).
    pub fn key(&self) -> String {
        match self {
            Channel::MarketOdds(id) => format!("market:{id}:odds"),
            Channel::ViewerCount(id) => format!("market:{id}:viewers"),
            Channel::Trades(id) => format!("market:{id}:trades"),
            Channel::Lifecycle(id) => format!("market:{id}:lifecycle"),
            Channel::Presence(room) => format!("room:{room}:presence"),
            Channel::Chat(room) => format!("room:{room}:chat"),
            Channel::UserPortfolio(wallet) => format!("user:{wallet}:portfolio"),
            Channel::Inbox(user) => format!("inbox:{user}"),
        }
    }

    /// Parse a topic key back into a channel (inverse of `key`).
    pub fn parse(key: &str) -> Option<Channel> {
        // A user's inbox (spec 0020 AC-21): the id itself has colons (`did:privy:...`).
        if let Some(user) = key.strip_prefix("inbox:") {
            let ok =
                !user.is_empty() && user.len() <= 128 && user.bytes().all(|b| b.is_ascii_graphic());
            return ok.then(|| Channel::Inbox(user.to_string()));
        }
        let parts: Vec<&str> = key.split(':').collect();
        match parts.as_slice() {
            ["market", id, "odds"] => id.parse().ok().map(Channel::MarketOdds),
            ["market", id, "viewers"] => id.parse().ok().map(Channel::ViewerCount),
            ["market", id, "trades"] => id.parse().ok().map(Channel::Trades),
            ["market", id, "lifecycle"] => id.parse().ok().map(Channel::Lifecycle),
            ["room", room, "presence"] => Some(Channel::Presence((*room).to_string())),
            ["room", room, "chat"] => Some(Channel::Chat((*room).to_string())),
            ["user", wallet, "portfolio"] => Some(Channel::UserPortfolio((*wallet).to_string())),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct Update {
    pub channel: Channel,
    pub seq: u64,
    pub payload: String,
}

/// Coalesce a burst: for conflatable channels keep only the highest-seq update;
/// event channels keep every update in order. Reduces a flood to what a client
/// actually needs to render (spec 0012 conflation).
pub fn conflate(updates: Vec<Update>) -> Vec<Update> {
    use std::collections::HashMap;
    let mut latest: HashMap<Channel, usize> = HashMap::new();
    let mut out: Vec<Update> = Vec::new();
    for u in updates {
        if u.channel.is_conflatable() {
            if let Some(&idx) = latest.get(&u.channel) {
                if out[idx].seq <= u.seq {
                    out[idx] = u; // replace with the newer snapshot
                }
            } else {
                latest.insert(u.channel.clone(), out.len());
                out.push(u);
            }
        } else {
            out.push(u);
        }
    }
    out
}

/// A per-client bounded send queue with a drop-oldest policy (backpressure): a
/// slow client never blocks the fan-out; it loses stale frames, not the newest.
#[derive(Debug)]
pub struct BoundedQueue {
    cap: usize,
    items: std::collections::VecDeque<Update>,
    pub dropped: u64,
    /// Set when a dropped frame was an EVENT (non-conflatable) update: the client has
    /// missed a trade/chat/lifecycle event and must resync (spec 0012). A dropped
    /// conflatable snapshot is fine (the newer one carries the full state).
    gap: bool,
}

impl BoundedQueue {
    pub fn new(cap: usize) -> Self {
        Self {
            cap,
            items: std::collections::VecDeque::new(),
            dropped: 0,
            gap: false,
        }
    }

    pub fn push(&mut self, u: Update) {
        if self.items.len() >= self.cap {
            if let Some(evicted) = self.items.pop_front() {
                self.dropped += 1;
                if !evicted.channel.is_conflatable() {
                    self.gap = true; // an event was lost: the reader must be told to resync
                }
            }
        }
        self.items.push_back(u);
    }

    /// True if an event frame was dropped since the last `take_gap`. The fan-out sends
    /// a gap control frame (and may disconnect a hopelessly slow client) on a gap.
    pub fn take_gap(&mut self) -> bool {
        std::mem::replace(&mut self.gap, false)
    }

    pub fn drain(&mut self) -> Vec<Update> {
        self.items.drain(..).collect()
    }

    pub fn len(&self) -> usize {
        self.items.len()
    }

    pub fn is_empty(&self) -> bool {
        self.items.is_empty()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn u(ch: Channel, seq: u64) -> Update {
        Update {
            channel: ch,
            seq,
            payload: format!("p{seq}"),
        }
    }

    #[test]
    fn channel_keys_and_conflatability() {
        assert_eq!(Channel::MarketOdds(7).key(), "market:7:odds");
        assert_eq!(Channel::Trades(7).key(), "market:7:trades");
        assert_eq!(Channel::Chat("global".into()).key(), "room:global:chat");
        assert!(Channel::MarketOdds(7).is_conflatable());
        assert!(!Channel::Trades(7).is_conflatable());
    }

    #[test]
    fn channel_key_round_trips_through_parse() {
        for ch in [
            Channel::MarketOdds(3),
            Channel::Trades(3),
            Channel::ViewerCount(3),
            Channel::Lifecycle(3),
            Channel::Presence("r".into()),
            Channel::Chat("r".into()),
        ] {
            assert_eq!(Channel::parse(&ch.key()), Some(ch));
        }
        assert_eq!(Channel::parse("bogus:key"), None);
        // A user's inbox (spec 0020 AC-21): the rest of the key is the user id.
        let inbox = Channel::Inbox("did:privy:cm1abc".into());
        assert_eq!(inbox.key(), "inbox:did:privy:cm1abc");
        assert_eq!(Channel::parse(&inbox.key()), Some(inbox.clone()));
        assert!(!inbox.is_conflatable());
        assert_eq!(Channel::parse("inbox:"), None);
        assert_eq!(Channel::parse("inbox:has space"), None);
        assert_eq!(Channel::parse(&format!("inbox:{}", "x".repeat(129))), None);
    }

    #[test]
    fn dropping_an_event_frame_flags_a_gap_but_dropping_odds_does_not() {
        let mut q = BoundedQueue::new(1);
        q.push(u(Channel::MarketOdds(1), 1));
        q.push(u(Channel::MarketOdds(1), 2)); // evicts an odds snapshot: no gap
        assert!(!q.take_gap());
        let mut q2 = BoundedQueue::new(1);
        q2.push(u(Channel::Trades(1), 1));
        q2.push(u(Channel::Trades(1), 2)); // evicts a trade event: gap
        assert!(q2.take_gap());
        assert!(!q2.take_gap()); // cleared after taking
    }

    #[test]
    fn conflation_keeps_latest_odds_but_all_trades() {
        let burst = vec![
            u(Channel::MarketOdds(1), 1),
            u(Channel::Trades(1), 1),
            u(Channel::MarketOdds(1), 2),
            u(Channel::MarketOdds(1), 3),
            u(Channel::Trades(1), 2),
        ];
        let out = conflate(burst);
        let odds: Vec<_> = out
            .iter()
            .filter(|x| matches!(x.channel, Channel::MarketOdds(_)))
            .collect();
        let trades: Vec<_> = out
            .iter()
            .filter(|x| matches!(x.channel, Channel::Trades(_)))
            .collect();
        assert_eq!(odds.len(), 1);
        assert_eq!(odds[0].seq, 3); // only the newest odds survive
        assert_eq!(trades.len(), 2); // every trade kept
    }

    #[test]
    fn bounded_queue_drops_oldest_under_pressure() {
        let mut q = BoundedQueue::new(2);
        q.push(u(Channel::MarketOdds(1), 1));
        q.push(u(Channel::MarketOdds(1), 2));
        q.push(u(Channel::MarketOdds(1), 3)); // evicts seq 1
        assert_eq!(q.len(), 2);
        assert_eq!(q.dropped, 1);
        let drained = q.drain();
        assert_eq!(drained[0].seq, 2);
        assert_eq!(drained[1].seq, 3);
    }
}
