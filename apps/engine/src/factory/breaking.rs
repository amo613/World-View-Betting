//! Suggested markets from breaking events (spec 0019 AC-26): a quake of magnitude 6
//! or more, a GDACS orange or red alert, a country wide internet outage (IODA) or a
//! strong geomagnetic storm (Kp 7 or more) becomes a `breaking` topic seed with the
//! top weight, and a factory pass runs at once. The drafts go through the same AI
//! review as every factory draft and count toward the same daily quota; a breaking
//! seed only skips the spacing between drafts, never the quota. Detectors are pure.
use std::sync::Arc;
use std::time::Duration;

use serde_json::Value;

use super::events::Seed;
use super::Pace;
use crate::db::Db;
use crate::research::Research;

pub const MIN_QUAKE_MAG: f64 = 6.0;
pub const MIN_KP: f64 = 7.0;
/// IODA's overall score from which an outage counts as country wide.
pub const OUTAGE_SCORE: f64 = 1e9;
const EVERY: Duration = Duration::from_secs(600);

/// A layer row as the detectors read it.
#[derive(Debug, Clone)]
pub struct Row {
    pub key: String,
    pub name: String,
    pub props: Value,
    pub observed_at: i64,
}

fn seed(title: String, external_ref: String, score: f64) -> Seed {
    Seed {
        source: "breaking",
        title,
        url: None,
        external_ref,
        score,
        starts_at: None,
    }
}

fn utc(ts: i64) -> String {
    chrono::DateTime::from_timestamp(ts, 0)
        .map(|t| t.format("%b %-d, %H:%M UTC").to_string())
        .unwrap_or_default()
}

/// Quakes of magnitude 6 or more; stronger first.
pub fn quake_seeds(rows: &[Row]) -> Vec<Seed> {
    rows.iter()
        .filter_map(|r| {
            let mag = r.props.get("mag")?.as_f64()?;
            (mag >= MIN_QUAKE_MAG).then(|| {
                let place = r
                    .props
                    .get("place")
                    .and_then(Value::as_str)
                    .unwrap_or(&r.name);
                seed(
                    format!(
                        "Magnitude {mag:.1} earthquake {place} on {}",
                        utc(r.observed_at)
                    ),
                    format!("quake:{}", r.key),
                    100.0 + mag,
                )
            })
        })
        .collect()
}

/// GDACS orange and red alerts; red first.
pub fn disaster_seeds(rows: &[Row]) -> Vec<Seed> {
    rows.iter()
        .filter_map(|r| {
            let alert = r.props.get("alert")?.as_str()?;
            let score = match alert {
                "red" => 99.0,
                "orange" => 90.0,
                _ => return None,
            };
            let event = r
                .props
                .get("event")
                .and_then(Value::as_str)
                .unwrap_or("disaster");
            Some(seed(
                format!("GDACS {} alert: {} ({event})", alert.to_uppercase(), r.name),
                format!("gdacs:{}", r.key),
                score,
            ))
        })
        .collect()
}

/// Country wide internet outages from IODA's scores, once per country and day.
pub fn outage_seeds(scores: &[(String, f64)], day: &str) -> Vec<Seed> {
    let geo = crate::geo::countries();
    scores
        .iter()
        .filter(|(_, s)| *s >= OUTAGE_SCORE)
        .map(|(iso, _)| {
            let name = geo.name_of(iso).unwrap_or(iso);
            seed(
                format!("Internet outage across {name} (IODA) on {day}"),
                format!("ioda:{iso}:{day}"),
                85.0,
            )
        })
        .collect()
}

/// A strong geomagnetic storm, once per day.
pub fn kp_seed(max_kp: Option<f64>, day: &str) -> Option<Seed> {
    let kp = max_kp.filter(|k| *k >= MIN_KP)?;
    Some(seed(
        format!("Strong geomagnetic storm: planetary Kp {kp:.1} on {day}"),
        format!("kp:{day}"),
        80.0,
    ))
}

/// The drafts a breaking pass may write: one while the day's quota has room,
/// whatever the spacing.
pub fn breaking_cap(pace: &Pace, per_day: i64) -> usize {
    usize::from(per_day > 0 && pace.made_24h < per_day)
}

async fn rows(db: &Db, layer: &str, hours: i64) -> anyhow::Result<Vec<Row>> {
    Ok(db
        .client()
        .query(
            "SELECT event_key, name, props, extract(epoch from observed_at)::int8 FROM map_events_latest \
             WHERE layer = $1 AND observed_at > now() - make_interval(hours => $2::int)",
            &[&layer, &(hours as i32)],
        )
        .await?
        .into_iter()
        .map(|r| Row {
            key: r.get(0),
            name: r.get(1),
            props: r.get(2),
            observed_at: r.get(3),
        })
        .collect())
}

/// Detect, store the new seeds; true when any seed is new.
async fn detect(db: &Db, http: &reqwest::Client, now: i64) -> anyhow::Result<bool> {
    let day = chrono::DateTime::from_timestamp(now, 0)
        .map(|t| t.format("%Y-%m-%d").to_string())
        .unwrap_or_default();
    let mut seeds = quake_seeds(&rows(db, "quakes", 3).await?);
    seeds.extend(disaster_seeds(&rows(db, "disasters", 24).await?));
    let outages: Vec<(String, f64)> = crate::layers::ioda::scores(http, now)
        .await
        .into_iter()
        .map(|(iso, (score, _))| (iso, score))
        .collect();
    seeds.extend(outage_seeds(&outages, &day));
    let kp = rows(db, "aurora", 3)
        .await?
        .iter()
        .filter_map(|r| r.props.get("kp")?.as_f64())
        .fold(None, |m: Option<f64>, k| Some(m.map_or(k, |m| m.max(k))));
    seeds.extend(kp_seed(kp, &day));
    let mut fresh = false;
    for s in &seeds {
        let n = db
            .client()
            .execute(
                "INSERT INTO topic_seeds (source, title, url, external_ref, score, fetched_at) \
                 VALUES ('breaking', $1, NULL, $2, $3, now()) ON CONFLICT (source, external_ref) DO NOTHING",
                &[&s.title, &s.external_ref, &s.score],
            )
            .await?;
        fresh |= n > 0;
    }
    Ok(fresh)
}

/// Every 10 minutes: detect breaking events; a new one runs a factory pass at once.
pub async fn run(db: Arc<Db>, research: Arc<Research>, per_day: i64) {
    let http = crate::layers::http();
    loop {
        let now = crate::now_ts();
        match detect(&db, &http, now).await {
            Ok(true) => match super::events::run_once(&db, &research, per_day, now, true).await {
                Ok(n) => tracing::info!(drafts = n, "breaking events: suggested markets"),
                Err(e) => tracing::warn!(error = %e, "breaking events: pass failed"),
            },
            Ok(false) => {}
            Err(e) => tracing::warn!(error = %e, "breaking events: detection failed"),
        }
        tokio::time::sleep(EVERY).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn row(key: &str, props: Value) -> Row {
        Row {
            key: key.into(),
            name: "Name".into(),
            props,
            observed_at: 1_790_400_000,
        }
    }

    #[test]
    fn a_strong_quake_or_a_severe_alert_is_breaking() {
        let q = quake_seeds(&[
            row(
                "us7000a",
                json!({ "mag": 6.4, "place": "80 km S of Hihifo, Tonga" }),
            ),
            row("us7000b", json!({ "mag": 5.9 })),
        ]);
        assert_eq!(q.len(), 1);
        assert_eq!(q[0].external_ref, "quake:us7000a");
        assert!(q[0]
            .title
            .starts_with("Magnitude 6.4 earthquake 80 km S of Hihifo, Tonga on Sep 26"));
        let d = disaster_seeds(&[
            row("FL:1", json!({ "alert": "red", "event": "Flood" })),
            row("EQ:2", json!({ "alert": "orange", "event": "Earthquake" })),
            row("WF:3", json!({ "alert": "green", "event": "Wildfire" })),
        ]);
        assert_eq!(
            d.iter().map(|s| s.score).collect::<Vec<_>>(),
            vec![99.0, 90.0]
        );
        assert_eq!(d[0].title, "GDACS RED alert: Name (Flood)");
    }

    #[test]
    fn outages_and_storms_are_breaking_once_a_day() {
        let o = outage_seeds(&[("IQ".into(), 9.0e8), ("IR".into(), 2.0e9)], "2026-09-26");
        assert_eq!(o.len(), 1);
        assert_eq!(o[0].external_ref, "ioda:IR:2026-09-26");
        assert!(kp_seed(Some(6.7), "2026-09-26").is_none());
        assert_eq!(
            kp_seed(Some(7.3), "2026-09-26").unwrap().external_ref,
            "kp:2026-09-26"
        );
        assert!(kp_seed(None, "d").is_none());
    }

    #[test]
    fn a_breaking_seed_skips_the_spacing_but_not_the_quota() {
        let recent = Pace {
            made_24h: 4,
            price_24h: 0,
            last_age_secs: Some(60),
        };
        assert_eq!(super::super::allowance(&recent, 10, false), 0);
        assert_eq!(breaking_cap(&recent, 10), 1);
        let full = Pace {
            made_24h: 10,
            ..recent
        };
        assert_eq!(breaking_cap(&full, 10), 0);
    }
}
