//! A Redis connection that heals itself. redis-rs's ConnectionManager reconnects only
//! after an IO error: a reconnect that ends with another error (a restarting Redis
//! answering LOADING) stays cached as its connection for good, and every later
//! command fails. On Railway (2026-09-25) that silently stopped the map caches and
//! the tracks until the engine restarted. Right after a restart the private DNS name
//! can still point at the dead container, so every connect gets a 5 second limit and
//! every answer 10 seconds (without them one attempt hung for two minutes, six times).
//! A watchdog pings every 15 seconds (5 seconds at most) and swaps in a fresh manager
//! after two failed pings in a row.
use std::sync::{Arc, RwLock};
use std::time::Duration;

use redis::aio::{ConnectionManager, ConnectionManagerConfig};

const PING_EVERY: Duration = Duration::from_secs(15);
const PING_WAIT: Duration = Duration::from_secs(5);
const CONNECT_WAIT: Duration = Duration::from_secs(5);
const ANSWER_WAIT: Duration = Duration::from_secs(10);
const RETRIES: usize = 3;
/// Failed pings in a row before the manager is replaced.
pub const MISSES_TO_REPLACE: u32 = 2;

#[derive(Clone)]
pub struct Healing {
    client: redis::Client,
    current: Arc<RwLock<ConnectionManager>>,
}

/// The failed pings in a row after one more ping.
pub fn next_misses(misses: u32, ok: bool) -> u32 {
    if ok {
        0
    } else {
        misses + 1
    }
}

impl Healing {
    fn config() -> ConnectionManagerConfig {
        ConnectionManagerConfig::new()
            .set_connection_timeout(CONNECT_WAIT)
            .set_response_timeout(ANSWER_WAIT)
            .set_number_of_retries(RETRIES)
    }

    /// Connect and start the watchdog.
    pub async fn connect(client: redis::Client) -> redis::RedisResult<Self> {
        let manager = client
            .get_connection_manager_with_config(Self::config())
            .await?;
        let healing = Self {
            client,
            current: Arc::new(RwLock::new(manager)),
        };
        tokio::spawn(healing.clone().watch());
        Ok(healing)
    }

    /// The current connection (cheap: a clone of the shared manager).
    pub fn conn(&self) -> ConnectionManager {
        match self.current.read() {
            Ok(m) => m.clone(),
            Err(poisoned) => poisoned.into_inner().clone(),
        }
    }

    async fn watch(self) {
        let mut misses = 0u32;
        loop {
            tokio::time::sleep(PING_EVERY).await;
            let mut c = self.conn();
            let ping = redis::cmd("PING");
            let ok = matches!(
                tokio::time::timeout(PING_WAIT, ping.query_async::<String>(&mut c)).await,
                Ok(Ok(_))
            );
            misses = next_misses(misses, ok);
            if misses < MISSES_TO_REPLACE {
                continue;
            }
            match self
                .client
                .get_connection_manager_with_config(Self::config())
                .await
            {
                Ok(fresh) => {
                    if let Ok(mut current) = self.current.write() {
                        *current = fresh;
                    }
                    misses = 0;
                    tracing::warn!("redis: connection replaced after failed pings");
                }
                Err(e) => tracing::warn!(error = %e, "redis: reconnect failed; retrying"),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn two_failed_pings_in_a_row_replace_the_connection_and_a_good_one_resets() {
        let one = next_misses(0, false);
        assert_eq!(one, 1);
        assert!(one < MISSES_TO_REPLACE);
        assert_eq!(next_misses(one, false), MISSES_TO_REPLACE);
        assert_eq!(next_misses(one, true), 0);
    }
}
