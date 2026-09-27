//! Map layer ingest (spec 0016 data flow child, "ingest schedule"): every layer's
//! feed runs on its own schedule in the engine and upserts `map_events_latest`,
//! each row tagged with its country at write time; the moving layers keep their
//! recent positions in Redis only (track.rs). One `feed_jobs` row per job carries freshness: a run
//! advances `last_success_at` only when it wrote rows, two empty runs in a row set
//! `last_error = 'empty result'` (AC-7), and a failed run keeps the old rows.
//! Jobs run one request at a time with exponential backoff on 429 and 503.
pub mod advisories;
pub mod airquality;
pub mod cameras;
pub mod conflict;
pub mod eonet;
pub mod fires;
pub mod flights;
pub mod gdacs;
pub mod google_news;
pub mod gps_jam;
pub mod instability;
pub mod ioda;
pub mod news;
pub mod nhc;
pub mod quakes;
pub mod satellites;
pub mod ships;
pub mod store;
pub mod swpc;
pub mod threat;
pub mod track;
pub mod ucdp;
pub mod webz;

use std::future::Future;
use std::sync::Arc;
use std::time::Duration;

use crate::db::Db;

/// One ingested feature for a layer; `country` is filled by the runner when the
/// adapter did not set it (point in polygon on the bundled Natural Earth set).
#[derive(Clone, Debug, PartialEq)]
pub struct MapEvent {
    pub key: String,
    pub name: String,
    pub lat: f64,
    pub lon: f64,
    pub observed_at: i64,
    pub country: Option<String>,
    pub props: serde_json::Value,
}

#[derive(Debug, thiserror::Error)]
pub enum LayerError {
    #[error("http {status}: {url}")]
    Http { status: u16, url: String },
    #[error("network: {0}")]
    Network(String),
    #[error("parse: {0}")]
    Parse(String),
    #[error("db: {0}")]
    Db(String),
}

impl LayerError {
    /// 429 and 503 ask for backoff (adsb.lol answers 420 "enhance your calm" for
    /// the same thing); everything else is a plain failure.
    pub fn is_throttle(&self) -> bool {
        matches!(
            self,
            LayerError::Http {
                status: 420 | 429 | 503,
                ..
            }
        )
    }
}

/// A scheduled layer job: its `feed_jobs` key, the layer it feeds, the catalog
/// source, the cadence, the current window (read filter), the history retention,
/// and whether a run's rows are the whole current set (then rows missing from a
/// successful run are pruned: a closed EONET event, a retired camera).
#[derive(Clone, Debug)]
pub struct LayerSpec {
    pub job: &'static str,
    pub layer: &'static str,
    pub source: &'static str,
    pub interval_secs: u64,
    pub window_secs: i64,
    pub retention_secs: i64,
    pub replace_set: bool,
}

const H: i64 = 3_600;
const D: i64 = 24 * 3_600;
pub const QUAKES: LayerSpec = LayerSpec {
    job: "quakes",
    layer: "quakes",
    source: "usgs",
    interval_secs: 300,
    window_secs: D,
    retention_secs: 7 * D,
    replace_set: false,
};
pub const CONFLICT: LayerSpec = LayerSpec {
    job: "conflict",
    layer: "conflict",
    source: "gdelt",
    interval_secs: 900,
    window_secs: 7 * D,
    retention_secs: 7 * D,
    replace_set: false,
};
pub const NEWS: LayerSpec = LayerSpec {
    job: "news_rss",
    layer: "news",
    source: "rss",
    interval_secs: 300,
    window_secs: D,
    retention_secs: 7 * D,
    replace_set: false,
};
// adsb.lol throttles one client far below the spec's 20 s / 2 s cadence (420 and
// 429 even at 30 s / 4 s, measured 2026-09-22), so the military poll runs every 60 s
// and the hub round robin makes one call every 8 s (each hub every 320 s).
pub const FLIGHTS_MIL: LayerSpec = LayerSpec {
    job: "flights_military",
    layer: "flights",
    source: "adsb_lol",
    interval_secs: 60,
    window_secs: 300,
    retention_secs: H,
    replace_set: false,
};
// A civil fix lives two rounds: a round takes at least 320 s and runs longer behind
// the shared adsb.lol gate, so a one round window blanks hubs between their polls.
pub const FLIGHTS_CIVIL: LayerSpec = LayerSpec {
    job: "flights_civil",
    layer: "flights",
    source: "adsb_lol",
    interval_secs: 320,
    window_secs: 600,
    retention_secs: H,
    replace_set: false,
};
// Ships flush every 30 s, not the spec's 5 s: a ship moves a few hundred metres in
// that time, and every flush is a Postgres upsert plus a map blob rebuild. Expired
// rows of the moving layers and of fires go after an hour: no reader counts them
// past their window (fires are counted over 24 h, their window).
pub const SHIPS: LayerSpec = LayerSpec {
    job: "ships",
    layer: "ships",
    source: "aisstream",
    interval_secs: 30,
    window_secs: 30 * 60,
    retention_secs: H,
    replace_set: false,
};
pub const FIRES: LayerSpec = LayerSpec {
    job: "fires",
    layer: "fires",
    source: "firms",
    interval_secs: 600,
    window_secs: D,
    retention_secs: H,
    replace_set: false,
};
pub const VOLCANOES: LayerSpec = LayerSpec {
    job: "volcanoes",
    layer: "volcanoes",
    source: "eonet",
    interval_secs: 600,
    window_secs: 30 * D,
    retention_secs: 30 * D,
    replace_set: true,
};
pub const STORMS: LayerSpec = LayerSpec {
    job: "storms",
    layer: "storms",
    source: "eonet",
    interval_secs: 600,
    window_secs: 30 * D,
    retention_secs: 30 * D,
    replace_set: true,
};
// Space weather, tropical cyclones and disaster alerts (spec 0019 AC-4): each run
// is the source's whole current set.
pub const AURORA: LayerSpec = LayerSpec {
    job: "aurora",
    layer: "aurora",
    source: "swpc",
    interval_secs: 900,
    window_secs: 6 * H,
    retention_secs: 2 * D,
    replace_set: true,
};
pub const CYCLONES: LayerSpec = LayerSpec {
    job: "cyclones",
    layer: "cyclones",
    source: "nhc",
    interval_secs: 600,
    window_secs: D,
    retention_secs: 2 * D,
    replace_set: true,
};
pub const DISASTERS: LayerSpec = LayerSpec {
    job: "disasters",
    layer: "disasters",
    source: "gdacs",
    interval_secs: 900,
    window_secs: 7 * D,
    retention_secs: 7 * D,
    replace_set: true,
};
// The resolvable feeds of spec 0019 AC-18. Power prices keep a zone's last row for
// a day when Energy-Charts throttles; ground stops expire unless seen again.
pub const POWER_PRICES: LayerSpec = LayerSpec {
    job: "power_prices",
    layer: "power_prices",
    source: "energy_price",
    interval_secs: 3_600,
    window_secs: 26 * H,
    retention_secs: 2 * D,
    replace_set: false,
};
pub const LAUNCHES: LayerSpec = LayerSpec {
    job: "launches",
    layer: "launches",
    source: "launch",
    interval_secs: 1_800,
    window_secs: 60 * D,
    retention_secs: 60 * D,
    replace_set: true,
};
pub const OUTBREAKS: LayerSpec = LayerSpec {
    job: "outbreaks",
    layer: "outbreaks",
    source: "outbreak",
    interval_secs: 6 * 3_600,
    window_secs: 120 * D,
    retention_secs: 120 * D,
    replace_set: true,
};
pub const SANCTIONS: LayerSpec = LayerSpec {
    job: "sanctions",
    layer: "sanctions",
    source: "sanctions",
    interval_secs: 6 * 3_600,
    window_secs: 45 * D,
    retention_secs: 45 * D,
    replace_set: true,
};
pub const GROUND_STOPS: LayerSpec = LayerSpec {
    job: "ground_stops",
    layer: "ground_stops",
    source: "ground_stop",
    interval_secs: 300,
    window_secs: 600,
    retention_secs: H,
    replace_set: false,
};
// GPS interference (spec 0019 AC-21): folded from our flight rows every 15 minutes.
pub const GPS_JAM: LayerSpec = LayerSpec {
    job: "gps_jam",
    layer: "gps_jam",
    source: "gps_jam",
    interval_secs: 900,
    window_secs: 2 * H,
    retention_secs: D,
    replace_set: false,
};
// OSINT events (spec 0021): the osint module's publish pass replaces the layer every
// minute with the events active in the last 7 days (the time filter narrows it).
pub const OSINT: LayerSpec = LayerSpec {
    job: "osint",
    layer: "osint",
    source: "telegram",
    interval_secs: 60,
    window_secs: 7 * D,
    retention_secs: 7 * D,
    replace_set: true,
};
pub const AIRQUALITY: LayerSpec = LayerSpec {
    job: "airquality",
    layer: "airquality",
    source: "open_meteo_aq",
    interval_secs: 1_800,
    window_secs: 2 * H,
    retention_secs: 7 * D,
    replace_set: false,
};
pub const SATELLITES: LayerSpec = LayerSpec {
    job: "satellites",
    layer: "satellites",
    source: "celestrak",
    interval_secs: 6 * 3_600,
    window_secs: 12 * H,
    retention_secs: D,
    replace_set: true,
};
pub const CAMERAS: LayerSpec = LayerSpec {
    job: "cameras",
    layer: "cameras",
    source: "cameras",
    interval_secs: 86_400,
    window_secs: 2 * D,
    retention_secs: 2 * D,
    replace_set: true,
};

/// The user agent every public source sees. adsb.lol refuses a request without
/// one; GDACS's firewall answers 403 to a longer "; free public-data map" form.
pub const USER_AGENT: &str = "GodsEyeView/1.0 (+https://godseyeview.app)";

/// A shared HTTP client with the real user agent (the map layers and the oracle
/// feed adapters).
pub fn http() -> reqwest::Client {
    reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .timeout(Duration::from_secs(30))
        .build()
        .expect("reqwest client")
}

/// GET a URL as text, mapping status codes to the layer error kinds.
pub async fn get_text(client: &reqwest::Client, url: &str) -> Result<String, LayerError> {
    let resp = client
        .get(url)
        .send()
        .await
        .map_err(|e| LayerError::Network(e.without_url().to_string()))?;
    let status = resp.status().as_u16();
    if !(200..300).contains(&status) {
        return Err(LayerError::Http {
            status,
            // Keys ride in some URLs (FIRMS in the path, others in the query).
            url: crate::redact::redact(url),
        });
    }
    resp.text()
        .await
        .map_err(|e| LayerError::Network(e.without_url().to_string()))
}

/// GET a URL as bytes.
pub async fn get_bytes(client: &reqwest::Client, url: &str) -> Result<Vec<u8>, LayerError> {
    let resp = client
        .get(url)
        .send()
        .await
        .map_err(|e| LayerError::Network(e.without_url().to_string()))?;
    let status = resp.status().as_u16();
    if !(200..300).contains(&status) {
        return Err(LayerError::Http {
            status,
            // Keys ride in some URLs (FIRMS in the path, others in the query).
            url: crate::redact::redact(url),
        });
    }
    Ok(resp
        .bytes()
        .await
        .map_err(|e| LayerError::Network(e.without_url().to_string()))?
        .to_vec())
}

/// The backoff sleep after `failures` consecutive throttled runs: 2x, 4x, capped at 4x the interval.
pub fn backoff_secs(interval_secs: u64, throttled_runs: u32) -> u64 {
    interval_secs.saturating_mul(1u64 << throttled_runs.min(2))
}

/// Layers where an empty answer is the normal state, not a broken source: no ground
/// stop, no interference, no active storm (spec 0019 AC-18, AC-21).
pub fn empty_is_normal(job: &str) -> bool {
    matches!(job, "ground_stops" | "gps_jam" | "cyclones")
}

/// The empty result rule (AC-7): `last_error` after a run that wrote `count` rows,
/// given how many empty runs came right before it.
pub fn empty_result_error(count: usize, previous_empty_runs: u32) -> Option<&'static str> {
    if count == 0 && previous_empty_runs >= 1 {
        Some("empty result")
    } else {
        None
    }
}

/// Run one layer job forever. `fetch` returns the layer's current events (and may
/// write side tables, as the news job does); the runner tags countries, writes the
/// rows, and records the job's outcome in `feed_jobs`.
pub async fn run_layer_job<F, Fut>(db: Arc<Db>, spec: LayerSpec, fetch: F)
where
    F: Fn(Arc<Db>) -> Fut,
    Fut: Future<Output = Result<Vec<MapEvent>, LayerError>>,
{
    if let Err(e) = db.ensure_feed(spec.source).await {
        tracing::warn!(job = spec.job, error = %e, "layer job: cannot ensure the feeds row");
    }
    let mut empty_runs = 0u32;
    let mut throttled_runs = 0u32;
    loop {
        let started = std::time::Instant::now();
        let outcome = fetch(db.clone()).await;
        let sleep_secs = match outcome {
            Ok(mut events) => {
                for e in events.iter_mut() {
                    if e.country.is_none() {
                        e.country = crate::geo::country_of(e.lon, e.lat);
                    }
                }
                // A whole current set (replace_set) never expires by time: the prune
                // below retires what the source stopped listing.
                let expires = if spec.replace_set {
                    None
                } else {
                    Some(spec.window_secs)
                };
                match store::write_layer(&db, spec.layer, &events, expires).await {
                    Ok(count) => {
                        if spec.replace_set && count > 0 {
                            let keys: Vec<&str> = events.iter().map(|e| e.key.as_str()).collect();
                            match store::prune_missing(&db, spec.layer, &keys).await {
                                Ok(n) if n > 0 => tracing::info!(
                                    job = spec.job,
                                    pruned = n,
                                    "layer job: rows gone from the source"
                                ),
                                Ok(_) => {}
                                Err(e) => {
                                    tracing::warn!(job = spec.job, error = %e, "layer job: prune failed")
                                }
                            }
                        }
                        let error = if empty_is_normal(spec.job) {
                            None
                        } else {
                            empty_result_error(count, empty_runs)
                        };
                        empty_runs = if count == 0 { empty_runs + 1 } else { 0 };
                        throttled_runs = 0;
                        if let Err(e) =
                            store::job_result(&db, &spec, Some(count as i32), error).await
                        {
                            tracing::warn!(job = spec.job, error = %e, "layer job: feed_jobs write failed");
                        }
                        tracing::info!(
                            job = spec.job,
                            count,
                            ms = started.elapsed().as_millis() as u64,
                            "layer job: ok"
                        );
                        spec.interval_secs
                    }
                    Err(e) => {
                        tracing::warn!(job = spec.job, error = %e, "layer job: row write failed");
                        let _ = store::job_result(&db, &spec, None, Some(&e.to_string())).await;
                        spec.interval_secs
                    }
                }
            }
            Err(e) => {
                let msg = e.to_string();
                tracing::warn!(job = spec.job, error = %msg, "layer job: fetch failed");
                let _ = store::job_result(&db, &spec, None, Some(&msg)).await;
                if e.is_throttle() {
                    throttled_runs += 1;
                    backoff_secs(spec.interval_secs, throttled_runs)
                } else {
                    spec.interval_secs
                }
            }
        };
        tokio::time::sleep(Duration::from_secs(sleep_secs)).await;
    }
}

/// Hourly history retention per layer (spec 0016 ingest schedule, last row).
pub async fn run_retention(db: Arc<Db>, specs: Vec<LayerSpec>) {
    loop {
        for s in &specs {
            match store::retention(&db, s.layer, s.retention_secs).await {
                Ok(n) if n > 0 => tracing::info!(layer = s.layer, deleted = n, "retention"),
                Ok(_) => {}
                Err(e) => tracing::warn!(layer = s.layer, error = %e, "retention failed"),
            }
        }
        tokio::time::sleep(Duration::from_secs(3_600)).await;
    }
}

/// Spawn every layer job (spec 0016 ingest schedule) plus the instability index
/// with its headline ratings, the per country news channels and retention. `database_url` lets the
/// webz job open its own connection for its budget transaction.
pub fn spawn_all(
    db: Arc<Db>,
    database_url: String,
    ucdp_key: Option<String>,
    openrouter_key: &str,
) {
    let client = http();
    macro_rules! job {
        ($spec:expr, $fetch:expr) => {{
            let c = client.clone();
            tokio::spawn(run_layer_job(db.clone(), $spec, move |db| {
                $fetch(c.clone(), db)
            }));
        }};
    }
    job!(QUAKES, |c, _db| quakes::fetch(c));
    job!(CONFLICT, |c, _db| conflict::fetch(c));
    // UCDP joins the conflict layer when its key is set (spec 0017 AC-30).
    if let Some(key) = ucdp_key {
        let c = client.clone();
        tokio::spawn(run_layer_job(db.clone(), ucdp::SPEC, move |db| {
            ucdp::fetch(c.clone(), db, key.clone())
        }));
    }
    job!(NEWS, news::fetch);
    job!(VOLCANOES, |c, _db| eonet::fetch(c, "volcanoes", "Volcano"));
    job!(STORMS, |c, _db| eonet::fetch(
        c,
        "severeStorms",
        "Severe storm"
    ));
    job!(AURORA, |c, _db| swpc::fetch(c));
    job!(CYCLONES, |c, _db| nhc::fetch(c));
    job!(DISASTERS, |c, _db| gdacs::fetch(c));
    job!(POWER_PRICES, |c, _db| crate::sources::energy::fetch_layer(
        c
    ));
    job!(LAUNCHES, |c, _db| crate::sources::launches::fetch_layer(c));
    job!(OUTBREAKS, |c, _db| crate::sources::outbreaks::fetch_layer(
        c
    ));
    job!(SANCTIONS, |c, _db| crate::sources::sanctions::fetch_layer(
        c
    ));
    job!(GROUND_STOPS, crate::sources::ground_stops::fetch_layer);
    job!(GPS_JAM, gps_jam::fetch_layer);
    job!(AIRQUALITY, |c, _db| airquality::fetch(c));
    job!(SATELLITES, |c, _db| satellites::fetch(c));
    job!(CAMERAS, |c, _db| cameras::fetch(c));
    {
        let c = client.clone();
        let shipped = std::sync::Arc::new(std::sync::Mutex::new(fires::Shipped::default()));
        tokio::spawn(run_layer_job(db.clone(), FIRES, move |_db| {
            fires::fetch(c.clone(), shipped.clone())
        }));
    }
    flights::spawn(db.clone(), client.clone());
    ships::spawn(db.clone());
    tokio::spawn(instability::run(db.clone(), Duration::from_secs(900)));
    tokio::spawn(crate::feeds::conflict_days::run_log(db.clone()));
    tokio::spawn(advisories::run(db.clone()));
    tokio::spawn(threat::run(
        db.clone(),
        crate::jev::Jev::new(openrouter_key),
    ));
    tokio::spawn(google_news::run(db.clone()));
    tokio::spawn(webz::run(db.clone(), database_url));
    tokio::spawn(run_retention(
        db,
        vec![
            QUAKES,
            CONFLICT,
            NEWS,
            FLIGHTS_MIL,
            SHIPS,
            FIRES,
            VOLCANOES,
            STORMS,
            AURORA,
            CYCLONES,
            DISASTERS,
            POWER_PRICES,
            LAUNCHES,
            OUTBREAKS,
            SANCTIONS,
            GROUND_STOPS,
            GPS_JAM,
            OSINT,
            AIRQUALITY,
            SATELLITES,
            CAMERAS,
        ],
    ));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn backoff_doubles_then_caps_at_four_times_the_interval() {
        assert_eq!(backoff_secs(300, 1), 600);
        assert_eq!(backoff_secs(300, 2), 1_200);
        assert_eq!(backoff_secs(300, 5), 1_200);
        assert_eq!(backoff_secs(300, 0), 300);
    }

    #[test]
    fn two_empty_runs_in_a_row_mark_the_job_failed_but_one_does_not() {
        assert_eq!(empty_result_error(0, 0), None); // first empty run: keep the old rows live
        assert_eq!(empty_result_error(0, 1), Some("empty result")); // second in a row: stale
        assert_eq!(empty_result_error(12, 5), None); // rows again: clear
    }

    #[test]
    fn throttle_is_only_429_and_503() {
        assert!(LayerError::Http {
            status: 429,
            url: "u".into()
        }
        .is_throttle());
        assert!(LayerError::Http {
            status: 503,
            url: "u".into()
        }
        .is_throttle());
        assert!(!LayerError::Http {
            status: 404,
            url: "u".into()
        }
        .is_throttle());
        assert!(!LayerError::Network("x".into()).is_throttle());
    }

    #[test]
    fn the_specs_match_the_ingest_schedule_table() {
        assert_eq!(
            (
                QUAKES.interval_secs,
                QUAKES.window_secs,
                QUAKES.retention_secs
            ),
            (300, 86_400, 7 * 86_400)
        );
        assert_eq!(
            (CONFLICT.interval_secs, CONFLICT.window_secs),
            (900, 7 * 86_400)
        );
        assert_eq!((NEWS.interval_secs, NEWS.window_secs), (300, 86_400));
        assert_eq!(
            (
                FLIGHTS_MIL.interval_secs,
                FLIGHTS_MIL.window_secs,
                FLIGHTS_MIL.retention_secs
            ),
            (60, 300, 3_600)
        );
        assert_eq!(
            (FLIGHTS_CIVIL.interval_secs, FLIGHTS_CIVIL.layer),
            (320, "flights")
        );
        assert!(
            LayerError::Http {
                status: 420,
                url: "u".into()
            }
            .is_throttle(),
            "adsb.lol's 420"
        );
        assert_eq!(
            (SHIPS.interval_secs, SHIPS.window_secs, SHIPS.retention_secs),
            (30, 1_800, 3_600)
        );
        assert_eq!(
            (FIRES.interval_secs, FIRES.window_secs, FIRES.retention_secs),
            (600, 86_400, 3_600)
        );
        assert_eq!(
            (
                VOLCANOES.interval_secs,
                VOLCANOES.retention_secs,
                VOLCANOES.replace_set
            ),
            (600, 30 * 86_400, true)
        );
        assert_eq!(
            (AIRQUALITY.interval_secs, AIRQUALITY.window_secs),
            (1_800, 2 * 3_600)
        );
        assert_eq!(
            (
                SATELLITES.interval_secs,
                SATELLITES.window_secs,
                SATELLITES.retention_secs
            ),
            (6 * 3_600, 12 * 3_600, 86_400)
        );
        assert_eq!((CAMERAS.interval_secs, CAMERAS.replace_set), (86_400, true));
    }
}
