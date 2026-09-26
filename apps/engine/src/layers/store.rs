//! SQL for the layer tables (spec 0016 data flow child). Batches go through
//! `unnest` so a 3,000 row GDELT window is one round trip, not 3,000. Every
//! statement is idempotent (`on conflict` on the natural key).
use std::collections::HashMap;

use chrono::{DateTime, Utc};

use crate::db::Db;

use super::{LayerError, LayerSpec, MapEvent};

fn pg(e: tokio_postgres::Error) -> LayerError {
    LayerError::Db(e.to_string())
}

/// Upsert the layer's current rows; a moving layer also extends its tracks in Redis
/// (layers/track.rs). Duplicate keys inside one batch keep the latest observation. `window_secs` sets `expires_at`
/// (observed_at + window); None means the row never expires by time (a whole
/// current set, pruned by the job instead). Returns the rows written.
pub async fn write_layer(
    db: &Db,
    layer: &str,
    events: &[MapEvent],
    window_secs: Option<i64>,
) -> Result<usize, LayerError> {
    let mut latest: HashMap<&str, &MapEvent> = HashMap::new();
    for e in events {
        match latest.get(e.key.as_str()) {
            Some(prev) if prev.observed_at >= e.observed_at => {}
            _ => {
                latest.insert(&e.key, e);
            }
        }
    }
    if latest.is_empty() {
        return Ok(0);
    }
    let rows: Vec<&MapEvent> = latest.into_values().collect();
    // Short statements on the one shared connection: a backfill of thousands of rows
    // goes in parts, so no single statement holds the connection for long.
    for part in rows.chunks(WRITE_CHUNK) {
        write_rows(db, layer, part, window_secs).await?;
    }
    super::track::record(layer, &rows).await;
    Ok(rows.len())
}

/// Rows per statement of a layer write.
const WRITE_CHUNK: usize = 2_000;

async fn write_rows(
    db: &Db,
    layer: &str,
    rows: &[&MapEvent],
    window_secs: Option<i64>,
) -> Result<(), LayerError> {
    let keys: Vec<&str> = rows.iter().map(|e| e.key.as_str()).collect();
    let names: Vec<&str> = rows.iter().map(|e| e.name.as_str()).collect();
    let lats: Vec<f64> = rows.iter().map(|e| e.lat).collect();
    let lons: Vec<f64> = rows.iter().map(|e| e.lon).collect();
    let countries: Vec<Option<&str>> = rows.iter().map(|e| e.country.as_deref()).collect();
    let props: Vec<serde_json::Value> = rows.iter().map(|e| e.props.clone()).collect();
    let observed: Vec<f64> = rows.iter().map(|e| e.observed_at as f64).collect();
    let window: Option<f64> = window_secs.map(|w| w as f64);
    db.client()
        .execute(
        "INSERT INTO map_events_latest (layer, event_key, name, latitude, longitude, country, props, observed_at, expires_at) \
         SELECT $1, t.k, t.n, t.la::float8, t.lo::float8, t.c, t.p, to_timestamp(t.o), \
                CASE WHEN $2::float8 IS NULL THEN NULL ELSE to_timestamp(t.o) + make_interval(secs => $2::float8) END \
         FROM unnest($3::text[], $4::text[], $5::float8[], $6::float8[], $7::text[], $8::jsonb[], $9::float8[]) AS t(k, n, la, lo, c, p, o) \
         ON CONFLICT (layer, event_key) DO UPDATE SET name = EXCLUDED.name, latitude = EXCLUDED.latitude, longitude = EXCLUDED.longitude, \
           country = COALESCE(EXCLUDED.country, map_events_latest.country), props = EXCLUDED.props, \
           observed_at = GREATEST(EXCLUDED.observed_at, map_events_latest.observed_at), \
           expires_at = CASE WHEN EXCLUDED.expires_at IS NULL THEN NULL ELSE GREATEST(EXCLUDED.expires_at, map_events_latest.expires_at) END",
        &[&layer, &window, &keys, &names, &lats, &lons, &countries, &props, &observed],
    )
    .await
    .map_err(pg)?;
    Ok(())
}

/// Record a run in `feed_jobs`: `last_success_at` advances only with rows (AC-7).
pub async fn job_result(
    db: &Db,
    spec: &LayerSpec,
    count: Option<i32>,
    error: Option<&str>,
) -> Result<(), LayerError> {
    let success = count
        .map(|n| n > 0 || super::empty_is_normal(spec.job))
        .unwrap_or(false);
    // The error reaches every map viewer through the layer snapshot.
    let error = error.map(crate::redact::redact);
    db.client()
        .execute(
            "INSERT INTO feed_jobs (job, layer, source, interval_secs, last_run_at, last_success_at, last_error, last_count) \
             VALUES ($1, $2, $3, $4, now(), CASE WHEN $5 THEN now() ELSE NULL END, $6, $7) \
             ON CONFLICT (job) DO UPDATE SET layer = EXCLUDED.layer, source = EXCLUDED.source, interval_secs = EXCLUDED.interval_secs, \
               last_run_at = now(), last_success_at = CASE WHEN $5 THEN now() ELSE feed_jobs.last_success_at END, \
               last_error = $6, last_count = COALESCE($7, feed_jobs.last_count)",
            &[&spec.job, &spec.layer, &spec.source, &(spec.interval_secs as i32), &success, &error, &count],
        )
        .await
        .map_err(pg)?;
    Ok(())
}

/// Drop current rows whose key is not in this run's whole set (the source no
/// longer lists them: a closed event, a retired camera).
pub async fn prune_missing(db: &Db, layer: &str, keys: &[&str]) -> Result<u64, LayerError> {
    db.client()
        .execute(
            "DELETE FROM map_events_latest WHERE layer = $1 AND NOT (event_key = ANY($2))",
            &[&layer, &keys],
        )
        .await
        .map_err(pg)
}

/// Delete current rows expired for longer than the layer's retention (the counts
/// read expired rows within their window). UCDP rows share the conflict layer but
/// keep their own 400 days (layers/ucdp.rs).
pub async fn retention(db: &Db, layer: &str, retention_secs: i64) -> Result<u64, LayerError> {
    let secs = retention_secs as f64;
    let own = format!("{}%", super::ucdp::KEY_PREFIX);
    db.client()
        .execute(
            "DELETE FROM map_events_latest WHERE layer = $1 AND expires_at < now() - make_interval(secs => $2::float8) AND event_key NOT LIKE $3",
            &[&layer, &secs, &own],
        )
        .await
        .map_err(pg)
}

/// A headline to store (the RSS, Google News and webz jobs); `country` is ISO2,
/// `sentiment_label` and `site` come from webz.io only.
#[derive(Clone, Debug, PartialEq, Default)]
pub struct NewsRow {
    pub url: String,
    pub source: String,
    pub headline: String,
    pub summary: Option<String>,
    pub published_at: i64,
    pub lat: Option<f64>,
    pub lon: Option<f64>,
    pub country: Option<String>,
    pub sentiment_label: Option<String>,
    pub site: Option<String>,
}

/// Upsert headlines by url and return (id, url) for every row, new or existing,
/// so the news map events can be keyed by `news_items.id`.
pub async fn upsert_news(db: &Db, rows: &[NewsRow]) -> Result<Vec<(i64, String)>, LayerError> {
    if rows.is_empty() {
        return Ok(Vec::new());
    }
    let mut seen = std::collections::HashSet::new();
    let rows: Vec<&NewsRow> = rows
        .iter()
        .filter(|r| seen.insert(r.url.as_str()))
        .collect();
    let urls: Vec<&str> = rows.iter().map(|r| r.url.as_str()).collect();
    let sources: Vec<&str> = rows.iter().map(|r| r.source.as_str()).collect();
    let headlines: Vec<&str> = rows.iter().map(|r| r.headline.as_str()).collect();
    let summaries: Vec<Option<&str>> = rows.iter().map(|r| r.summary.as_deref()).collect();
    let published: Vec<f64> = rows.iter().map(|r| r.published_at as f64).collect();
    let lats: Vec<Option<f64>> = rows.iter().map(|r| r.lat).collect();
    let lons: Vec<Option<f64>> = rows.iter().map(|r| r.lon).collect();
    let countries: Vec<Option<&str>> = rows.iter().map(|r| r.country.as_deref()).collect();
    let sentiments: Vec<Option<&str>> = rows.iter().map(|r| r.sentiment_label.as_deref()).collect();
    let raws: Vec<Option<serde_json::Value>> = rows
        .iter()
        .map(|r| r.site.as_ref().map(|s| serde_json::json!({ "site": s })))
        .collect();
    let c = db.client();
    let out = upsert_news_with(
        &*c,
        &urls,
        &sources,
        &headlines,
        &summaries,
        &published,
        &lats,
        &lons,
        &countries,
        &sentiments,
        &raws,
    )
    .await?;
    Ok(out)
}

/// The news upsert on any client (a plain connection or a transaction).
#[allow(clippy::too_many_arguments)]
pub async fn upsert_news_with(
    c: &impl tokio_postgres::GenericClient,
    urls: &[&str],
    sources: &[&str],
    headlines: &[&str],
    summaries: &[Option<&str>],
    published: &[f64],
    lats: &[Option<f64>],
    lons: &[Option<f64>],
    countries: &[Option<&str>],
    sentiments: &[Option<&str>],
    raws: &[Option<serde_json::Value>],
) -> Result<Vec<(i64, String)>, LayerError> {
    let out = c
        .query(
            "INSERT INTO news_items (url, source, headline, summary, published_at, latitude, longitude, country, sentiment_label, raw) \
             SELECT t.u, t.s, t.h, t.m, to_timestamp(t.p), t.la::float8, t.lo::float8, t.c, t.sl, t.r \
             FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::float8[], $6::float8[], $7::float8[], $8::text[], $9::text[], $10::jsonb[]) AS t(u, s, h, m, p, la, lo, c, sl, r) \
             ON CONFLICT (url) DO UPDATE SET headline = EXCLUDED.headline, country = COALESCE(news_items.country, EXCLUDED.country), \
               sentiment_label = COALESCE(EXCLUDED.sentiment_label, news_items.sentiment_label), raw = COALESCE(EXCLUDED.raw, news_items.raw) \
             RETURNING id, url",
            &[&urls, &sources, &headlines, &summaries, &published, &lats, &lons, &countries, &sentiments, &raws],
        )
        .await
        .map_err(pg)?;
    Ok(out
        .into_iter()
        .map(|r| (r.get::<_, i64>(0), r.get::<_, String>(1)))
        .collect())
}

/// The webz.io monthly counter (spec 0016 AC-17a): `used` for the current month.
pub async fn budget_used(
    c: &impl tokio_postgres::GenericClient,
    provider: &str,
) -> Result<i64, LayerError> {
    let rows = c
        .query(
            "SELECT used FROM api_budgets WHERE provider = $1 AND period = date_trunc('month', now()) FOR UPDATE",
            &[&provider],
        )
        .await
        .map_err(pg)?;
    Ok(rows.first().map(|r| r.get::<_, i32>(0) as i64).unwrap_or(0))
}

pub async fn budget_set(
    c: &impl tokio_postgres::GenericClient,
    provider: &str,
    used: i64,
    cap: i64,
) -> Result<(), LayerError> {
    c.execute(
        "INSERT INTO api_budgets (provider, period, used, cap) VALUES ($1, date_trunc('month', now()), $2, $3) \
         ON CONFLICT (provider, period) DO UPDATE SET used = EXCLUDED.used, cap = EXCLUDED.cap",
        &[&provider, &(used as i32), &(cap as i32)],
    )
    .await
    .map_err(pg)?;
    Ok(())
}

/// Countries ranked by the instability score, highest first.
/// Fold the military aircraft over each country right now into the hourly log
/// (spec 0019 AC-20): the highest count seen in the hour stays.
pub async fn log_military(db: &Db) -> Result<u64, LayerError> {
    db.client()
        .execute(
            "INSERT INTO military_flight_log (country, hour, aircraft)              SELECT country, date_trunc('hour', now()), count(DISTINCT event_key)::int              FROM map_events_latest              WHERE layer = 'flights' AND country IS NOT NULL AND props->>'military' = 'true'                AND observed_at > now() - interval '10 minutes'              GROUP BY country              ON CONFLICT (country, hour) DO UPDATE SET aircraft = GREATEST(military_flight_log.aircraft, EXCLUDED.aircraft)",
            &[],
        )
        .await
        .map_err(pg)
}

/// Military aircraft per hour over each country: the last 24 hours and the six days
/// before (hours with none count as zero).
pub async fn military_rates(db: &Db) -> Result<HashMap<String, (f64, f64)>, LayerError> {
    let rows = db
        .client()
        .query(
            "SELECT country,                     coalesce(sum(aircraft) FILTER (WHERE hour > now() - interval '24 hours'), 0)::float8 / 24.0,                     coalesce(sum(aircraft) FILTER (WHERE hour <= now() - interval '24 hours'), 0)::float8 / 144.0              FROM military_flight_log WHERE hour > now() - interval '7 days' GROUP BY country",
            &[],
        )
        .await
        .map_err(pg)?;
    Ok(rows
        .into_iter()
        .map(|r| (r.get::<_, String>(0), (r.get(1), r.get(2))))
        .collect())
}

pub async fn ranked_countries(db: &Db) -> Result<Vec<(String, f64)>, LayerError> {
    let rows = db
        .client()
        .query("SELECT country, score::float8 FROM country_instability WHERE score IS NOT NULL ORDER BY score DESC, country", &[])
        .await
        .map_err(pg)?;
    Ok(rows
        .into_iter()
        .map(|r| (r.get::<_, String>(0), r.get::<_, f64>(1)))
        .collect())
}

/// Counts per country for a layer's current rows within `hours` (the CII inputs
/// and the choropleth's event counts share this shape). These are the live feeds'
/// counts: UCDP's monthly rows enter the brief and the index as their own figures.
pub async fn counts_by_country(
    db: &Db,
    layer: &str,
    hours: f64,
    min_prop: Option<(&str, f64)>,
) -> Result<HashMap<String, i64>, LayerError> {
    let rows = match min_prop {
        Some((key, min)) => {
            db.client()
                .query(
                    "SELECT country, count(*)::bigint FROM map_events_latest \
                     WHERE layer = $1 AND country IS NOT NULL AND observed_at > now() - make_interval(secs => $2::float8 * 3600) \
                       AND (props->>$3)::float8 >= $4 AND event_key NOT LIKE 'ucdp:%' GROUP BY country",
                    &[&layer, &hours, &key, &min],
                )
                .await
        }
        None => {
            db.client()
                .query(
                    "SELECT country, count(*)::bigint FROM map_events_latest \
                     WHERE layer = $1 AND country IS NOT NULL AND observed_at > now() - make_interval(secs => $2::float8 * 3600) \
                       AND event_key NOT LIKE 'ucdp:%' GROUP BY country",
                    &[&layer, &hours],
                )
                .await
        }
    }
    .map_err(pg)?;
    Ok(rows
        .into_iter()
        .map(|r| (r.get::<_, String>(0), r.get::<_, i64>(1)))
        .collect())
}

/// UCDP's best estimate of deaths per country over the last `days` (spec 0017 AC-30).
pub async fn ucdp_deaths_by_country(
    db: &Db,
    days: i64,
) -> Result<HashMap<String, i64>, LayerError> {
    let rows = db
        .client()
        .query(
            "SELECT country, sum((props->>'deaths_best')::bigint)::bigint FROM map_events_latest \
             WHERE layer = 'conflict' AND event_key LIKE 'ucdp:%' AND country IS NOT NULL \
               AND observed_at > now() - make_interval(days => $1::int) GROUP BY country",
            &[&(days as i32)],
        )
        .await
        .map_err(pg)?;
    Ok(rows
        .into_iter()
        .map(|r| (r.get::<_, String>(0), r.get::<_, i64>(1)))
        .collect())
}

/// Violent GDELT events per country (cii-v3 surge): material conflict at Goldstein
/// -9 or below (assault, fighting, mass violence), in the last 24 hours and in the
/// six days before.
pub async fn violent_counts(db: &Db) -> Result<HashMap<String, (f64, f64)>, LayerError> {
    let rows = db
        .client()
        .query(
            "SELECT country, count(*) FILTER (WHERE observed_at > now() - interval '1 day')::float8, \
                    count(*) FILTER (WHERE observed_at <= now() - interval '1 day')::float8 \
             FROM map_events_latest WHERE layer = 'conflict' AND event_key NOT LIKE 'ucdp:%' AND country IS NOT NULL \
               AND observed_at > now() - interval '7 days' AND props->>'event_type' = 'Material conflict' \
               AND (props->>'goldstein')::float8 <= -9 GROUP BY country",
            &[],
        )
        .await
        .map_err(pg)?;
    Ok(rows
        .into_iter()
        .map(|r| (r.get::<_, String>(0), (r.get(1), r.get(2))))
        .collect())
}

/// Per country, the headlines of the last 24 hours rated severe and rated at all.
pub async fn headline_threats(db: &Db) -> Result<HashMap<String, (i64, i64)>, LayerError> {
    let rows = db
        .client()
        .query(
            "SELECT country, count(*) FILTER (WHERE threat >= $1::float8)::bigint, count(*)::bigint FROM news_items \
             WHERE country IS NOT NULL AND threat IS NOT NULL AND published_at > now() - interval '24 hours' GROUP BY country",
            &[&crate::cii::SEVERE_THREAT],
        )
        .await
        .map_err(pg)?;
    Ok(rows
        .into_iter()
        .map(|r| (r.get::<_, String>(0), (r.get(1), r.get(2))))
        .collect())
}

pub fn now() -> DateTime<Utc> {
    Utc::now()
}
