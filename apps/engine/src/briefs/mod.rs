//! Country briefs (spec 0016 click model child, AC-14, AC-14a, AC-14b): every 15
//! minutes one `country_briefs` row per bundled country, always, with empty
//! sections where a source has nothing. Everything comes from rows the ingest
//! already tagged with the one country key: instability, conflict, hazards and
//! news per country in a handful of grouped queries over all countries at once,
//! the economy facts from the bundled Natural Earth properties, static bases,
//! nuclear sites and chokepoints from the bundled sets tagged once at start, and
//! the country's open markets. Each section carries the freshness of its own
//! source (`observed_at`); the row's `computed_at` is the build time. The job also
//! tags `markets.country` for market rows that have coordinates but no country.
use std::collections::HashMap;
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use serde_json::{json, Value};

use crate::db::Db;
use crate::geo::{self, CountryFacts};
use crate::layers::store::counts_by_country;
use crate::layers::LayerError;

const BASES_GEOJSON: &str = include_str!("../../../web/public/map/bases.geojson");
const NUCLEAR_GEOJSON: &str = include_str!("../../../web/public/map/nuclear.geojson");
const CHOKEPOINTS_GEOJSON: &str = include_str!("../../../web/public/map/chokepoints.geojson");
/// A sea chokepoint counts as "nearby" inside the country's bounding box grown by this many degrees (~150 km).
const CHOKEPOINT_MARGIN_DEG: f64 = 1.5;
const NEWS_PER_COUNTRY: i64 = 30;
const MARKETS_PER_COUNTRY: usize = 3;

// --- pure rules -------------------------------------------------------------

/// The flag emoji for an ISO2 (regional indicator letters); private use codes get a plain flag.
pub fn flag_of(iso: &str) -> String {
    let up = iso.to_ascii_uppercase();
    if up.len() != 2 || up.starts_with('X') && (up == "XK" || up == "XN" || up == "XS") {
        return "\u{1F3F3}".to_string();
    }
    up.chars()
        .filter_map(|c| char::from_u32(0x1F1E6 + (c as u32).checked_sub('A' as u32)?))
        .collect()
}

/// `country_instability.trend` -> the brief's word (builder only).
pub fn trend_word(trend: Option<&str>) -> Option<&'static str> {
    match trend {
        Some("up") => Some("rising"),
        Some("down") => Some("falling"),
        Some("stable") => Some("steady"),
        _ => None,
    }
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct HazardCounts {
    pub quakes_7d: i64,
    pub fires_24h: i64,
    pub volcanoes_active: i64,
    pub storms_active: i64,
    pub air_quality_worst: Option<f64>,
    pub conflict_24h: i64,
}

/// Active hazard kinds (spec: quakes M4.5+ in 7 d, a fire in 24 h, an open volcano
/// event, an open storm event, worst AQI >= 100, a conflict event in 24 h).
pub fn active_hazard_kinds(h: &HazardCounts) -> u32 {
    let mut n = 0;
    n += (h.quakes_7d > 0) as u32;
    n += (h.fires_24h > 0) as u32;
    n += (h.volcanoes_active > 0) as u32;
    n += (h.storms_active > 0) as u32;
    n += h.air_quality_worst.is_some_and(|a| a >= 100.0) as u32;
    n += (h.conflict_24h > 0) as u32;
    n
}

/// The scorecard's hazards score: `min(100, 20 * active kinds)`.
pub fn hazards_score(h: &HazardCounts) -> i64 {
    (20 * active_hazard_kinds(h) as i64).min(100)
}

#[derive(Clone, Debug, Default)]
pub struct Instability {
    pub score: Option<f64>,
    pub trend: Option<String>,
    pub sub_u: Option<f64>,
    pub sub_c: Option<f64>,
    pub sub_s: Option<f64>,
    pub sub_i: Option<f64>,
    pub observed_at: Option<String>,
    /// cii-v4 (spec 0019 AC-20): the band, the US travel advisory, the score a day ago.
    pub band: Option<String>,
    pub advisory: Option<i16>,
    pub score_24h: Option<f64>,
}

#[derive(Clone, Debug, Default)]
pub struct StaticCounts {
    pub bases: i64,
    pub nuclear: i64,
    pub chokepoints_nearby: i64,
}

/// Everything one brief needs, gathered by the queries below.
#[derive(Clone, Debug, Default)]
pub struct Inputs {
    pub instability: Instability,
    pub hazards: HazardCounts,
    pub hazards_observed_at: Option<String>,
    pub conflict_7d: i64,
    pub conflict_observed_at: Option<String>,
    pub statics: StaticCounts,
    pub news: Vec<Value>,
    pub news_observed_at: Option<String>,
    pub markets: Vec<Value>,
    /// UCDP's verified events of the last 180 days (spec 0017 AC-30).
    pub ucdp: Vec<UcdpEvent>,
}

/// One UCDP event as the brief reads it.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct UcdpEvent {
    pub observed_at: i64,
    pub violence: i64,
    pub deaths: i64,
    pub conflict: String,
    pub place: Option<String>,
    pub sides: Option<String>,
    pub headline: Option<String>,
}

/// The conflict block's UCDP figures, None without events: events and deaths of the
/// last 90 days by violence type, the deaths trend against the 90 days before, the
/// top 3 conflicts by deaths and the 5 latest events.
pub fn ucdp_block(events: &[UcdpEvent], now: i64) -> Option<Value> {
    let d90 = 90 * 86_400;
    let recent: Vec<&UcdpEvent> = events
        .iter()
        .filter(|e| e.observed_at > now - d90)
        .collect();
    let before: i64 = events
        .iter()
        .filter(|e| e.observed_at <= now - d90 && e.observed_at > now - 2 * d90)
        .map(|e| e.deaths)
        .sum();
    if recent.is_empty() && before == 0 {
        return None;
    }
    let by = |t: i64| {
        let of: Vec<&&UcdpEvent> = recent.iter().filter(|e| e.violence == t).collect();
        json!({ "events": of.len(), "deaths": of.iter().map(|e| e.deaths).sum::<i64>() })
    };
    let deaths: i64 = recent.iter().map(|e| e.deaths).sum();
    let change =
        (before > 0).then(|| ((deaths - before) as f64 / before as f64 * 100.0).round() as i64);
    let trend = match change {
        Some(c) if c > 10 => "rising",
        Some(c) if c < -10 => "falling",
        Some(_) => "steady",
        None if deaths > 0 => "new",
        None => "steady",
    };
    let mut conflicts: Vec<(String, i64)> = Vec::new();
    for e in &recent {
        match conflicts.iter_mut().find(|(n, _)| *n == e.conflict) {
            Some(c) => c.1 += e.deaths,
            None => conflicts.push((e.conflict.clone(), e.deaths)),
        }
    }
    conflicts.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    let mut latest = recent.clone();
    latest.sort_by(|a, b| {
        b.observed_at
            .cmp(&a.observed_at)
            .then_with(|| b.deaths.cmp(&a.deaths))
    });
    let day =
        |t: i64| chrono::DateTime::from_timestamp(t, 0).map(|d| d.format("%Y-%m-%d").to_string());
    Some(json!({
        "events_90d": recent.len(),
        "deaths_90d": deaths,
        "by_type": { "state_based": by(1), "non_state": by(2), "one_sided": by(3) },
        "deaths_prev_90d": before,
        "change_pct": change,
        "trend": trend,
        "top_conflicts": conflicts.iter().take(3).map(|(n, d)| json!({ "name": n, "deaths": d })).collect::<Vec<_>>(),
        "latest": latest.iter().take(5).map(|e| json!({
            "date": day(e.observed_at), "place": e.place, "deaths": e.deaths, "sides": e.sides, "headline": e.headline,
        })).collect::<Vec<_>>(),
        "observed_at": recent.iter().map(|e| e.observed_at).max().and_then(|t| chrono::DateTime::from_timestamp(t, 0)).map(|d| d.format("%Y-%m-%dT%H:%M:%SZ").to_string()),
    }))
}

/// Every country's UCDP events of the last 180 days, from the conflict layer's rows.
async fn ucdp_by_country(db: &Db) -> Result<HashMap<String, Vec<UcdpEvent>>, LayerError> {
    let rows = db
        .client()
        .query(
            "SELECT country, extract(epoch from observed_at)::bigint, props FROM map_events_latest \
             WHERE layer = 'conflict' AND event_key LIKE 'ucdp:%' AND country IS NOT NULL AND observed_at > now() - interval '180 days'",
            &[],
        )
        .await
        .map_err(pg)?;
    let mut out: HashMap<String, Vec<UcdpEvent>> = HashMap::new();
    for r in rows {
        let p: Value = r.get(2);
        let s = |k: &str| p.get(k).and_then(Value::as_str).map(str::to_string);
        out.entry(r.get(0)).or_default().push(UcdpEvent {
            observed_at: r.get(1),
            violence: p.get("violence").and_then(Value::as_i64).unwrap_or(3),
            deaths: p.get("deaths_best").and_then(Value::as_i64).unwrap_or(0),
            conflict: s("conflict").unwrap_or_default(),
            place: s("place"),
            sides: s("actors"),
            headline: s("headline"),
        });
    }
    Ok(out)
}

fn round1(v: Option<f64>) -> Value {
    match v {
        Some(x) => json!((x * 10.0).round() / 10.0),
        None => Value::Null,
    }
}

fn computed_ts(at: &str) -> i64 {
    chrono::DateTime::parse_from_rfc3339(at)
        .map(|d| d.timestamp())
        .unwrap_or(0)
}

/// The brief JSON for one country (pure; the shape the panel reads).
pub fn assemble(facts: &CountryFacts, i: &Inputs, computed_at: &str) -> Value {
    let ins = &i.instability;
    let scorecard = json!([
        { "factor": "Unrest", "value": round1(ins.sub_u) },
        { "factor": "Conflict", "value": round1(ins.sub_c) },
        { "factor": "Security", "value": round1(ins.sub_s) },
        { "factor": "Information", "value": round1(ins.sub_i) },
        { "factor": "Hazards", "value": hazards_score(&i.hazards) },
    ]);
    json!({
        "country": facts.iso,
        "name": facts.name,
        "flag": flag_of(&facts.iso),
        "center": [facts.center.0, facts.center.1],
        "computed_at": computed_at,
        "instability": {
            "score": ins.score.map(|s| s.round() as i64),
            "trend": trend_word(ins.trend.as_deref()),
            "sub": { "unrest": round1(ins.sub_u), "conflict": round1(ins.sub_c), "security": round1(ins.sub_s), "information": round1(ins.sub_i) },
            "observed_at": ins.observed_at,
            "band": ins.band,
            "advisory_level": ins.advisory,
            "change_24h": ins.score.zip(ins.score_24h).map(|(s, d)| (s - d).round() as i64),
            "version": crate::cii::VERSION,
        },
        "scorecard": scorecard,
        "economy": {
            "population": facts.population,
            "gdp_md": facts.gdp_md,
            "income_group": facts.income_group,
            "economy": facts.economy,
            "continent": facts.continent,
            "subregion": facts.subregion,
            "observed_at": facts.vintage.map(|y| format!("{y}-01-01T00:00:00Z")),
        },
        "security": {
            "conflict_events_7d": i.conflict_7d,
            "conflict_events_24h": i.hazards.conflict_24h,
            "bases": i.statics.bases,
            "nuclear": i.statics.nuclear,
            "chokepoints_nearby": i.statics.chokepoints_nearby,
            "observed_at": i.conflict_observed_at,
            "ucdp": ucdp_block(&i.ucdp, computed_ts(computed_at)),
        },
        "hazards": {
            "quakes_7d": i.hazards.quakes_7d,
            "fires_24h": i.hazards.fires_24h,
            "volcanoes_active": i.hazards.volcanoes_active,
            "storms_active": i.hazards.storms_active,
            "air_quality_worst": i.hazards.air_quality_worst.map(|a| a.round() as i64),
            "observed_at": i.hazards_observed_at,
        },
        "news": i.news,
        "news_observed_at": i.news_observed_at,
        "markets": i.markets,
        "sources": {
            "instability": "GEV CII v4 from UCDP, GDELT, Jev ratings, military flights, IODA outages, US travel advisories, USGS and FIRMS",
            "economy": "Natural Earth",
            "news": ["Google News RSS", "webz.io (top 20)", "RSS wire"],
            "hazards": ["USGS", "NASA FIRMS", "NASA EONET", "Open-Meteo"],
            "security": ["GDELT", "UCDP GED", "GEV curated sets"],
        },
    })
}

// --- static sets, tagged once ------------------------------------------------

fn points_of(geojson: &str) -> Vec<(f64, f64)> {
    let root: Value = serde_json::from_str(geojson).unwrap_or(Value::Null);
    root.get("features")
        .and_then(|f| f.as_array())
        .map(|fs| {
            fs.iter()
                .filter_map(|f| {
                    let c = f.get("geometry")?.get("coordinates")?.as_array()?;
                    Some((c.first()?.as_f64()?, c.get(1)?.as_f64()?))
                })
                .collect()
        })
        .unwrap_or_default()
}

/// Bases and nuclear sites by the country that contains them; chokepoints by the
/// countries whose grown bounding box contains them (they sit at sea).
pub fn static_counts() -> &'static HashMap<String, StaticCounts> {
    static CELL: OnceLock<HashMap<String, StaticCounts>> = OnceLock::new();
    CELL.get_or_init(|| {
        let countries = geo::countries();
        let mut out: HashMap<String, StaticCounts> = HashMap::new();
        for (lon, lat) in points_of(BASES_GEOJSON) {
            if let Some(iso) = countries.country_of(lon, lat) {
                out.entry(iso.to_string()).or_default().bases += 1;
            }
        }
        for (lon, lat) in points_of(NUCLEAR_GEOJSON) {
            if let Some(iso) = countries.country_of(lon, lat) {
                out.entry(iso.to_string()).or_default().nuclear += 1;
            }
        }
        let isos: Vec<String> = countries.isos().map(String::from).collect();
        for (lon, lat) in points_of(CHOKEPOINTS_GEOJSON) {
            for iso in &isos {
                if countries.near_bbox(iso, lon, lat, CHOKEPOINT_MARGIN_DEG) {
                    out.entry(iso.clone()).or_default().chokepoints_nearby += 1;
                }
            }
        }
        out
    })
}

// --- queries (all countries at once) -----------------------------------------

fn pg(e: tokio_postgres::Error) -> LayerError {
    LayerError::Db(e.to_string())
}

async fn instability_rows(db: &Db) -> Result<HashMap<String, Instability>, LayerError> {
    let rows = db
        .client()
        .query(
            "SELECT country, score::float8, trend::text, sub_u::float8, sub_c::float8, sub_s::float8, sub_i::float8, \
                    to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"'), band, advisory_level, score_24h::float8 \
             FROM country_instability",
            &[],
        )
        .await
        .map_err(pg)?;
    Ok(rows
        .into_iter()
        .map(|r| {
            (
                r.get::<_, String>(0),
                Instability {
                    score: r.get::<_, Option<f64>>(1),
                    trend: r.get::<_, Option<String>>(2),
                    sub_u: r.get::<_, Option<f64>>(3),
                    sub_c: r.get::<_, Option<f64>>(4),
                    sub_s: r.get::<_, Option<f64>>(5),
                    sub_i: r.get::<_, Option<f64>>(6),
                    observed_at: r.get::<_, Option<String>>(7),
                    band: r.get::<_, Option<String>>(8),
                    advisory: r.get::<_, Option<i16>>(9),
                    score_24h: r.get::<_, Option<f64>>(10),
                },
            )
        })
        .collect())
}

/// Max observed_at per country over `layers` (ISO 8601 text), plus the max job
/// success over those layers as the fallback for countries with no rows.
async fn observed_by_country(
    db: &Db,
    layers: &[&str],
) -> Result<(HashMap<String, String>, Option<String>), LayerError> {
    let layers: Vec<String> = layers.iter().map(|s| s.to_string()).collect();
    let rows = db
        .client()
        .query(
            "SELECT country, to_char(max(observed_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"') \
             FROM map_events_latest WHERE layer = ANY($1) AND country IS NOT NULL GROUP BY country",
            &[&layers],
        )
        .await
        .map_err(pg)?;
    let per: HashMap<String, String> = rows
        .into_iter()
        .map(|r| (r.get::<_, String>(0), r.get::<_, String>(1)))
        .collect();
    let job = db
        .client()
        .query_opt(
            "SELECT to_char(max(last_success_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"') FROM feed_jobs WHERE layer = ANY($1)",
            &[&layers],
        )
        .await
        .map_err(pg)?
        .and_then(|r| r.get::<_, Option<String>>(0));
    Ok((per, job))
}

async fn worst_air_quality(db: &Db) -> Result<HashMap<String, f64>, LayerError> {
    let rows = db
        .client()
        .query(
            "SELECT country, max((props->>'us_aqi')::float8) FROM map_events_latest \
             WHERE layer = 'airquality' AND country IS NOT NULL AND (props->>'us_aqi') ~ '^[0-9.]+$' GROUP BY country",
            &[],
        )
        .await
        .map_err(pg)?;
    Ok(rows
        .into_iter()
        .filter_map(|r| Some((r.get::<_, String>(0), r.get::<_, Option<f64>>(1)?)))
        .collect())
}

/// The latest headlines per country: webz (with sentiment) first, then Google News, then the wire.
async fn news_by_country(
    db: &Db,
) -> Result<HashMap<String, (Vec<Value>, Option<String>)>, LayerError> {
    let rows = db
        .client()
        .query(
            "SELECT country, id, headline, source, coalesce(raw->>'site', raw->>'thread_site', source) AS site, \
                    to_char(published_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"'), sentiment_label, url \
             FROM (SELECT *, row_number() OVER (PARTITION BY country ORDER BY (source = 'webz') DESC, (source = 'google_news') DESC, published_at DESC) AS rn \
                   FROM news_items WHERE country IS NOT NULL AND published_at > now() - interval '7 days') x \
             WHERE rn <= $1 ORDER BY country, rn",
            &[&NEWS_PER_COUNTRY],
        )
        .await
        .map_err(pg)?;
    let mut out: HashMap<String, (Vec<Value>, Option<String>)> = HashMap::new();
    for r in rows {
        let country: String = r.get(0);
        let published: Option<String> = r.get(5);
        let entry = out.entry(country).or_default();
        if let Some(p) = &published {
            if entry.1.as_deref().is_none_or(|cur| cur < p.as_str()) {
                entry.1 = Some(p.clone());
            }
        }
        entry.0.push(json!({
            "id": r.get::<_, i64>(1),
            "headline": r.get::<_, String>(2),
            "source": r.get::<_, Option<String>>(3),
            "site": r.get::<_, Option<String>>(4),
            "published_at": published,
            "sentiment_label": r.get::<_, Option<String>>(6),
            "url": r.get::<_, String>(7),
        }));
    }
    Ok(out)
}

/// The open markets per country, soonest to resolve first (the first three go into the brief).
async fn markets_by_country(db: &Db) -> Result<HashMap<String, Vec<Value>>, LayerError> {
    let rows = db
        .client()
        .query(
            "SELECT m.country, m.market_id::text, m.question, to_char(m.resolve_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"'), \
                    (SELECT coalesce(json_agg(round(o.current_price * 10000)::int ORDER BY o.outcome_index), '[]'::json) FROM market_outcomes o WHERE o.market_id = m.id) \
             FROM markets m WHERE m.country IS NOT NULL AND m.status = 'open' ORDER BY m.country, m.resolve_at ASC NULLS LAST",
            &[],
        )
        .await
        .map_err(pg)?;
    let mut out: HashMap<String, Vec<Value>> = HashMap::new();
    for r in rows {
        let country: String = r.get(0);
        let list = out.entry(country).or_default();
        if list.len() >= MARKETS_PER_COUNTRY {
            continue;
        }
        list.push(json!({
            "market_id": r.get::<_, String>(1),
            "question": r.get::<_, String>(2),
            "resolve_at": r.get::<_, Option<String>>(3),
            "prices_bps": r.get::<_, Value>(4),
        }));
    }
    Ok(out)
}

/// `markets.country` for rows with coordinates and no country yet (AC-14b).
pub async fn tag_markets(db: &Db) -> Result<usize, LayerError> {
    let rows = db
        .client()
        .query("SELECT id, latitude::float8, longitude::float8 FROM markets WHERE country IS NULL AND latitude IS NOT NULL AND longitude IS NOT NULL", &[])
        .await
        .map_err(pg)?;
    let mut tagged = 0usize;
    for r in rows {
        let id: i64 = r.get(0);
        let (lat, lon): (f64, f64) = (r.get(1), r.get(2));
        if let Some(iso) = geo::country_of(lon, lat) {
            db.client()
                .execute(
                    "UPDATE markets SET country = $2 WHERE id = $1 AND country IS NULL",
                    &[&id, &iso],
                )
                .await
                .map_err(pg)?;
            tagged += 1;
        }
    }
    Ok(tagged)
}

fn now_iso() -> String {
    chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string()
}

/// One pass: gather every input once, assemble a brief per bundled country, write all rows.
pub async fn build_all(db: &Db) -> Result<usize, LayerError> {
    let instability = instability_rows(db).await?;
    let conflict_7d = counts_by_country(db, "conflict", 7.0 * 24.0, None).await?;
    let conflict_24h = counts_by_country(db, "conflict", 24.0, None).await?;
    let quakes = counts_by_country(db, "quakes", 7.0 * 24.0, Some(("mag", 4.5))).await?;
    let fires = counts_by_country(db, "fires", 24.0, None).await?;
    let volcanoes = counts_by_country(db, "volcanoes", 365.0 * 24.0, None).await?;
    let storms = counts_by_country(db, "storms", 365.0 * 24.0, None).await?;
    let aqi = worst_air_quality(db).await?;
    let (hazard_obs, hazard_job) = observed_by_country(
        db,
        &["quakes", "fires", "volcanoes", "storms", "airquality"],
    )
    .await?;
    let (conflict_obs, conflict_job) = observed_by_country(db, &["conflict"]).await?;
    let news = news_by_country(db).await?;
    let markets = markets_by_country(db).await?;
    let ucdp = ucdp_by_country(db).await?;
    let statics = static_counts();
    let computed_at = now_iso();
    let get = |m: &HashMap<String, i64>, k: &str| m.get(k).copied().unwrap_or(0);

    let mut isos: Vec<String> = Vec::new();
    let mut briefs: Vec<String> = Vec::new();
    for facts in geo::countries().facts() {
        let iso = facts.iso.as_str();
        let hazards = HazardCounts {
            quakes_7d: get(&quakes, iso),
            fires_24h: get(&fires, iso),
            volcanoes_active: get(&volcanoes, iso),
            storms_active: get(&storms, iso),
            air_quality_worst: aqi.get(iso).copied(),
            conflict_24h: get(&conflict_24h, iso),
        };
        let (news_items, news_at) = news.get(iso).cloned().unwrap_or_default();
        let inputs = Inputs {
            instability: instability.get(iso).cloned().unwrap_or_default(),
            hazards,
            hazards_observed_at: hazard_obs.get(iso).cloned().or_else(|| hazard_job.clone()),
            conflict_7d: get(&conflict_7d, iso),
            conflict_observed_at: conflict_obs
                .get(iso)
                .cloned()
                .or_else(|| conflict_job.clone()),
            statics: statics.get(iso).cloned().unwrap_or_default(),
            news: news_items,
            news_observed_at: news_at,
            markets: markets.get(iso).cloned().unwrap_or_default(),
            ucdp: ucdp.get(iso).cloned().unwrap_or_default(),
        };
        isos.push(iso.to_string());
        briefs.push(assemble(facts, &inputs, &computed_at).to_string());
    }
    db.client()
        .execute(
            "INSERT INTO country_briefs (country, brief, computed_at) \
             SELECT t.c, t.b::jsonb, now() FROM unnest($1::text[], $2::text[]) AS t(c, b) \
             ON CONFLICT (country) DO UPDATE SET brief = EXCLUDED.brief, computed_at = EXCLUDED.computed_at",
            &[&isos, &briefs],
        )
        .await
        .map_err(pg)?;
    Ok(isos.len())
}

/// The loop: tag markets, build every brief, sleep `every`.
pub async fn run(db: Arc<Db>, every: Duration) {
    loop {
        match tag_markets(&db).await {
            Ok(n) if n > 0 => tracing::info!(tagged = n, "markets.country tagged"),
            Ok(_) => {}
            Err(e) => tracing::warn!(error = %e, "markets.country tagging failed"),
        }
        let started = std::time::Instant::now();
        match build_all(&db).await {
            Ok(n) => tracing::info!(
                countries = n,
                ms = started.elapsed().as_millis() as u64,
                "country briefs built"
            ),
            Err(e) => tracing::warn!(error = %e, "country briefs failed"),
        }
        tokio::time::sleep(every).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ucdp_figures_by_type_trend_top_conflicts_and_latest() {
        let now = 1_790_280_000; // 2026-09-24T20:00:00Z
        let day = 86_400;
        let ev = |ago: i64, violence: i64, deaths: i64, conflict: &str| UcdpEvent {
            observed_at: now - ago * day,
            violence,
            deaths,
            conflict: conflict.into(),
            place: Some(format!("place {ago}")),
            sides: Some("A vs B".into()),
            headline: Some("h".into()),
        };
        let events = vec![
            ev(3, 1, 20, "Sudan: Government"),
            ev(10, 2, 5, "RSF - Misseriya"),
            ev(40, 3, 30, "RSF - civilians"),
            ev(60, 1, 45, "Sudan: Government"),
            ev(80, 1, 0, "Sudan: Government"),
            ev(100, 1, 50, "Sudan: Government"), // the 90 days before
        ];
        let b = ucdp_block(&events, now).unwrap();
        assert_eq!(
            (b["events_90d"].as_i64(), b["deaths_90d"].as_i64()),
            (Some(5), Some(100))
        );
        assert_eq!(
            b["by_type"]["state_based"],
            json!({ "events": 3, "deaths": 65 })
        );
        assert_eq!(
            b["by_type"]["non_state"],
            json!({ "events": 1, "deaths": 5 })
        );
        assert_eq!(
            b["by_type"]["one_sided"],
            json!({ "events": 1, "deaths": 30 })
        );
        assert_eq!(
            (
                b["deaths_prev_90d"].as_i64(),
                b["change_pct"].as_i64(),
                b["trend"].as_str()
            ),
            (Some(50), Some(100), Some("rising"))
        );
        assert_eq!(
            b["top_conflicts"][0],
            json!({ "name": "Sudan: Government", "deaths": 65 })
        );
        assert_eq!(b["top_conflicts"].as_array().unwrap().len(), 3);
        assert_eq!(b["latest"].as_array().unwrap().len(), 5);
        assert_eq!(b["latest"][0]["place"], "place 3");
        assert_eq!(b["latest"][0]["date"], "2026-09-21");
        assert!(ucdp_block(&[], now).is_none());
        // Only the earlier period: the recent figures are zero and falling.
        let old = ucdp_block(&[ev(120, 1, 9, "X")], now).unwrap();
        assert_eq!(
            (old["deaths_90d"].as_i64(), old["trend"].as_str()),
            (Some(0), Some("falling"))
        );
    }

    #[test]
    fn flags_and_trend_words() {
        assert_eq!(flag_of("NE"), "\u{1F1F3}\u{1F1EA}");
        assert_eq!(flag_of("de"), "\u{1F1E9}\u{1F1EA}");
        assert_eq!(flag_of("XK"), "\u{1F3F3}");
        assert_eq!(trend_word(Some("up")), Some("rising"));
        assert_eq!(trend_word(Some("down")), Some("falling"));
        assert_eq!(trend_word(Some("stable")), Some("steady"));
        assert_eq!(trend_word(None), None);
    }

    #[test]
    fn the_hazards_score_counts_active_kinds_twenty_each_capped_at_100() {
        let none = HazardCounts::default();
        assert_eq!(hazards_score(&none), 0);
        let some = HazardCounts {
            quakes_7d: 1,
            fires_24h: 118,
            air_quality_worst: Some(92.0),
            ..Default::default()
        };
        assert_eq!(
            active_hazard_kinds(&some),
            2,
            "AQI 92 is under the 100 threshold"
        );
        assert_eq!(hazards_score(&some), 40);
        let all = HazardCounts {
            quakes_7d: 1,
            fires_24h: 1,
            volcanoes_active: 1,
            storms_active: 1,
            air_quality_worst: Some(150.0),
            conflict_24h: 1,
        };
        assert_eq!(hazards_score(&all), 100);
    }

    #[test]
    fn an_empty_country_still_gets_a_full_shape() {
        let facts = CountryFacts {
            iso: "NE".into(),
            name: "Niger".into(),
            population: Some(24_206_636),
            gdp_md: Some(12_928),
            income_group: Some("5. Low income".into()),
            economy: Some("7. Least developed region".into()),
            continent: Some("Africa".into()),
            subregion: Some("Western Africa".into()),
            vintage: Some(2019),
            center: (8.0, 17.0),
        };
        let b = assemble(&facts, &Inputs::default(), "2026-09-22T16:00:00Z");
        assert_eq!(b["country"], "NE");
        assert_eq!(b["flag"], "\u{1F1F3}\u{1F1EA}");
        assert_eq!(b["center"], json!([8.0, 17.0]));
        assert!(b["instability"]["score"].is_null());
        assert!(b["instability"]["trend"].is_null());
        assert_eq!(b["scorecard"].as_array().unwrap().len(), 5);
        assert_eq!(b["scorecard"][4]["value"], 0);
        assert_eq!(b["economy"]["observed_at"], "2019-01-01T00:00:00Z");
        assert_eq!(b["security"]["bases"], 0);
        assert!(b["hazards"]["air_quality_worst"].is_null());
        assert_eq!(b["news"].as_array().unwrap().len(), 0);
        assert!(b["news_observed_at"].is_null());
        assert_eq!(b["markets"].as_array().unwrap().len(), 0);
        assert_eq!(b["computed_at"], "2026-09-22T16:00:00Z");
    }

    #[test]
    fn a_filled_brief_carries_each_sections_own_freshness() {
        let facts = CountryFacts {
            iso: "FR".into(),
            name: "France".into(),
            population: None,
            gdp_md: None,
            income_group: None,
            economy: None,
            continent: None,
            subregion: None,
            vintage: None,
            center: (2.0, 46.0),
        };
        let inputs = Inputs {
            instability: Instability {
                score: Some(71.4),
                trend: Some("up".into()),
                sub_u: Some(64.0),
                sub_c: Some(80.25),
                sub_s: Some(70.0),
                sub_i: Some(55.0),
                observed_at: Some("2026-09-22T15:50:00Z".into()),
                band: Some("High".into()),
                advisory: Some(4),
                score_24h: Some(52.0),
            },
            hazards: HazardCounts {
                fires_24h: 118,
                ..Default::default()
            },
            hazards_observed_at: Some("2026-09-22T13:00:00Z".into()),
            conflict_7d: 41,
            conflict_observed_at: Some("2026-09-22T15:40:00Z".into()),
            statics: StaticCounts {
                bases: 2,
                nuclear: 0,
                chokepoints_nearby: 1,
            },
            news: vec![json!({"id": 1, "headline": "h"})],
            news_observed_at: Some("2026-09-22T15:00:00Z".into()),
            markets: vec![json!({"market_id": "1"})],
            ucdp: vec![],
        };
        let b = assemble(&facts, &inputs, "2026-09-22T16:00:00Z");
        assert_eq!(b["security"]["ucdp"], Value::Null); // no UCDP events: no figures
        assert_eq!(b["instability"]["score"], 71);
        assert_eq!(b["instability"]["trend"], "rising");
        assert_eq!(b["instability"]["sub"]["conflict"], 80.3);
        assert_eq!(b["instability"]["band"], "High");
        assert_eq!(b["instability"]["advisory_level"], 4);
        assert_eq!(b["instability"]["change_24h"], 19);
        assert_eq!(b["hazards"]["observed_at"], "2026-09-22T13:00:00Z");
        assert_eq!(b["security"]["observed_at"], "2026-09-22T15:40:00Z");
        assert_eq!(b["security"]["chokepoints_nearby"], 1);
        assert_eq!(b["news_observed_at"], "2026-09-22T15:00:00Z");
        assert_eq!(b["scorecard"][4]["value"], 20);
        assert!(b["economy"]["observed_at"].is_null());
    }

    #[test]
    fn the_bundled_static_sets_tag_by_country() {
        let s = static_counts();
        assert!(
            s.get("US").is_some_and(|c| c.bases >= 1),
            "Norfolk is in the US"
        );
        assert!(
            s.get("IR").is_some_and(|c| c.nuclear >= 1),
            "Natanz is in Iran"
        );
        assert!(
            s.values().any(|c| c.chokepoints_nearby >= 1),
            "some country is near a chokepoint"
        );
    }
}
