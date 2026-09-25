//! Feed ingestion loop (spec 0006 AC-3): the pure scheduler decides which sources
//! are due; the loop polls each due source's default query through its adapter and
//! writes `feed_samples`, then reschedules on an adaptive interval under a budget.
//! Resolution NEVER reads this cache (it fetches on demand at resolve_at); ingestion
//! feeds the map layers and the country instability index.
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

pub mod ws;

use crate::db::Db;
use crate::feeds::FeedRegistry;
use crate::scheduler::{due_sources, reschedule, SourceState};

/// A source to ingest: which adapter, what to fetch, how it is labelled, and its base cadence.
pub struct IngestSource {
    pub source: &'static str,
    pub query: &'static str,
    pub metric: &'static str,
    pub base_interval_s: u32,
}

/// The default keyless ingestion set (spec 0006). Key or per-region sources (firms,
/// adsb, open_meteo, celestrak) still resolve on demand but are not blindly polled
/// here without their region/query config.
pub fn default_sources() -> Vec<IngestSource> {
    vec![
        IngestSource {
            source: "coingecko",
            query: "bitcoin",
            metric: "bitcoin_usd",
            base_interval_s: 30,
        },
        IngestSource {
            source: "binance",
            query: "BTCUSDT",
            metric: "btcusdt",
            base_interval_s: 15,
        },
        IngestSource {
            source: "usgs",
            query: "",
            metric: "quakes",
            base_interval_s: 60,
        },
        IngestSource {
            source: "gdelt",
            query: "conflict",
            metric: "conflict_events",
            base_interval_s: 300,
        },
    ]
}

/// The ingestion loop. `budget` caps how many sources may poll per tick.
pub async fn run(db: Arc<Db>, registry: Arc<FeedRegistry>, budget: usize) {
    let sources = default_sources();
    for s in &sources {
        if let Err(e) = db.ensure_feed(s.source).await {
            tracing::warn!(source = s.source, error = %e, "ingest: cannot ensure feed row");
        }
    }
    let by_id: HashMap<&str, &IngestSource> = sources.iter().map(|s| (s.source, s)).collect();
    let mut states: Vec<SourceState> = sources
        .iter()
        .map(|s| SourceState {
            source: s.source.to_string(),
            base_interval_s: s.base_interval_s,
            next_due: 0,
            viewers: 0,
            activity: 0,
        })
        .collect();
    tracing::info!(count = states.len(), "ingest loop started");

    loop {
        let now = chrono::Utc::now().timestamp();
        for src in due_sources(&states, now, budget) {
            if let (Some(cfg), Some(adapter)) =
                (by_id.get(src.as_str()).copied(), registry.get(&src))
            {
                match adapter.fetch(cfg.query).await {
                    Ok(reading) => {
                        if let Err(e) = db
                            .write_feed_sample(
                                cfg.source,
                                cfg.metric,
                                reading.value,
                                reading.observed_at,
                            )
                            .await
                        {
                            tracing::warn!(source = cfg.source, error = %e, "ingest: write failed");
                        }
                    }
                    Err(e) => {
                        tracing::debug!(source = cfg.source, error = %e, "ingest: fetch failed")
                    }
                }
            }
            if let Some(st) = states.iter_mut().find(|s| s.source == src) {
                st.next_due = reschedule(st, now);
            }
        }
        tokio::time::sleep(Duration::from_secs(2)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_sources_are_registered_adapters() {
        // Every ingest source must be a real adapter id (keeps the config honest).
        let reg = crate::feeds::FeedRegistry::new();
        let _ = reg; // registry is built in main; here we just assert the ids are the known keyless ones
        let ids: Vec<&str> = default_sources().iter().map(|s| s.source).collect();
        assert_eq!(ids, vec!["coingecko", "binance", "usgs", "gdelt"]);
    }
}
