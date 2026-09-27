//! The `osint` map layer (spec 0021 AC-10, AC-18): every minute the layer is replaced by
//! one row per event active in the last 7 days, plus the raw fallback rows of posts that
//! waited 15 minutes unanalyzed (a spent budget or a model outage). The run is recorded
//! through `job_result`, which moves the freshness badge and rebuilds the map cache.
//! Its own loop, so a long analyst pass over a backlog never holds the map back.
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};

use super::queue::{self, Queued};
use crate::db::Db;
use crate::layers::{store, MapEvent, OSINT};
use crate::realtime::healing::Healing;

const TICK: Duration = Duration::from_secs(60);

/// A post waits this long before it shows as an unanalyzed raw point (AC-18).
pub const RAW_AFTER_SECS: i64 = 900;
/// Sources a map row lists at most (AC-10).
pub const SOURCES: usize = 5;

/// One source as the card lists it.
#[derive(Debug, Clone, PartialEq)]
pub struct Source {
    pub channel: String,
    pub bloc: String,
    pub camp: String,
    pub stance: String,
    pub url: String,
    pub posted: i64,
}

/// An event row as the layer shows it.
#[derive(Debug, Clone)]
pub struct EventRow {
    pub id: i64,
    pub category: String,
    pub event_type: String,
    pub title_en: String,
    pub title_de: String,
    pub summary_en: String,
    pub summary_de: String,
    pub status: String,
    pub disputed: bool,
    pub score: f64,
    pub importance: f64,
    pub camps: Vec<String>,
    pub channel_count: i32,
    pub precision: String,
    pub place: Option<String>,
    pub country: Option<String>,
    pub lat: f64,
    pub lon: f64,
    pub last_post: i64,
}

pub fn event_row(e: &EventRow, sources: &[Source]) -> MapEvent {
    MapEvent {
        key: format!("event:{}", e.id),
        name: e.title_en.clone(),
        lat: e.lat,
        lon: e.lon,
        observed_at: e.last_post,
        country: e.country.clone(),
        props: json!({
            "kind": "event",
            "id": e.id,
            "titleEn": e.title_en,
            "titleDe": e.title_de,
            "summaryEn": e.summary_en,
            "summaryDe": e.summary_de,
            "status": e.status,
            "disputed": e.disputed,
            "score": (e.score * 100.0).round() / 100.0,
            "importance": (e.importance * 100.0).round() / 100.0,
            "category": e.category,
            "eventType": e.event_type,
            "camps": e.camps,
            "channelCount": e.channel_count,
            "precision": e.precision,
            "place": e.place,
            "country": e.country,
            "sources": sources.iter().take(SOURCES).map(|s| json!({
                "channel": s.channel, "bloc": s.bloc, "camp": s.camp, "stance": s.stance, "url": s.url, "postedAt": s.posted,
            })).collect::<Vec<Value>>(),
        }),
    }
}

/// The channel facts a raw row needs.
#[derive(Debug, Clone)]
pub struct RawChannel {
    pub handle: String,
    pub bloc: String,
    pub camp: String,
    pub home_iso: Option<String>,
}

/// An unanalyzed post as a raw point at its named country, else its channel's home
/// (AC-18); none when neither is known.
pub fn raw_row(q: &Queued, c: &RawChannel) -> Option<MapEvent> {
    let countries = crate::geo::countries();
    let iso = countries
        .iso_named(&q.text)
        .map(str::to_string)
        .or_else(|| c.home_iso.clone())?;
    let (lon, lat) = countries.label_of(&iso)?;
    let text: String = q.text.chars().take(280).collect();
    Some(MapEvent {
        key: format!("raw:{}/{}", c.handle, q.tg_post_id),
        name: format!(
            "{}: {}",
            c.handle,
            text.chars().take(80).collect::<String>()
        ),
        lat,
        lon,
        observed_at: q.posted_at,
        country: Some(iso),
        props: json!({
            "kind": "raw",
            "channel": c.handle,
            "bloc": c.bloc,
            "camp": c.camp,
            "text": text,
            "url": format!("https://t.me/{}/{}", c.handle, q.tg_post_id),
            "posted": q.posted_at,
        }),
    })
}

async fn events(db: &Db) -> Result<Vec<EventRow>, tokio_postgres::Error> {
    Ok(db
        .client()
        .query(
            "SELECT id, category::text, event_type, title_en, title_de, summary_en, summary_de, status::text, disputed, score::float8, \
                    importance::float8, camps::text[], channel_count, precision, place, country::text, latitude, longitude, \
                    extract(epoch from last_post_at)::bigint \
             FROM osint_events WHERE last_post_at > now() - interval '7 days' AND latitude IS NOT NULL AND longitude IS NOT NULL",
            &[],
        )
        .await?
        .iter()
        .map(|r| EventRow {
            id: r.get(0),
            category: r.get(1),
            event_type: r.get(2),
            title_en: r.get(3),
            title_de: r.get(4),
            summary_en: r.get(5),
            summary_de: r.get(6),
            status: r.get(7),
            disputed: r.get(8),
            score: r.get(9),
            importance: r.get(10),
            camps: r.get(11),
            channel_count: r.get(12),
            precision: r.get(13),
            place: r.get(14),
            country: r.get(15),
            lat: r.get(16),
            lon: r.get(17),
            last_post: r.get(18),
        })
        .collect())
}

/// The sources of these events, supporting posts first, then by time (AC-10).
pub async fn sources(
    db: &Db,
    ids: &[i64],
) -> Result<HashMap<i64, Vec<Source>>, tokio_postgres::Error> {
    let mut out: HashMap<i64, Vec<Source>> = HashMap::new();
    if ids.is_empty() {
        return Ok(out);
    }
    for r in db
        .client()
        .query(
            "SELECT p.event_id, c.handle, c.bloc, c.camp::text, p.stance::text, p.tg_post_id, extract(epoch from p.posted_at)::bigint \
             FROM osint_posts p JOIN osint_channels c ON c.id = p.channel_id WHERE p.event_id = ANY($1) \
             ORDER BY p.event_id, (p.stance = 'asserts' AND p.forwarded_from IS NULL) DESC, p.posted_at",
            &[&ids],
        )
        .await?
    {
        let handle: String = r.get(1);
        let post: i64 = r.get(5);
        out.entry(r.get(0)).or_default().push(Source {
            url: format!("https://t.me/{handle}/{post}"),
            channel: handle,
            bloc: r.get(2),
            camp: r.get(3),
            stance: r.get(4),
            posted: r.get(6),
        });
    }
    Ok(out)
}

async fn raw_channels(db: &Db) -> Result<HashMap<i64, RawChannel>, tokio_postgres::Error> {
    Ok(db
        .client()
        .query(
            "SELECT id, handle, bloc, camp::text, home_iso::text FROM osint_channels",
            &[],
        )
        .await?
        .iter()
        .map(|r| {
            (
                r.get(0),
                RawChannel {
                    handle: r.get(1),
                    bloc: r.get(2),
                    camp: r.get(3),
                    home_iso: r.get(4),
                },
            )
        })
        .collect())
}

/// Replace the layer (AC-10, AC-18). Returns the rows written.
pub async fn pass(db: &Db, queued: &[Queued], now: i64) -> anyhow::Result<usize> {
    let events = events(db).await?;
    let ids: Vec<i64> = events.iter().map(|e| e.id).collect();
    let srcs = sources(db, &ids).await?;
    let mut rows: Vec<MapEvent> = events
        .iter()
        .map(|e| event_row(e, srcs.get(&e.id).map_or(&[][..], Vec::as_slice)))
        .collect();
    let chans = raw_channels(db).await?;
    rows.extend(
        queued
            .iter()
            .filter(|q| now - q.enqueued_at >= RAW_AFTER_SECS)
            .filter_map(|q| raw_row(q, chans.get(&q.channel_id)?)),
    );
    let written = store::write_layer(db, OSINT.layer, &rows, Some(OSINT.window_secs)).await?;
    let keys: Vec<&str> = rows.iter().map(|r| r.key.as_str()).collect();
    store::prune_missing(db, OSINT.layer, &keys).await?;
    store::job_result(db, &OSINT, Some(written as i32), None).await?;
    Ok(written)
}

/// The publish loop: every minute on the shared connection (single statements only),
/// one instance at a time. A failed pass lands in the layer's freshness row.
pub async fn run(db: Arc<Db>, redis: Healing, token: String) {
    loop {
        let now = crate::now_ts();
        let mut conn = redis.conn();
        match queue::lock(&mut conn, "publish", &token).await {
            Ok(true) => {
                let result = match queue::peek(&mut conn).await {
                    Ok(queued) => pass(&db, &queued, now).await,
                    Err(e) => Err(e.into()),
                };
                if let Err(e) = result {
                    tracing::warn!(error = %e, "osint: publish failed");
                    if let Err(e) = store::job_result(&db, &OSINT, None, Some(&e.to_string())).await
                    {
                        tracing::warn!(error = %e, "osint: cannot record the publish failure");
                    }
                }
            }
            Ok(false) => {}
            Err(e) => tracing::warn!(error = %e, "osint: publish lock unavailable"),
        }
        tokio::time::sleep(TICK).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn event() -> EventRow {
        EventRow {
            id: 7,
            category: "conflict".into(),
            event_type: "strike".into(),
            title_en: "Strike on Kharkiv".into(),
            title_de: "Angriff auf Charkiw".into(),
            summary_en: "Missiles hit a power plant.".into(),
            summary_de: "Raketen trafen ein Kraftwerk.".into(),
            status: "claim".into(),
            disputed: true,
            score: 0.1234,
            importance: 0.8,
            camps: vec!["russia".into()],
            channel_count: 1,
            precision: "place".into(),
            place: Some("Kharkiv".into()),
            country: Some("UA".into()),
            lat: 49.98,
            lon: 36.25,
            last_post: 1_000,
        }
    }

    #[test]
    fn an_event_row_carries_both_languages_and_at_most_five_sources() {
        let s: Vec<Source> = (0..7)
            .map(|i| Source {
                channel: format!("c{i}"),
                bloc: "Russia".into(),
                camp: "russia".into(),
                stance: "asserts".into(),
                url: format!("https://t.me/c{i}/1"),
                posted: i,
            })
            .collect();
        let r = event_row(&event(), &s);
        assert_eq!(r.key, "event:7");
        assert_eq!(r.props["titleDe"], "Angriff auf Charkiw");
        assert_eq!(r.props["sources"].as_array().unwrap().len(), 5);
        assert_eq!(r.props["score"], 0.12);
        assert_eq!(r.props["disputed"], true);
        assert_eq!(r.props["sources"][0]["url"], "https://t.me/c0/1");
        assert!(r.props.get("text").is_none());
    }

    #[test]
    fn a_raw_row_lands_at_its_named_country_else_at_home_else_nowhere() {
        let q = Queued {
            channel_id: 1,
            tg_post_id: 9,
            posted_at: 5,
            text: "Explosions in Ukraine tonight".into(),
            views: None,
            forwarded_from: None,
            enqueued_at: 0,
            retried: 0,
        };
        let c = RawChannel {
            handle: "rybar".into(),
            bloc: "Russia".into(),
            camp: "russia".into(),
            home_iso: Some("RU".into()),
        };
        let named = raw_row(&q, &c).unwrap();
        assert_eq!(
            (named.country.as_deref(), named.props["kind"].as_str()),
            (Some("UA"), Some("raw"))
        );
        assert_eq!(named.props["url"], "https://t.me/rybar/9");
        let q2 = Queued {
            text: "Daily summary".into(),
            ..q.clone()
        };
        assert_eq!(raw_row(&q2, &c).unwrap().country.as_deref(), Some("RU"));
        assert!(raw_row(
            &q2,
            &RawChannel {
                home_iso: None,
                ..c
            }
        )
        .is_none());
    }
}
