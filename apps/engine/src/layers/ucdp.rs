//! UCDP GED events in the existing `conflict` layer (spec 0017 source adapters, "UCDP
//! as a display feed"): no new layer, toggle or label. The job `conflict_ucdp` checks
//! once a day for the newest monthly candidate release (`26.0.8` holds August 2026)
//! and writes its events as conflict points keyed `ucdp:<id>`, dated by `date_end`.
//! The layer shows them for 90 days (GDELT keeps its 7); the rows stay 400 days for
//! the country brief and the instability index. A release replaces the rows of the
//! months it covers. The first run backfills the last 400 days: this year's monthly
//! candidates and the previous year from the yearly GED (`26.1` holds up to 2025).
//! The country is the event's own (`country_id`, a Gleditsch and Ward code, through a
//! static table), not side A's (`gwnoa`), so a foreign intervention counts where it
//! happened.
use std::collections::BTreeSet;
use std::sync::Arc;

use chrono::{DateTime, Datelike, NaiveDate, Utc};
use serde_json::{json, Value};

use super::{LayerError, LayerSpec, MapEvent};
use crate::db::Db;

const D: i64 = 24 * 3_600;
pub const SPEC: LayerSpec = LayerSpec {
    job: "conflict_ucdp",
    layer: "conflict",
    source: "ucdp",
    interval_secs: 86_400,
    window_secs: 90 * D,
    retention_secs: 400 * D,
    replace_set: false,
};
/// The key prefix of UCDP rows: the GDELT counts and the layer's 7 day retention skip them.
pub const KEY_PREFIX: &str = "ucdp:";
const API: &str = "https://ucdpapi.pcr.uu.se/api/gedevents";
const PAGE_SIZE: usize = 1_000;

/// Gleditsch and Ward state codes to ISO 3166 alpha 2.
const GW_ISO2: &[(i64, &str)] = &[
    (2, "US"),
    (20, "CA"),
    (31, "BS"),
    (40, "CU"),
    (41, "HT"),
    (42, "DO"),
    (51, "JM"),
    (52, "TT"),
    (53, "BB"),
    (54, "DM"),
    (55, "GD"),
    (56, "LC"),
    (57, "VC"),
    (58, "AG"),
    (60, "KN"),
    (70, "MX"),
    (80, "BZ"),
    (90, "GT"),
    (91, "HN"),
    (92, "SV"),
    (93, "NI"),
    (94, "CR"),
    (95, "PA"),
    (100, "CO"),
    (101, "VE"),
    (110, "GY"),
    (115, "SR"),
    (130, "EC"),
    (135, "PE"),
    (140, "BR"),
    (145, "BO"),
    (150, "PY"),
    (155, "CL"),
    (160, "AR"),
    (165, "UY"),
    (200, "GB"),
    (205, "IE"),
    (210, "NL"),
    (211, "BE"),
    (212, "LU"),
    (220, "FR"),
    (221, "MC"),
    (223, "LI"),
    (225, "CH"),
    (230, "ES"),
    (232, "AD"),
    (235, "PT"),
    (255, "DE"),
    (260, "DE"),
    (265, "DE"),
    (290, "PL"),
    (305, "AT"),
    (310, "HU"),
    (315, "CZ"),
    (316, "CZ"),
    (317, "SK"),
    (325, "IT"),
    (331, "SM"),
    (338, "MT"),
    (339, "AL"),
    (340, "RS"),
    (341, "ME"),
    (343, "MK"),
    (344, "HR"),
    (345, "RS"),
    (346, "BA"),
    (347, "XK"),
    (349, "SI"),
    (350, "GR"),
    (352, "CY"),
    (355, "BG"),
    (359, "MD"),
    (360, "RO"),
    (365, "RU"),
    (366, "EE"),
    (367, "LV"),
    (368, "LT"),
    (369, "UA"),
    (370, "BY"),
    (371, "AM"),
    (372, "GE"),
    (373, "AZ"),
    (375, "FI"),
    (380, "SE"),
    (385, "NO"),
    (390, "DK"),
    (395, "IS"),
    (402, "CV"),
    (403, "ST"),
    (404, "GW"),
    (411, "GQ"),
    (420, "GM"),
    (432, "ML"),
    (433, "SN"),
    (434, "BJ"),
    (435, "MR"),
    (436, "NE"),
    (437, "CI"),
    (438, "GN"),
    (439, "BF"),
    (450, "LR"),
    (451, "SL"),
    (452, "GH"),
    (461, "TG"),
    (471, "CM"),
    (475, "NG"),
    (481, "GA"),
    (482, "CF"),
    (483, "TD"),
    (484, "CG"),
    (490, "CD"),
    (500, "UG"),
    (501, "KE"),
    (510, "TZ"),
    (516, "BI"),
    (517, "RW"),
    (520, "SO"),
    (522, "DJ"),
    (530, "ET"),
    (531, "ER"),
    (540, "AO"),
    (541, "MZ"),
    (551, "ZM"),
    (552, "ZW"),
    (553, "MW"),
    (560, "ZA"),
    (565, "NA"),
    (570, "LS"),
    (571, "BW"),
    (572, "SZ"),
    (580, "MG"),
    (581, "KM"),
    (590, "MU"),
    (591, "SC"),
    (600, "MA"),
    (615, "DZ"),
    (616, "TN"),
    (620, "LY"),
    (625, "SD"),
    (626, "SS"),
    (630, "IR"),
    (640, "TR"),
    (645, "IQ"),
    (651, "EG"),
    (652, "SY"),
    (660, "LB"),
    (663, "JO"),
    (666, "IL"),
    (670, "SA"),
    (678, "YE"),
    (680, "YE"),
    (690, "KW"),
    (692, "BH"),
    (694, "QA"),
    (696, "AE"),
    (698, "OM"),
    (700, "AF"),
    (701, "TM"),
    (702, "TJ"),
    (703, "KG"),
    (704, "UZ"),
    (705, "KZ"),
    (710, "CN"),
    (712, "MN"),
    (713, "TW"),
    (731, "KP"),
    (732, "KR"),
    (740, "JP"),
    (750, "IN"),
    (760, "BT"),
    (770, "PK"),
    (771, "BD"),
    (775, "MM"),
    (780, "LK"),
    (781, "MV"),
    (790, "NP"),
    (800, "TH"),
    (811, "KH"),
    (812, "LA"),
    (816, "VN"),
    (817, "VN"),
    (820, "MY"),
    (830, "SG"),
    (835, "BN"),
    (840, "PH"),
    (850, "ID"),
    (860, "TL"),
    (900, "AU"),
    (910, "PG"),
    (920, "NZ"),
    (935, "VU"),
    (940, "SB"),
    (946, "KI"),
    (947, "TV"),
    (950, "FJ"),
    (955, "TO"),
    (970, "NR"),
    (983, "MH"),
    (986, "PW"),
    (987, "FM"),
    (990, "WS"),
];

pub fn iso2_of_gw(code: i64) -> Option<&'static str> {
    GW_ISO2
        .iter()
        .find(|(c, _)| *c == code)
        .map(|(_, iso)| *iso)
}

pub fn violence_label(t: i64) -> &'static str {
    match t {
        1 => "State based conflict",
        2 => "Non state conflict",
        _ => "One sided violence",
    }
}

fn where_precision(p: i64) -> &'static str {
    match p {
        1 => "exact location",
        2 => "within 25 km",
        3 => "district",
        4 => "province",
        5 => "region",
        6 => "country",
        _ => "international waters or airspace",
    }
}

fn date_precision(p: i64) -> &'static str {
    match p {
        1 => "exact day",
        2 => "within 2 to 6 days",
        3 => "within a week",
        4 => "within a month",
        _ => "more than a month",
    }
}

fn int(v: &Value, k: &str) -> Option<i64> {
    v.get(k)
        .and_then(|x| x.as_i64().or_else(|| x.as_str()?.trim().parse().ok()))
}

fn text(v: &Value, k: &str) -> Option<String> {
    v.get(k)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

/// One GED event as a conflict point; None without an id, a place or an end date.
pub fn event_of(e: &Value) -> Option<MapEvent> {
    let id = int(e, "id")?;
    let (lat, lon) = (e.get("latitude")?.as_f64()?, e.get("longitude")?.as_f64()?);
    let end = NaiveDate::parse_from_str(&text(e, "date_end")?, "%Y-%m-%d").ok()?;
    let start = text(e, "date_start")
        .and_then(|s| NaiveDate::parse_from_str(&s, "%Y-%m-%d").ok())
        .unwrap_or(end);
    let violence = int(e, "type_of_violence").unwrap_or(3);
    let (best, low, high) = (int(e, "best").unwrap_or(0), int(e, "low"), int(e, "high"));
    let deaths = match (low, high) {
        (Some(l), Some(h)) if l != h => format!("{best} ({l} to {h})"),
        _ => best.to_string(),
    };
    let side_a = text(e, "side_a");
    let side_b = text(e, "side_b");
    let actors = match (&side_a, &side_b) {
        (Some(a), Some(b)) => Some(format!("{a} vs {b}")),
        (Some(a), None) => Some(a.clone()),
        _ => None,
    };
    let place = [
        text(e, "where_description"),
        text(e, "adm_2"),
        text(e, "adm_1"),
    ]
    .into_iter()
    .flatten()
    .collect::<Vec<_>>()
    .join(", ");
    let conflict = text(e, "conflict_name").unwrap_or_else(|| violence_label(violence).to_string());
    let dates = if start == end {
        end.to_string()
    } else {
        format!("{start} to {end}")
    };
    Some(MapEvent {
        key: format!("{KEY_PREFIX}{id}"),
        name: conflict.clone(),
        lat,
        lon,
        observed_at: end.and_hms_opt(12, 0, 0)?.and_utc().timestamp(),
        // UCDP books Gaza and the West Bank under Israel (GW 666); the map tags them
        // Palestine by location, as the other layers do. Elsewhere UCDP's own
        // country beats the coarse 1:110m borders.
        country: match crate::geo::country_of(lon, lat).as_deref() {
            Some("PS") => Some("PS".to_string()),
            _ => int(e, "country_id")
                .and_then(iso2_of_gw)
                .map(str::to_string),
        },
        props: json!({
            "source": "UCDP GED",
            "event_type": violence_label(violence),
            "violence": violence,
            "conflict": conflict,
            "dyad": text(e, "dyad_name"),
            "actors": actors,
            "side_a": side_a,
            "side_b": side_b,
            "deaths": deaths,
            "deaths_best": best,
            "civilians": int(e, "deaths_civilians"),
            "place": (!place.is_empty()).then_some(place),
            "location_precision": int(e, "where_prec").map(where_precision),
            "dates": dates,
            "date_precision": int(e, "date_prec").map(date_precision),
            "headline": text(e, "source_headline").map(|h| h.replace(';', "; ")),
            "office": text(e, "source_office").map(|h| h.replace(';', "; ")),
            "source_date": text(e, "source_date").map(|h| h.replace(';', "; ")),
            "sources": int(e, "number_of_sources"),
            "month": end.format("%Y-%m").to_string(),
        }),
    })
}

/// One API page: its events and the number of pages.
pub fn parse_page(body: &str) -> Result<(Vec<MapEvent>, usize), LayerError> {
    let v: Value = serde_json::from_str(body).map_err(|e| LayerError::Parse(e.to_string()))?;
    let result = v
        .get("Result")
        .and_then(Value::as_array)
        .ok_or_else(|| LayerError::Parse("no Result".into()))?;
    let pages = v.get("TotalPages").and_then(Value::as_u64).unwrap_or(0) as usize;
    Ok((result.iter().filter_map(event_of).collect(), pages))
}

/// The months a release covers.
pub fn months_of(events: &[MapEvent]) -> Vec<String> {
    events
        .iter()
        .filter_map(|e| e.props.get("month")?.as_str().map(str::to_string))
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect()
}

/// The monthly candidate versions to look for, newest first: this month back to three
/// months ago (`26.0.9`, `26.0.8`, ...), crossing into the previous year.
pub fn candidate_versions(now: i64) -> Vec<(i32, u32)> {
    let Some(d) = DateTime::<Utc>::from_timestamp(now, 0) else {
        return vec![];
    };
    let (mut y, mut m) = (d.year(), d.month());
    let mut out = Vec::new();
    for _ in 0..4 {
        out.push((y, m));
        if m == 1 {
            y -= 1;
            m = 12;
        } else {
            m -= 1;
        }
    }
    out
}

pub fn candidate(y: i32, m: u32) -> String {
    format!("{}.0.{m}", y % 100)
}

/// The releases a run reads, by the releases already stored: this year's monthly
/// candidates still missing, the previous year's last 400 days when its yearly GED
/// is not stored ("yearly", resolved by the caller), and always the newest month. A
/// release that failed before is asked again the next day.
pub fn backfill(
    year: i32,
    month: u32,
    present: &BTreeSet<String>,
    from: NaiveDate,
) -> Vec<(String, Option<(NaiveDate, NaiveDate)>)> {
    let mut out = Vec::new();
    let last_year_end = NaiveDate::from_ymd_opt(year - 1, 12, 31).unwrap_or_default();
    if from <= last_year_end && !present.contains(&format!("{}.1", year % 100)) {
        out.push(("yearly".to_string(), Some((from, last_year_end))));
    }
    out.extend(
        (1..month)
            .map(|m| candidate(year, m))
            .filter(|v| !present.contains(v))
            .map(|v| (v, None)),
    );
    out.push((candidate(year, month), None));
    out
}

struct Api<'a> {
    client: &'a reqwest::Client,
    key: &'a str,
}

impl Api<'_> {
    /// One page, asked again once after a network error (the API is slow: 15 to 45
    /// seconds a page, and a body can break off).
    async fn page(
        &self,
        version: &str,
        page: usize,
        range: Option<(NaiveDate, NaiveDate)>,
    ) -> Result<(Vec<MapEvent>, usize), LayerError> {
        match self.page_once(version, page, range).await {
            Err(LayerError::Network(e)) => {
                tracing::info!(version, page, error = %e, "ucdp: page failed; asking once more");
                self.page_once(version, page, range).await
            }
            r => r,
        }
    }

    async fn page_once(
        &self,
        version: &str,
        page: usize,
        range: Option<(NaiveDate, NaiveDate)>,
    ) -> Result<(Vec<MapEvent>, usize), LayerError> {
        let mut url = format!("{API}/{version}?pagesize={PAGE_SIZE}&page={page}");
        if let Some((a, b)) = range {
            url.push_str(&format!("&StartDate={a}&EndDate={b}"));
        }
        let resp = self
            .client
            .get(&url)
            .header("x-ucdp-access-token", self.key)
            .send()
            .await
            .map_err(|e| LayerError::Network(e.without_url().to_string()))?;
        if !resp.status().is_success() {
            return Err(LayerError::Http {
                status: resp.status().as_u16(),
                url: format!("{API}/{version}"),
            });
        }
        parse_page(
            &resp
                .text()
                .await
                .map_err(|e| LayerError::Network(e.to_string()))?,
        )
    }

    /// Every event of a version (within the range), page by page.
    async fn all(
        &self,
        version: &str,
        range: Option<(NaiveDate, NaiveDate)>,
    ) -> Result<Vec<MapEvent>, LayerError> {
        let (mut events, pages) = self.page(version, 0, range).await?;
        for p in 1..pages {
            events.extend(self.page(version, p, range).await?.0);
        }
        for e in &mut events {
            e.props["release"] = json!(version);
        }
        Ok(events)
    }

    /// Whether a version exists and holds events (one small request).
    async fn exists(&self, version: &str) -> bool {
        let url = format!("{API}/{version}?pagesize=1&page=0");
        let Ok(resp) = self
            .client
            .get(&url)
            .header("x-ucdp-access-token", self.key)
            .send()
            .await
        else {
            return false;
        };
        let Ok(v) = resp.json::<Value>().await else {
            return false;
        };
        v.get("TotalCount")
            .and_then(Value::as_u64)
            .is_some_and(|n| n > 0)
    }
}

/// The months a release is named for: a monthly candidate `26.0.8` covers August
/// 2026, the yearly GED `26.1` the previous year (from `from` on). Late events of other
/// months inside a release never make it replace those months.
pub fn covered_months(version: &str, from: NaiveDate) -> Vec<String> {
    let parts: Vec<&str> = version.split('.').collect();
    let year = |yy: &str| yy.parse::<i32>().ok().map(|y| 2000 + y);
    match parts[..] {
        [yy, "0", m] => match (year(yy), m.parse::<u32>()) {
            (Some(y), Ok(m)) if (1..=12).contains(&m) => vec![format!("{y}-{m:02}")],
            _ => vec![],
        },
        [yy, "1"] => match year(yy) {
            Some(y) => (1..=12u32)
                .map(|m| (y - 1, m))
                .filter(|(y, m)| NaiveDate::from_ymd_opt(*y, *m, 28).is_some_and(|d| d >= from))
                .map(|(y, m)| format!("{y}-{m:02}"))
                .collect(),
            None => vec![],
        },
        _ => vec![],
    }
}

/// Before a release is written: drop its own earlier rows and the rows it supersedes
/// (other releases' rows of the months it is named for).
async fn replace_release(db: &Db, version: &str, months: &[String]) -> Result<(), LayerError> {
    let c = db.client();
    let pg = |e: tokio_postgres::Error| LayerError::Db(e.to_string());
    let like = format!("{KEY_PREFIX}%");
    c.execute(
        "DELETE FROM map_events_latest WHERE layer = 'conflict' AND event_key LIKE $1 AND (props->>'release' = $2 OR props->>'month' = ANY($3))",
        &[&like, &version, &months],
    )
    .await
    .map_err(pg)?;
    Ok(())
}

async fn retention(db: &Db) -> Result<(), LayerError> {
    let pg = |e: tokio_postgres::Error| LayerError::Db(e.to_string());
    let like = format!("{KEY_PREFIX}%");
    let secs = SPEC.retention_secs as f64;
    db.client()
        .execute("DELETE FROM map_events_latest WHERE layer = 'conflict' AND event_key LIKE $1 AND observed_at < now() - make_interval(secs => $2::float8)", &[&like, &secs])
        .await
        .map_err(pg)?;
    Ok(())
}

/// The daily run: the newest monthly release (the backfill on the first run), each
/// release replacing the months it covers.
pub async fn fetch(
    _shared: reqwest::Client,
    db: Arc<Db>,
    key: String,
) -> Result<Vec<MapEvent>, LayerError> {
    retention(&db).await?;
    // Its own client: an archive page takes about 35 seconds, past the layers' 30.
    let client = reqwest::Client::builder()
        .user_agent("GodsEyeView/1.0 (+https://godseyeview.app; free public-data map)")
        .timeout(std::time::Duration::from_secs(180))
        .build()
        .map_err(|e| LayerError::Network(e.to_string()))?;
    let api = Api {
        client: &client,
        key: &key,
    };
    let now = crate::now_ts();
    let mut newest = None;
    for (y, m) in candidate_versions(now) {
        if api.exists(&candidate(y, m)).await {
            newest = Some((y, m));
            break;
        }
    }
    let Some((year, month)) = newest else {
        return Ok(vec![]);
    };
    let present: BTreeSet<String> = db
        .client()
        .query("SELECT DISTINCT props->>'release' FROM map_events_latest WHERE layer = 'conflict' AND event_key LIKE $1", &[&format!("{KEY_PREFIX}%")])
        .await
        .map_err(|e| LayerError::Db(e.to_string()))?
        .iter()
        .filter_map(|r| r.get::<_, Option<String>>(0))
        .collect();
    let from = DateTime::<Utc>::from_timestamp(now - SPEC.retention_secs, 0)
        .map(|d| d.date_naive())
        .unwrap_or_default();
    let mut releases = backfill(year, month, &present, from);
    // The previous year: the yearly GED when it is out, else its monthly candidates.
    if let Some(i) = releases.iter().position(|(v, _)| v == "yearly") {
        let (_, range) = releases.remove(i);
        let yearly = format!("{}.1", year % 100);
        if api.exists(&yearly).await {
            releases.insert(0, (yearly, range));
        } else {
            releases.splice(
                0..0,
                (1..=12)
                    .map(|m| (candidate(year - 1, m), range))
                    .filter(|(v, _)| !present.contains(v)),
            );
        }
    }
    let mut all = Vec::new();
    for (version, range) in releases {
        if range.is_some_and(|(a, b)| a > b) {
            continue;
        }
        match api.all(&version, range).await {
            Ok(events) if !events.is_empty() => {
                replace_release(&db, &version, &covered_months(&version, from)).await?;
                tracing::info!(version, events = events.len(), "ucdp: release read");
                all.extend(events);
            }
            Ok(_) => {}
            // A missing monthly candidate of the backfill is skipped; the newest must answer.
            Err(e) if version != candidate(year, month) => {
                tracing::warn!(version, error = %e, "ucdp: release skipped")
            }
            Err(e) => return Err(e),
        }
    }
    Ok(newest_per_event(all))
}

/// One row per event: a later release's version of an event wins (one write batch may
/// not touch a key twice).
pub fn newest_per_event(events: Vec<MapEvent>) -> Vec<MapEvent> {
    let mut seen = std::collections::HashSet::new();
    let mut out: Vec<MapEvent> = events
        .into_iter()
        .rev()
        .filter(|e| seen.insert(e.key.clone()))
        .collect();
    out.reverse();
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = include_str!("../../../../tests/fixtures/ucdp/ged-26.1-sample.json");

    #[test]
    fn an_event_in_gaza_is_palestine_although_ucdp_books_it_under_israel() {
        let gaza = SAMPLE
            .replacen("\"latitude\": 12.483371", "\"latitude\": 31.5", 1)
            .replacen("\"longitude\": 14.183386", "\"longitude\": 34.45", 1)
            .replacen("\"country_id\": 475", "\"country_id\": 666", 1);
        let (events, _) = parse_page(&gaza).unwrap();
        assert_eq!(events[0].country.as_deref(), Some("PS"));
    }

    #[test]
    fn a_ged_event_becomes_a_conflict_point_with_its_card_fields() {
        let (events, pages) = parse_page(SAMPLE).unwrap();
        assert_eq!(pages, 9);
        assert_eq!(events.len(), 12);
        let e = &events[0];
        assert_eq!(e.key, "ucdp:591055");
        assert_eq!(e.name, "Nigeria: Islamic State");
        assert_eq!(e.country.as_deref(), Some("NG"));
        assert_eq!(
            e.observed_at,
            NaiveDate::from_ymd_opt(2025, 8, 21)
                .unwrap()
                .and_hms_opt(12, 0, 0)
                .unwrap()
                .and_utc()
                .timestamp()
        );
        let p = &e.props;
        assert_eq!(p["source"], "UCDP GED");
        assert_eq!(p["event_type"], "State based conflict");
        assert_eq!(p["actors"], "Government of Nigeria vs IS");
        assert_eq!(p["dyad"], "Government of Nigeria - IS");
        assert_eq!(
            (
                p["deaths"].as_str(),
                p["deaths_best"].as_i64(),
                p["civilians"].as_i64()
            ),
            (Some("7"), Some(7), Some(0))
        );
        assert_eq!(
            p["place"],
            "Wulgo town, Borno State, Ngala lga, Borno state"
        );
        assert_eq!(
            (
                p["location_precision"].as_str(),
                p["date_precision"].as_str()
            ),
            (Some("exact location"), Some("exact day"))
        );
        assert_eq!(p["office"], "Zagazola; Vanguard");
        assert_eq!(
            (p["sources"].as_i64(), p["month"].as_str()),
            (Some(2), Some("2025-08"))
        );
        // All three violence types are in the sample, with their own countries.
        let kinds: BTreeSet<i64> = events
            .iter()
            .filter_map(|e| e.props["violence"].as_i64())
            .collect();
        assert_eq!(kinds, BTreeSet::from([1, 2, 3]));
        assert!(events.iter().any(|e| e.country.as_deref() == Some("BF")));
        assert_eq!(months_of(&events), vec!["2025-08"]);
    }

    #[test]
    fn a_death_range_and_a_multi_day_event_read_plainly() {
        let e = event_of(&json!({
            "id": 7, "latitude": 15.5, "longitude": 32.5, "date_start": "2026-08-03", "date_end": "2026-08-05", "type_of_violence": 3,
            "best": 12, "low": 10, "high": 15, "deaths_civilians": 12, "side_a": "RSF", "side_b": "Civilians", "country_id": 625,
            "where_prec": 4, "date_prec": 2
        }))
        .unwrap();
        assert_eq!(e.props["deaths"], "12 (10 to 15)");
        assert_eq!(e.props["dates"], "2026-08-03 to 2026-08-05");
        assert_eq!(e.props["event_type"], "One sided violence");
        assert_eq!(e.name, "One sided violence"); // no conflict name
        assert_eq!(e.country.as_deref(), Some("SD"));
        assert_eq!(e.props["place"], Value::Null);
        assert!(event_of(&json!({ "id": 1, "latitude": 1.0, "longitude": 1.0 })).is_none());
        // no date
    }

    #[test]
    fn the_newest_candidate_is_looked_for_back_across_the_year() {
        let sep = NaiveDate::from_ymd_opt(2026, 9, 24)
            .unwrap()
            .and_hms_opt(0, 0, 0)
            .unwrap()
            .and_utc()
            .timestamp();
        assert_eq!(
            candidate_versions(sep),
            vec![(2026, 9), (2026, 8), (2026, 7), (2026, 6)]
        );
        let feb = NaiveDate::from_ymd_opt(2027, 2, 3)
            .unwrap()
            .and_hms_opt(0, 0, 0)
            .unwrap()
            .and_utc()
            .timestamp();
        assert_eq!(
            candidate_versions(feb),
            vec![(2027, 2), (2027, 1), (2026, 12), (2026, 11)]
        );
        assert_eq!(candidate(2026, 8), "26.0.8");
    }

    #[test]
    fn a_run_reads_the_missing_releases_and_always_the_newest() {
        let from = NaiveDate::from_ymd_opt(2025, 8, 21).unwrap();
        let none = BTreeSet::new();
        let first: Vec<String> = backfill(2026, 8, &none, from)
            .into_iter()
            .map(|(v, _)| v)
            .collect();
        assert_eq!(
            first,
            vec![
                "yearly", "26.0.1", "26.0.2", "26.0.3", "26.0.4", "26.0.5", "26.0.6", "26.0.7",
                "26.0.8"
            ]
        );
        assert_eq!(
            backfill(2026, 8, &none, from)[0].1,
            Some((from, NaiveDate::from_ymd_opt(2025, 12, 31).unwrap()))
        );
        // Everything stored but April's release (a few late April events elsewhere do
        // not count): April and the newest month again.
        let mut present: BTreeSet<String> = [
            "26.1", "26.0.1", "26.0.2", "26.0.3", "26.0.5", "26.0.6", "26.0.7", "26.0.8",
        ]
        .map(String::from)
        .into();
        let next: Vec<String> = backfill(2026, 8, &present, from)
            .into_iter()
            .map(|(v, _)| v)
            .collect();
        assert_eq!(next, vec!["26.0.4", "26.0.8"]);
        present.insert("26.0.4".into());
        assert_eq!(backfill(2026, 8, &present, from).len(), 1);
        // Once the 400 days lie inside this year, the previous year is not asked for.
        assert_eq!(
            backfill(
                2027,
                3,
                &BTreeSet::new(),
                NaiveDate::from_ymd_opt(2027, 1, 5).unwrap()
            )[0]
            .0,
            "27.0.1"
        );
    }

    #[test]
    fn a_release_replaces_only_the_months_it_is_named_for() {
        let from = NaiveDate::from_ymd_opt(2025, 8, 21).unwrap();
        assert_eq!(covered_months("26.0.8", from), vec!["2026-08"]);
        assert_eq!(covered_months("26.0.12", from), vec!["2026-12"]);
        assert_eq!(
            covered_months("26.1", from),
            vec!["2025-08", "2025-09", "2025-10", "2025-11", "2025-12"]
        );
        assert!(
            covered_months("26.0.13", from).is_empty() && covered_months("junk", from).is_empty()
        );
        // The months of a release's events are only where its late events belong.
        let (events, _) = parse_page(SAMPLE).unwrap();
        assert_eq!(months_of(&events), vec!["2025-08"]);
    }

    #[test]
    fn an_event_in_two_releases_is_written_once_in_its_newest_version() {
        let (mut events, _) = parse_page(SAMPLE).unwrap();
        let mut revised = events[0].clone();
        revised.props["deaths_best"] = json!(9);
        events.push(revised);
        let n = events.len();
        let kept = newest_per_event(events);
        assert_eq!(kept.len(), n - 1);
        assert_eq!(
            kept.iter().find(|e| e.key == "ucdp:591055").unwrap().props["deaths_best"],
            9
        );
    }

    #[test]
    fn gleditsch_ward_codes_map_to_iso2() {
        for (gw, iso) in [
            (475, "NG"),
            (439, "BF"),
            (452, "GH"),
            (700, "AF"),
            (365, "RU"),
            (369, "UA"),
            (666, "IL"),
            (625, "SD"),
            (626, "SS"),
            (255, "DE"),
        ] {
            assert_eq!(iso2_of_gw(gw), Some(iso), "{gw}");
        }
        assert_eq!(iso2_of_gw(1), None);
        let mut codes: Vec<i64> = GW_ISO2.iter().map(|(c, _)| *c).collect();
        codes.sort_unstable();
        codes.dedup();
        assert_eq!(codes.len(), GW_ISO2.len());
    }
}
