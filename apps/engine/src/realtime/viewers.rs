//! Live viewers per market (spec 0019 AC-1): a WebSocket connection counts once per
//! market while it subscribes any channel of that market (`market:{id}:*`); the count
//! goes out on `market:{id}:viewers` whenever it changes, and `/viewers` serves all
//! counts for the market cards. Pure bookkeeping here; the socket loop drives it.
use std::collections::HashMap;

/// The market a channel key belongs to (`market:{id}:<sub>`).
pub fn market_of(key: &str) -> Option<u64> {
    let mut parts = key.split(':');
    match (parts.next(), parts.next(), parts.next(), parts.next()) {
        (Some("market"), Some(id), Some(_), None) => id.parse().ok(),
        _ => None,
    }
}

#[derive(Debug, Default)]
pub struct ViewerCounts {
    counts: HashMap<u64, usize>,
    seq: u64,
}

impl ViewerCounts {
    /// One more connection watches `id`; returns the new count and a version.
    pub fn join(&mut self, id: u64, now_ms: u64) -> (usize, u64) {
        let n = self.counts.entry(id).or_insert(0);
        *n += 1;
        let n = *n;
        (n, self.next_seq(now_ms))
    }

    /// One connection stopped watching `id`; returns the new count and a version.
    pub fn leave(&mut self, id: u64, now_ms: u64) -> (usize, u64) {
        let n = match self.counts.get_mut(&id) {
            Some(n) if *n > 1 => {
                *n -= 1;
                *n
            }
            _ => {
                self.counts.remove(&id);
                0
            }
        };
        (n, self.next_seq(now_ms))
    }

    /// Every market with at least one viewer.
    pub fn all(&self) -> HashMap<u64, usize> {
        self.counts.clone()
    }

    /// Versions only grow, so a late frame never replaces a newer count.
    fn next_seq(&mut self, now_ms: u64) -> u64 {
        self.seq = now_ms.max(self.seq + 1);
        self.seq
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_channel_key_names_its_market() {
        assert_eq!(market_of("market:7:odds"), Some(7));
        assert_eq!(
            market_of("market:4503599627370795:viewers"),
            Some(4_503_599_627_370_795)
        );
        assert_eq!(market_of("room:7:chat"), None);
        assert_eq!(market_of("market:x:odds"), None);
        assert_eq!(market_of("market:7"), None);
    }

    #[test]
    fn counts_rise_and_fall_per_market_with_growing_versions() {
        let mut v = ViewerCounts::default();
        assert_eq!(v.join(7, 1_000), (1, 1_000));
        assert_eq!(v.join(7, 1_000), (2, 1_001));
        assert_eq!(v.join(9, 900), (1, 1_002));
        assert_eq!(v.leave(7, 2_000), (1, 2_000));
        assert_eq!(v.leave(7, 2_000), (0, 2_001));
        assert_eq!(v.leave(7, 2_000).0, 0, "never below zero");
        assert_eq!(v.all(), HashMap::from([(9, 1)]));
    }
}
