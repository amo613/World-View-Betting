//! Energy-Charts day ahead electricity prices (keyless, CC BY 4.0, Bundesnetzagentur
//! and SMARD; spec 0019 AC-18 `energy_price`). The source for a market "does the
//! day ahead price in a zone go negative on a delivery day" and the `power_prices`
//! map layer. A delivery day is a Central European day (CET or CEST). Energy-Charts
//! answers 429 to a burst of calls, so the layer reads one zone at a time with a
//! pause. Parsers and the day math are pure and tested.
use async_trait::async_trait;
use chrono::{Datelike, NaiveDate, TimeZone, Utc, Weekday};
use serde_json::{json, Value};

use crate::feeds::{FeedAdapter, FeedError, FeedReading};
use crate::layers::{get_text, LayerError, MapEvent};

const BASE: &str = "https://api.energy-charts.info/price";

/// The bidding zones on the map: code, name, and a point (the zone's main city).
pub const ZONES: [(&str, &str, f64, f64); 12] = [
    ("DE-LU", "Germany and Luxembourg", 50.11, 8.68),
    ("FR", "France", 48.86, 2.35),
    ("NL", "Netherlands", 52.37, 4.90),
    ("BE", "Belgium", 50.85, 4.35),
    ("AT", "Austria", 48.21, 16.37),
    ("CH", "Switzerland", 47.38, 8.54),
    ("PL", "Poland", 52.23, 21.01),
    ("CZ", "Czechia", 50.08, 14.44),
    ("DK1", "West Denmark", 56.16, 10.20),
    ("ES", "Spain", 40.42, -3.70),
    ("IT-North", "North Italy", 45.46, 9.19),
    ("HU", "Hungary", 47.50, 19.04),
];

/// The last Sunday of `month` (March or October) at 01:00 UTC, when EU clocks change.
fn change_at(year: i32, month: u32) -> i64 {
    let first_next = NaiveDate::from_ymd_opt(year, month + 1, 1).expect("valid month");
    let mut d = first_next.pred_opt().expect("a day before");
    while d.weekday() != Weekday::Sun {
        d = d.pred_opt().expect("a day before");
    }
    Utc.from_utc_datetime(&d.and_hms_opt(1, 0, 0).expect("01:00"))
        .timestamp()
}

/// The Central European offset from UTC (hours) at a UTC instant: 2 in summer time.
pub fn cet_offset_hours(utc: i64) -> i64 {
    let year = Utc
        .timestamp_opt(utc, 0)
        .single()
        .map_or(1970, |t| t.year());
    if utc >= change_at(year, 3) && utc < change_at(year, 10) {
        2
    } else {
        1
    }
}

/// The UTC bounds `[start, end)` of a Central European delivery day.
pub fn delivery_day(day: NaiveDate) -> (i64, i64) {
    let local_midnight = |d: NaiveDate| {
        let naive = Utc
            .from_utc_datetime(&d.and_hms_opt(0, 0, 0).expect("midnight"))
            .timestamp();
        // The offset at local midnight: try summer time first, fall back to winter.
        let summer = naive - 2 * 3_600;
        if cet_offset_hours(summer) == 2 {
            summer
        } else {
            naive - 3_600
        }
    };
    (
        local_midnight(day),
        local_midnight(day + chrono::Days::new(1)),
    )
}

/// The Central European day holding a UTC instant.
pub fn cet_day_of(utc: i64) -> NaiveDate {
    Utc.timestamp_opt(utc + cet_offset_hours(utc) * 3_600, 0)
        .single()
        .map(|t| t.date_naive())
        .unwrap_or_default()
}

/// Price points (unix second, EUR/MWh) from an Energy-Charts answer.
pub fn points(body: &str) -> Result<Vec<(i64, f64)>, String> {
    let v: Value = serde_json::from_str(body).map_err(|e| e.to_string())?;
    let ts = v
        .get("unix_seconds")
        .and_then(Value::as_array)
        .ok_or("no unix_seconds")?;
    let ps = v.get("price").and_then(Value::as_array).ok_or("no price")?;
    Ok(ts
        .iter()
        .zip(ps)
        .filter_map(|(t, p)| Some((t.as_i64()?, p.as_f64()?)))
        .collect())
}

/// How many price intervals of `[start, end)` are below zero; None until the whole
/// day is published (its first and last intervals present).
pub fn negatives_in(points: &[(i64, f64)], start: i64, end: i64) -> Option<i64> {
    let day: Vec<&(i64, f64)> = points
        .iter()
        .filter(|(t, _)| *t >= start && *t < end)
        .collect();
    let step = day
        .windows(2)
        .map(|w| w[1].0 - w[0].0)
        .min()
        .filter(|s| *s > 0)?;
    let complete = day.first()?.0 == start && day.last()?.0 + step >= end;
    complete.then(|| day.iter().filter(|(_, p)| *p < 0.0).count() as i64)
}

/// One zone's map point: the price now, the day's range and its negative intervals,
/// and tomorrow's negatives once published.
pub fn zone_event(
    zone: (&str, &str, f64, f64),
    points: &[(i64, f64)],
    now: i64,
) -> Option<MapEvent> {
    let (code, name, lat, lon) = zone;
    let today = delivery_day(cet_day_of(now));
    let tomorrow = delivery_day(cet_day_of(now) + chrono::Days::new(1));
    let day: Vec<f64> = points
        .iter()
        .filter(|(t, _)| *t >= today.0 && *t < today.1)
        .map(|(_, p)| *p)
        .collect();
    let now_price = points
        .iter()
        .filter(|(t, _)| *t <= now)
        .max_by_key(|(t, _)| *t)
        .map(|(_, p)| *p)?;
    let min = day.iter().cloned().fold(f64::INFINITY, f64::min);
    let max = day.iter().cloned().fold(f64::NEG_INFINITY, f64::max);
    Some(MapEvent {
        key: code.to_string(),
        name: format!("{name}: {now_price:.2} EUR/MWh"),
        lat,
        lon,
        observed_at: now,
        country: None,
        props: json!({
            "zone": code,
            "zone_name": name,
            "price_now": now_price,
            "min_today": if min.is_finite() { json!(min) } else { Value::Null },
            "max_today": if max.is_finite() { json!(max) } else { Value::Null },
            "negative_today": negatives_in(points, today.0, today.1),
            "negative_tomorrow": negatives_in(points, tomorrow.0, tomorrow.1),
            "unit": "EUR/MWh",
            "source": "Energy-Charts (Bundesnetzagentur | SMARD.de, CC BY 4.0)",
        }),
    })
}

fn url(zone: &str, from: NaiveDate, to: NaiveDate) -> String {
    format!("{BASE}?bzn={zone}&start={from}&end={to}")
}

/// The `power_prices` layer: every zone, one call each, 20 seconds apart; a zone
/// that fails is left out of this run (its last row stays until it expires).
pub async fn fetch_layer(client: reqwest::Client) -> Result<Vec<MapEvent>, LayerError> {
    let now = Utc::now().timestamp();
    let today = cet_day_of(now);
    let mut out = Vec::new();
    let mut last_err = None;
    for (i, zone) in ZONES.iter().enumerate() {
        if i > 0 {
            tokio::time::sleep(std::time::Duration::from_secs(20)).await;
        }
        let body = match get_text(&client, &url(zone.0, today, today + chrono::Days::new(2))).await
        {
            Ok(b) => b,
            Err(e) => {
                let stop = e.is_throttle();
                last_err = Some(e);
                if stop {
                    break;
                }
                continue;
            }
        };
        if let Some(e) = points(&body).ok().and_then(|p| zone_event(*zone, &p, now)) {
            out.push(e);
        }
    }
    match (out.is_empty(), last_err) {
        (true, Some(e)) => Err(e),
        _ => Ok(out),
    }
}

/// `energy_price`, query `neg:<zone>:<YYYY-MM-DD>`: the negative price intervals of
/// that delivery day; no data until the day ahead auction result is published.
pub struct EnergyPrices {
    client: reqwest::Client,
}

impl EnergyPrices {
    pub fn new() -> Self {
        Self {
            client: crate::layers::http(),
        }
    }
}

impl Default for EnergyPrices {
    fn default() -> Self {
        Self::new()
    }
}

/// Parse `neg:<zone>:<YYYY-MM-DD>`.
pub fn parse_query(q: &str) -> Option<(String, NaiveDate)> {
    let rest = q.trim().strip_prefix("neg:")?;
    let (zone, day) = rest.rsplit_once(':')?;
    let known = ZONES.iter().any(|z| z.0 == zone);
    let day = NaiveDate::parse_from_str(day, "%Y-%m-%d").ok()?;
    known.then(|| (zone.to_string(), day))
}

#[async_trait]
impl FeedAdapter for EnergyPrices {
    fn source_id(&self) -> &str {
        "energy_price"
    }

    async fn fetch(&self, query: &str) -> Result<FeedReading, FeedError> {
        let (zone, day) =
            parse_query(query).ok_or_else(|| FeedError::Parse(format!("bad query {query}")))?;
        let resp = self
            .client
            .get(url(&zone, day, day + chrono::Days::new(1)))
            .send()
            .await
            .map_err(|e| FeedError::Http(e.without_url().to_string()))?;
        if !resp.status().is_success() {
            return Err(FeedError::Http(format!("energy-charts {}", resp.status())));
        }
        let body = resp
            .text()
            .await
            .map_err(|e| FeedError::Http(e.to_string()))?;
        let (start, end) = delivery_day(day);
        let n = negatives_in(&points(&body).map_err(FeedError::Parse)?, start, end)
            .ok_or(FeedError::NoData)?;
        Ok(FeedReading {
            value: n,
            observed_at: end,
        })
    }

    fn as_of(&self, query: &str) -> Option<i64> {
        parse_query(query).map(|(_, d)| delivery_day(d).1)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_delivery_day_follows_central_european_time() {
        // 26 September 2026 is summer time: 22:00 UTC the day before to 22:00 UTC.
        let (s, e) = delivery_day(NaiveDate::from_ymd_opt(2026, 9, 26).unwrap());
        assert_eq!((s, e), (1_790_373_600, 1_790_460_000));
        // 25 October 2026 has 25 hours (clocks go back at 01:00 UTC).
        let (s, e) = delivery_day(NaiveDate::from_ymd_opt(2026, 10, 25).unwrap());
        assert_eq!(e - s, 25 * 3_600);
        // 5 December is winter time: 23:00 UTC the day before.
        let (s, _) = delivery_day(NaiveDate::from_ymd_opt(2026, 12, 5).unwrap());
        assert_eq!(s % 86_400, 23 * 3_600);
        assert_eq!(cet_day_of(1_790_373_600).to_string(), "2026-09-26");
        assert_eq!(cet_day_of(1_790_373_599).to_string(), "2026-09-25");
    }

    #[test]
    fn counts_negative_intervals_of_a_complete_day_only() {
        let (s, e) = (1_000_000 - 1_000_000 % 900, 0);
        let _ = e;
        let day: Vec<(i64, f64)> = (0..96)
            .map(|i| (s + i * 900, if (40..44).contains(&i) { -1.5 } else { 20.0 }))
            .collect();
        assert_eq!(negatives_in(&day, s, s + 86_400), Some(4));
        // The day's last interval missing: not published yet.
        assert_eq!(negatives_in(&day[..95], s, s + 86_400), None);
        assert_eq!(negatives_in(&[], s, s + 86_400), None);
    }

    #[test]
    fn reads_points_and_queries() {
        let body =
            r#"{"unix_seconds":[1790373600,1790374500],"price":[12.5,-3.0],"unit":"EUR / MWh"}"#;
        assert_eq!(
            points(body).unwrap(),
            vec![(1_790_373_600, 12.5), (1_790_374_500, -3.0)]
        );
        assert_eq!(
            parse_query("neg:DE-LU:2026-09-27"),
            Some((
                "DE-LU".into(),
                NaiveDate::from_ymd_opt(2026, 9, 27).unwrap()
            ))
        );
        assert_eq!(parse_query("neg:XX:2026-09-27"), None);
        assert_eq!(parse_query("min:DE-LU:2026-09-27"), None);
    }

    #[test]
    fn a_zone_point_carries_the_price_now_and_the_day() {
        let now = 1_790_380_000; // 26 September, 01:46 CEST
        let (s, _) = delivery_day(NaiveDate::from_ymd_opt(2026, 9, 26).unwrap());
        let pts: Vec<(i64, f64)> = (0..96).map(|i| (s + i * 900, 10.0 - i as f64)).collect();
        let e = zone_event(ZONES[0], &pts, now).unwrap();
        assert_eq!(e.key, "DE-LU");
        assert_eq!(e.props["min_today"], -85.0);
        assert_eq!(e.props["negative_today"], 85);
        assert_eq!(e.props["negative_tomorrow"], Value::Null);
    }
}
