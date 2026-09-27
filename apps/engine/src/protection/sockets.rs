//! Socket limits (spec 0020 AC-20, the realtime child): open sockets per IP in Redis
//! (heartbeat scores, so a crashed instance's sockets age out on their own), and the
//! per socket rules in process: the subscribe rate and the message sizes. A breach
//! closes the socket with 1008 in enforce mode and is only recorded in observe mode;
//! every abuse breach adds to `wsabuse:{ipKey}`, and the third within 10 minutes is
//! one strike.
use std::collections::VecDeque;
use std::sync::atomic::{AtomicU64, Ordering};

use redis::aio::ConnectionManager;

use super::bans::{count, Mode, Offense};
use super::events::{record, Event, Seen};

pub const MAX_SOCKETS_PER_IP: u64 = 20;
pub const SOCKET_TTL_MS: i64 = 90_000;
pub const SUBSCRIBE_MESSAGES: usize = 60;
pub const SUBSCRIBE_WINDOW_MS: i64 = 10_000;
pub const MAX_TEXT: usize = 4 * 1024;
pub const MAX_AUTH_TEXT: usize = 16 * 1024;
const ABUSE_CLOSES_PER_STRIKE: u64 = 3;
const ABUSE_WINDOW_MS: i64 = 600_000;

/// Keeps two breaches in the same millisecond apart in `wsabuse`.
static ABUSE_SEQ: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Breach {
    TooManyConnections,
    SubscribeRate,
    TooManySubscriptions,
    MessageTooLarge,
    BadMessage,
}

impl Breach {
    /// The close reason and the event's rule.
    pub fn reason(self) -> &'static str {
        match self {
            Self::TooManyConnections => "too_many_connections",
            Self::SubscribeRate => "subscribe_rate",
            Self::TooManySubscriptions => "too_many_subscriptions",
            Self::MessageTooLarge => "message_too_large",
            Self::BadMessage => "bad_message",
        }
    }

    /// Abuse counts toward a strike; too many sockets is a limit only.
    pub fn is_abuse(self) -> bool {
        self != Self::TooManyConnections
    }
}

/// One socket's subscribe and unsubscribe messages in the last 10 s.
#[derive(Debug, Default)]
pub struct SubscribeRate(VecDeque<i64>);

impl SubscribeRate {
    /// Count one message; false for the 61st within 10 s (a refused one does not count).
    pub fn hit(&mut self, now_ms: i64) -> bool {
        while self
            .0
            .front()
            .is_some_and(|t| *t <= now_ms - SUBSCRIBE_WINDOW_MS)
        {
            self.0.pop_front();
        }
        if self.0.len() >= SUBSCRIBE_MESSAGES {
            return false;
        }
        self.0.push_back(now_ms);
        true
    }
}

/// Whether a text message is too long: 4 KB, or 16 KB for an `auth` message.
pub fn too_large(len: usize, is_auth: bool) -> bool {
    len > if is_auth { MAX_AUTH_TEXT } else { MAX_TEXT }
}

/// Add a socket to its address's set and return how many are open.
pub async fn register(
    conn: &mut ConnectionManager,
    key: &str,
    id: &str,
    now_ms: i64,
) -> redis::RedisResult<u64> {
    let set = format!("ws:ip:{key}");
    let (n,): (u64,) = redis::pipe()
        .cmd("ZREMRANGEBYSCORE")
        .arg(&set)
        .arg("-inf")
        .arg(now_ms - SOCKET_TTL_MS)
        .ignore()
        .cmd("ZADD")
        .arg(&set)
        .arg(now_ms)
        .arg(id)
        .ignore()
        .cmd("ZCARD")
        .arg(&set)
        .cmd("PEXPIRE")
        .arg(&set)
        .arg(SOCKET_TTL_MS)
        .ignore()
        .query_async(conn)
        .await?;
    Ok(n)
}

/// Every ping: the socket is still alive.
pub async fn heartbeat(
    conn: &mut ConnectionManager,
    key: &str,
    id: &str,
    now_ms: i64,
) -> redis::RedisResult<()> {
    let set = format!("ws:ip:{key}");
    redis::pipe()
        .cmd("ZADD")
        .arg(&set)
        .arg(now_ms)
        .arg(id)
        .ignore()
        .cmd("PEXPIRE")
        .arg(&set)
        .arg(SOCKET_TTL_MS)
        .ignore()
        .query_async(conn)
        .await
}

/// A clean close.
pub async fn release(conn: &mut ConnectionManager, key: &str, id: &str) -> redis::RedisResult<()> {
    redis::cmd("ZREM")
        .arg(format!("ws:ip:{key}"))
        .arg(id)
        .query_async(conn)
        .await
}

/// Record a breach as a `ws` event; for abuse, count it in `wsabuse:{key}` and turn
/// the third within 10 minutes into one strike.
pub async fn breach(
    conn: &mut ConnectionManager,
    seen: &Seen,
    key: &str,
    b: Breach,
    ws_mode: Mode,
    bans_mode: Mode,
    now_ms: i64,
) -> redis::RedisResult<()> {
    let event = Event {
        ts: now_ms,
        ip: key.to_string(),
        kind: "ws",
        layer: "engine",
        mode: ws_mode.as_str(),
        rule: b.reason().to_string(),
        route: "/ws".into(),
        status: Some(match ws_mode {
            Mode::Observe => "would_limit",
            Mode::Enforce => "limited",
        }),
        detail: None,
    };
    record(conn, seen, &event, key, (now_ms / 60_000 + 1) * 60_000).await?;
    if !b.is_abuse() {
        return Ok(());
    }
    let set = format!("wsabuse:{key}");
    let (n,): (u64,) = redis::pipe()
        .cmd("ZREMRANGEBYSCORE")
        .arg(&set)
        .arg("-inf")
        .arg(now_ms - ABUSE_WINDOW_MS)
        .ignore()
        .cmd("ZADD")
        .arg(&set)
        .arg(now_ms)
        .arg(format!(
            "{now_ms}-{}",
            ABUSE_SEQ.fetch_add(1, Ordering::Relaxed)
        ))
        .ignore()
        .cmd("ZCARD")
        .arg(&set)
        .cmd("PEXPIRE")
        .arg(&set)
        .arg(ABUSE_WINDOW_MS)
        .ignore()
        .query_async(conn)
        .await?;
    if n < ABUSE_CLOSES_PER_STRIKE {
        return Ok(());
    }
    redis::cmd("DEL").arg(&set).query_async::<()>(conn).await?;
    let offense = Offense {
        source: "ws",
        layer: "engine",
        rule: b.reason(),
        route: "/ws",
        honeypot: false,
    };
    count(conn, seen, key, &offense, bans_mode, now_ms).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sixty_subscribe_messages_per_ten_seconds() {
        let mut r = SubscribeRate::default();
        for i in 0..60 {
            assert!(r.hit(1_000 + i), "message {i}");
        }
        assert!(!r.hit(1_100), "the 61st within 10 s");
        assert!(!r.hit(10_999), "a refused one does not free a slot");
        // The first slides out 10 s after it came.
        assert!(r.hit(11_000));
        assert!(!r.hit(11_000));
    }

    #[test]
    fn four_kilobytes_or_sixteen_for_auth() {
        assert!(!too_large(4096, false));
        assert!(too_large(4097, false));
        assert!(!too_large(16_384, true));
        assert!(too_large(16_385, true));
    }

    #[test]
    fn only_abuse_counts_toward_a_strike() {
        assert!(!Breach::TooManyConnections.is_abuse());
        for b in [
            Breach::SubscribeRate,
            Breach::TooManySubscriptions,
            Breach::MessageTooLarge,
            Breach::BadMessage,
        ] {
            assert!(b.is_abuse(), "{}", b.reason());
        }
        assert_eq!(Breach::SubscribeRate.reason(), "subscribe_rate");
    }
}
