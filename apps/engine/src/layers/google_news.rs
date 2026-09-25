//! Google News RSS per country (spec 0016 AC-17, AC-17b): every country in the
//! bundled set, tiered by its instability rank (top twenty every 15 minutes, the
//! next eighty hourly, the rest every six hours), one request at a time, with
//! exponential backoff on 429 and 503. Headlines land in `news_items` with the
//! country set from the query (source `google_news`) and on the `news` layer at
//! the country's anchor. No user action ever triggers one of these requests.
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use super::news::{events_for, parse_items, Feed};
use super::store::{self, upsert_news};
use super::{get_text, LayerSpec, MapEvent};
use crate::db::Db;
use crate::geo;

pub const SPEC: LayerSpec = LayerSpec {
    job: "news_google",
    layer: "news",
    source: "google_news",
    interval_secs: 900,
    window_secs: 24 * 3_600,
    retention_secs: 7 * 24 * 3_600,
    replace_set: false,
};

/// The refresh interval for a country at instability rank `rank` (1 = most unstable).
pub fn tier_interval_secs(rank: usize) -> u64 {
    match rank {
        1..=20 => 900,
        21..=100 => 3_600,
        _ => 21_600,
    }
}

/// Ranks by score, then every other bundled country after them (alphabetically).
pub fn ranked(all: impl Iterator<Item = String>, scored: &[(String, f64)]) -> Vec<String> {
    let mut out: Vec<String> = scored.iter().map(|(iso, _)| iso.clone()).collect();
    let mut rest: Vec<String> = all.filter(|iso| !out.contains(iso)).collect();
    rest.sort();
    out.extend(rest);
    out
}

pub fn query_url(country_name: &str) -> String {
    let q: String = country_name
        .bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                (b as char).to_string()
            }
            b' ' => "%20".to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect();
    format!("https://news.google.com/rss/search?q={q}&hl=en-US&gl=US&ceid=US:en")
}

/// Headlines for one country: parsed like the RSS wire, tagged and anchored to the country.
pub fn rows_for(xml: &str, iso: &str, now: i64) -> Vec<store::NewsRow> {
    let feed = Feed {
        url: "",
        name: "google_news",
        has_geo: false,
    };
    let center = geo::countries().center_of(iso);
    let mut rows = parse_items(xml, &feed, now);
    for (i, r) in rows.iter_mut().enumerate() {
        r.country = Some(iso.to_string());
        if let Some((lon, lat)) = center {
            let angle = i as f64 * 2.399963;
            let rad = (0.15 * (i as f64).sqrt()).min(1.4);
            r.lon = Some(lon + rad * angle.cos());
            r.lat = Some(lat + rad * angle.sin());
        }
    }
    rows
}

pub async fn run(db: Arc<Db>) {
    let client = super::http();
    let _ = db.ensure_feed(SPEC.source).await;
    let mut next_due: HashMap<String, i64> = HashMap::new();
    let mut backoff: u64 = 0;
    loop {
        let now = chrono::Utc::now().timestamp();
        let scored = store::ranked_countries(&db).await.unwrap_or_default();
        let order = ranked(geo::countries().isos().map(String::from), &scored);
        let mut written = 0usize;
        let mut last_error: Option<String> = None;
        for (i, iso) in order.iter().enumerate() {
            if next_due.get(iso).copied().unwrap_or(0) > now {
                continue;
            }
            let Some(name) = geo::countries().name_of(iso) else {
                continue;
            };
            match get_text(&client, &query_url(name)).await {
                Ok(xml) => {
                    backoff = 0;
                    let mut rows = rows_for(&xml, iso, now);
                    rows.retain(|r| r.published_at > now - 3 * 86_400);
                    match upsert_news(&db, &rows).await {
                        Ok(ids) => {
                            let events: Vec<MapEvent> = events_for(&rows, &ids);
                            if let Err(e) =
                                store::write_layer(&db, SPEC.layer, &events, Some(SPEC.window_secs))
                                    .await
                            {
                                last_error = Some(e.to_string());
                            }
                            written += rows.len();
                        }
                        Err(e) => last_error = Some(e.to_string()),
                    }
                    next_due.insert(iso.clone(), now + tier_interval_secs(i + 1) as i64);
                }
                Err(e) => {
                    last_error = Some(e.to_string());
                    if e.is_throttle() {
                        backoff = (backoff.max(30) * 2).min(1_800);
                        tracing::warn!(country = %iso, backoff, "google news: throttled");
                        tokio::time::sleep(Duration::from_secs(backoff)).await;
                    } else {
                        tracing::debug!(country = %iso, error = %e, "google news: failed");
                        next_due.insert(iso.clone(), now + 3_600);
                    }
                }
            }
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
        if written > 0 || last_error.is_some() {
            let _ =
                store::job_result(&db, &SPEC, Some(written as i32), last_error.as_deref()).await;
            tracing::info!(headlines = written, "google news: pass done");
        }
        tokio::time::sleep(Duration::from_secs(60)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tiers_follow_the_instability_rank() {
        assert_eq!(tier_interval_secs(1), 900);
        assert_eq!(tier_interval_secs(20), 900);
        assert_eq!(tier_interval_secs(21), 3_600);
        assert_eq!(tier_interval_secs(100), 3_600);
        assert_eq!(tier_interval_secs(101), 21_600);
    }

    #[test]
    fn ranking_puts_scored_countries_first_then_the_rest_alphabetically() {
        let all = ["DE", "FR", "UA", "NE", "AT"].iter().map(|s| s.to_string());
        let scored = vec![("UA".to_string(), 80.0), ("NE".to_string(), 60.0)];
        assert_eq!(ranked(all, &scored), vec!["UA", "NE", "AT", "DE", "FR"]);
    }

    #[test]
    fn the_query_encodes_the_country_name_and_rows_are_tagged_and_anchored() {
        assert_eq!(
            query_url("South Sudan"),
            "https://news.google.com/rss/search?q=South%20Sudan&hl=en-US&gl=US&ceid=US:en"
        );
        let xml = r#"<rss><item><title>Kyiv braces for winter</title><link>https://g/1</link><pubDate>Tue, 22 Sep 2026 10:00:00 GMT</pubDate></item></rss>"#;
        let rows = rows_for(xml, "UA", 1);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].country.as_deref(), Some("UA"));
        assert_eq!(rows[0].source, "google_news");
        let (lon, lat) = (rows[0].lon.unwrap(), rows[0].lat.unwrap());
        assert!(
            (22.0..41.0).contains(&lon) && (44.0..53.0).contains(&lat),
            "anchored inside Ukraine's box: {lon},{lat}"
        );
    }
}
