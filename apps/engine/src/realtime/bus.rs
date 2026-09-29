//! The realtime bus (spec 0012, spec 0016 slice 12): an in-process broadcast fan
//! out, bridged to Redis pub/sub when `REDIS_URL` is set so several instances share
//! one stream, plus the write through snapshot cache: every state channel's latest
//! value is kept (in Redis under `snap:{channel}` with a safety net TTL, and in
//! memory) so a subscriber gets a version stamped snapshot before any delta (AC-3)
//! and a reconnect reads warm Redis rather than Postgres. `cache_put`/`cache_get`
//! hold the map layer snapshots the web's map routes read first.
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures_util::StreamExt;
use tokio::sync::broadcast;

use super::healing::Healing;
use super::viewers::ViewerCounts;
use super::{Channel, Update};

/// A state channel's latest value with its version (slot or sequence).
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct Snapshot {
    pub version: u64,
    pub state: String,
}

/// Write snap:{key} unless it already holds a newer version (atomic in Redis).
const SNAP_IF_NEWER: &str = r#"
local cur = redis.call('GET', KEYS[1])
if cur then
  local ok, snap = pcall(cjson.decode, cur)
  if ok and type(snap) == 'table' and tonumber(snap.version) and tonumber(snap.version) > tonumber(ARGV[2]) then
    return 0
  end
end
redis.call('SET', KEYS[1], ARGV[1], 'EX', ARGV[3])
return 1
"#;

/// The Redis topics every instance listens on: one per channel family of
/// `Channel::key`. A publish into Redis reaches sockets only through these, so a
/// family missing here is silently never delivered (the inbox once was).
const TOPIC_PATTERNS: [&str; 4] = ["market:*", "room:*", "user:*", "inbox:*"];

#[derive(Clone)]
pub struct Bus {
    tx: broadcast::Sender<Update>,
    redis: Option<Healing>,
    latest: Arc<Mutex<HashMap<String, Snapshot>>>,
    snapshot_ttl_secs: u64,
    viewers: Arc<Mutex<ViewerCounts>>,
}

fn remember(latest: &Mutex<HashMap<String, Snapshot>>, update: &Update) {
    if !update.channel.is_conflatable() {
        return;
    }
    if let Ok(mut m) = latest.lock() {
        let key = update.channel.key();
        let newer = m.get(&key).map(|s| update.seq >= s.version).unwrap_or(true);
        if newer {
            m.insert(
                key,
                Snapshot {
                    version: update.seq,
                    state: update.payload.clone(),
                },
            );
        }
    }
}

impl Bus {
    /// A single-instance bus (no Redis): publishes go straight to local subscribers.
    pub fn in_process(capacity: usize) -> Self {
        let (tx, _rx) = broadcast::channel(capacity);
        Self {
            tx,
            redis: None,
            latest: Arc::new(Mutex::new(HashMap::new())),
            snapshot_ttl_secs: 3_600,
            viewers: Arc::new(Mutex::new(ViewerCounts::default())),
        }
    }

    /// Bridge to Redis: publishes go to Redis, and a subscriber task feeds every
    /// instance's local broadcast (including this one), so delivery is once per event.
    pub async fn with_redis(
        capacity: usize,
        url: &str,
        snapshot_ttl_secs: u64,
    ) -> redis::RedisResult<Self> {
        let (tx, _rx) = broadcast::channel(capacity);
        let client = redis::Client::open(url)?;
        let healing = Healing::connect(client.clone()).await?;
        let latest: Arc<Mutex<HashMap<String, Snapshot>>> = Arc::new(Mutex::new(HashMap::new()));

        let forward = tx.clone();
        let remembered = latest.clone();
        tokio::spawn(async move {
            loop {
                // A connect to a restarting Redis can hang for minutes without a limit.
                let connect =
                    tokio::time::timeout(Duration::from_secs(10), client.get_async_pubsub()).await;
                match connect.unwrap_or_else(|_| {
                    Err(redis::RedisError::from((
                        redis::ErrorKind::IoError,
                        "pubsub connect timed out",
                    )))
                }) {
                    Ok(mut pubsub) => {
                        for pattern in TOPIC_PATTERNS {
                            let _ = pubsub.psubscribe(pattern).await;
                        }
                        let mut stream = pubsub.on_message();
                        while let Some(msg) = stream.next().await {
                            if let Ok(payload) = msg.get_payload::<String>() {
                                if let Ok(update) = serde_json::from_str::<Update>(&payload) {
                                    remember(&remembered, &update);
                                    let _ = forward.send(update);
                                }
                            }
                        }
                        tracing::warn!("redis pubsub stream ended; reconnecting");
                    }
                    Err(e) => tracing::warn!(error = %e, "redis pubsub connect failed; retrying"),
                }
                tokio::time::sleep(Duration::from_secs(2)).await;
            }
        });
        Ok(Self {
            tx,
            redis: Some(healing),
            latest,
            snapshot_ttl_secs,
            viewers: Arc::new(Mutex::new(ViewerCounts::default())),
        })
    }

    pub fn subscribe(&self) -> broadcast::Receiver<Update> {
        self.tx.subscribe()
    }

    /// Publish one update. With Redis, it round-trips through Redis (so all instances
    /// see it once) and a state channel's value is written through to `snap:{key}`;
    /// without, it goes straight to local subscribers. The in memory latest value is
    /// kept either way.
    pub async fn publish(&self, update: Update) {
        remember(&self.latest, &update);
        if let Some(mut r) = self.conn() {
            if update.channel.is_conflatable() {
                let snap = Snapshot {
                    version: update.seq,
                    state: update.payload.clone(),
                };
                if let Ok(json) = serde_json::to_string(&snap) {
                    // Same rule as the memory copy (remember): an older version never
                    // replaces a newer one, e.g. a late finalized trade frame after the
                    // chain sync's confirmed read.
                    let written: Result<i64, redis::RedisError> = redis::Script::new(SNAP_IF_NEWER)
                        .key(format!("snap:{}", update.channel.key()))
                        .arg(json)
                        .arg(update.seq)
                        .arg(self.snapshot_ttl_secs)
                        .invoke_async(&mut r)
                        .await;
                    if let Err(e) = written {
                        tracing::warn!(channel = %update.channel.key(), error = %e, "bus: snapshot write failed");
                    }
                }
            }
            let published: Result<(), redis::RedisError> = match serde_json::to_string(&update) {
                Ok(payload) => {
                    redis::cmd("PUBLISH")
                        .arg(update.channel.key())
                        .arg(payload)
                        .query_async(&mut r)
                        .await
                }
                Err(_) => Ok(()),
            };
            // Redis is down or reconnecting: this instance's clients still get the update.
            if let Err(e) = published {
                tracing::warn!(channel = %update.channel.key(), error = %e, "bus: publish failed; delivering locally");
                let _ = self.tx.send(update);
            }
        } else {
            let _ = self.tx.send(update);
        }
    }

    /// The latest value of a state channel: Redis first (warm across instances and
    /// restarts), else what this process saw.
    pub async fn snapshot(&self, key: &str) -> Option<Snapshot> {
        if let Some(mut r) = self.conn() {
            let got: Result<Option<String>, redis::RedisError> = redis::cmd("GET")
                .arg(format!("snap:{key}"))
                .query_async(&mut r)
                .await;
            if let Ok(Some(json)) = got {
                if let Ok(s) = serde_json::from_str::<Snapshot>(&json) {
                    return Some(s);
                }
            }
        }
        self.latest.lock().ok().and_then(|m| m.get(key).cloned())
    }

    /// Write a large snapshot blob (a whole map layer) with a TTL; a no op without Redis.
    pub async fn cache_put(&self, key: &str, value: &str, ttl_secs: u64) -> bool {
        let Some(mut r) = self.conn() else {
            return false;
        };
        redis::cmd("SET")
            .arg(key)
            .arg(value)
            .arg("EX")
            .arg(ttl_secs)
            .query_async::<()>(&mut r)
            .await
            .is_ok()
    }

    /// Write a binary blob (a gzipped map layer) with a TTL; a no op without Redis.
    pub async fn cache_put_bytes(&self, key: &str, value: &[u8], ttl_secs: u64) -> bool {
        let Some(mut r) = self.conn() else {
            return false;
        };
        redis::cmd("SET")
            .arg(key)
            .arg(value)
            .arg("EX")
            .arg(ttl_secs)
            .query_async::<()>(&mut r)
            .await
            .is_ok()
    }

    /// Extend a cached key's life; false when the key is gone (or there is no Redis).
    pub async fn cache_touch(&self, key: &str, ttl_secs: u64) -> bool {
        let Some(mut r) = self.conn() else {
            return false;
        };
        matches!(
            redis::cmd("EXPIRE")
                .arg(key)
                .arg(ttl_secs)
                .query_async::<i64>(&mut r)
                .await,
            Ok(1)
        )
    }

    pub async fn cache_get(&self, key: &str) -> Option<String> {
        let mut r = self.conn()?;
        redis::cmd("GET")
            .arg(key)
            .query_async::<Option<String>>(&mut r)
            .await
            .ok()
            .flatten()
    }

    /// A connection started (`join`) or stopped watching market `id`: publish the
    /// new viewer count on `market:{id}:viewers` (spec 0019 AC-1).
    pub async fn viewer_change(&self, id: u64, join: bool) {
        let now_ms = chrono::Utc::now().timestamp_millis().max(0) as u64;
        let changed = self.viewers.lock().ok().map(|mut v| {
            if join {
                v.join(id, now_ms)
            } else {
                v.leave(id, now_ms)
            }
        });
        if let Some((count, seq)) = changed {
            self.publish(Update {
                channel: Channel::ViewerCount(id),
                seq,
                payload: serde_json::json!({ "count": count }).to_string(),
            })
            .await;
        }
    }

    /// Every market's viewer count (the `/viewers` route for the market cards).
    pub fn viewer_counts(&self) -> HashMap<u64, usize> {
        self.viewers.lock().map(|v| v.all()).unwrap_or_default()
    }

    pub fn has_redis(&self) -> bool {
        self.redis.is_some()
    }

    /// The shared Redis connection (the map tracks write through it).
    /// The shared, self healing Redis connection (the map tracks write through it).
    pub fn redis(&self) -> Option<Healing> {
        self.redis.clone()
    }

    fn conn(&self) -> Option<redis::aio::ConnectionManager> {
        self.redis.as_ref().map(Healing::conn)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::realtime::Channel;

    /// One channel of every kind. The match fails to compile when a kind is added,
    /// so the new kind gets an example here and the pattern check below covers it.
    fn one_of_each_kind() -> Vec<Channel> {
        let all = vec![
            Channel::MarketOdds(7),
            Channel::ViewerCount(7),
            Channel::Presence("global".into()),
            Channel::Trades(7),
            Channel::Chat("global".into()),
            Channel::Lifecycle(7),
            Channel::UserPortfolio("Wallet111".into()),
            Channel::Inbox("did:privy:abc".into()),
        ];
        for c in &all {
            match c {
                Channel::MarketOdds(_)
                | Channel::ViewerCount(_)
                | Channel::Presence(_)
                | Channel::Trades(_)
                | Channel::Chat(_)
                | Channel::Lifecycle(_)
                | Channel::UserPortfolio(_)
                | Channel::Inbox(_) => {}
            }
        }
        all
    }

    #[test]
    fn every_channel_kind_is_on_a_subscribed_redis_topic() {
        for c in one_of_each_kind() {
            let key = c.key();
            assert!(
                TOPIC_PATTERNS
                    .iter()
                    .any(|p| key.starts_with(p.trim_end_matches('*'))),
                "{key} is published into Redis but no instance subscribes to it"
            );
        }
    }

    #[tokio::test]
    async fn an_in_process_bus_keeps_the_latest_state_per_channel_and_ignores_older_versions() {
        let bus = Bus::in_process(8);
        bus.publish(Update {
            channel: Channel::MarketOdds(7),
            seq: 10,
            payload: "a".into(),
        })
        .await;
        bus.publish(Update {
            channel: Channel::MarketOdds(7),
            seq: 12,
            payload: "b".into(),
        })
        .await;
        bus.publish(Update {
            channel: Channel::MarketOdds(7),
            seq: 11,
            payload: "stale".into(),
        })
        .await;
        assert_eq!(
            bus.snapshot("market:7:odds").await,
            Some(Snapshot {
                version: 12,
                state: "b".into()
            })
        );
        // Event channels carry no snapshot.
        bus.publish(Update {
            channel: Channel::Trades(7),
            seq: 13,
            payload: "t".into(),
        })
        .await;
        assert_eq!(bus.snapshot("market:7:trades").await, None);
        assert!(!bus.cache_put("map:x", "y", 10).await);
        assert_eq!(bus.cache_get("map:x").await, None);
    }
}
