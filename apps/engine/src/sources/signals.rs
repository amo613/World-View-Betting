//! Economy, hazards and attention (spec 0017 `econ_release`, `hazard`, `attention`):
//! - BLS (v1, keyless): the CPI index; a year over year change in tenths of a percent,
//!   the value published on the release day (the NSA index is not revised). FRED with
//!   the release day as its real time window gives the same first release: the
//!   acceptance probe compares them.
//! - NHC current storms: a storm's Saffir Simpson category (0 below hurricane);
//!   SWPC: the highest planetary Kp in a window, in hundredths.
//! - Wikimedia: an article's views of a day; GitHub: a repository's stars. Counts
//!   "first observed at or above" a mark are early and final once seen (AC-15).
use async_trait::async_trait;
use serde_json::Value;

use crate::feeds::{now_secs, FeedAdapter, FeedError, FeedReading};

fn json(body: &str) -> Result<Value, FeedError> {
    serde_json::from_str(body).map_err(|e| FeedError::Parse(e.to_string()))
}

async fn get(client: &reqwest::Client, url: &str) -> Result<String, FeedError> {
    let resp = client
        .get(url)
        .send()
        .await
        .map_err(|e| FeedError::Http(e.without_url().to_string()))?;
    if !resp.status().is_success() {
        return Err(FeedError::Http(format!(
            "{} answered {}",
            url.split('?').next().unwrap_or(url),
            resp.status()
        )));
    }
    resp.text()
        .await
        .map_err(|e| FeedError::Http(e.to_string()))
}

fn reading(value: i64) -> FeedReading {
    FeedReading {
        value,
        observed_at: now_secs(),
    }
}

// --- Economy ---------------------------------------------------------------------

/// The index of a month from a BLS v1 answer (`period` M01..M12).
pub fn bls_index(
    body: &str,
    series: &str,
    year: i32,
    month: u32,
) -> Result<Option<f64>, FeedError> {
    let v = json(body)?;
    if v.get("status").and_then(Value::as_str) != Some("REQUEST_SUCCEEDED") {
        return Err(FeedError::Parse(format!(
            "BLS: {}",
            v.get("message").map(|m| m.to_string()).unwrap_or_default()
        )));
    }
    let data = v
        .pointer("/Results/series")
        .and_then(Value::as_array)
        .and_then(|s| {
            s.iter()
                .find(|x| x.get("seriesID").and_then(Value::as_str) == Some(series))
        })
        .and_then(|x| x.get("data")?.as_array())
        .ok_or_else(|| FeedError::Parse(format!("series {series} missing")))?;
    let period = format!("M{month:02}");
    Ok(data
        .iter()
        .find(|d| {
            d.get("year").and_then(Value::as_str) == Some(&year.to_string())
                && d.get("period").and_then(Value::as_str) == Some(&period)
        })
        .and_then(|d| d.get("value")?.as_str()?.parse().ok()))
}

/// A year over year change in tenths of a percent, rounded half away from zero the way
/// BLS rounds its published percent changes.
pub fn yoy_tenths(now: f64, year_ago: f64) -> i64 {
    ((now / year_ago - 1.0) * 1_000.0).round() as i64
}

/// FRED observations of one real time window: the value of a date (first release when
/// the window is the release day).
pub fn fred_value(body: &str, date: &str) -> Result<Option<f64>, FeedError> {
    let v = json(body)?;
    let obs = v
        .get("observations")
        .and_then(Value::as_array)
        .ok_or_else(|| FeedError::Parse("no observations".into()))?;
    Ok(obs
        .iter()
        .find(|o| o.get("date").and_then(Value::as_str) == Some(date))
        .and_then(|o| o.get("value")?.as_str()?.parse().ok()))
}

/// `bls`, query `CUUR0000SA0:yoy:2026-08`: that month's change against the same month a
/// year before, in tenths of a percent; no data until the month is published.
pub struct Bls {
    client: reqwest::Client,
}

impl Bls {
    pub fn new() -> Self {
        Self {
            client: crate::layers::http(),
        }
    }
}

pub fn bls_query(q: &str) -> Option<(String, i32, u32)> {
    let mut p = q.trim().split(':');
    let series = p.next()?.to_string();
    (p.next()? == "yoy").then_some(())?;
    let (y, m) = p.next()?.split_once('-')?;
    let (y, m): (i32, u32) = (y.parse().ok()?, m.parse().ok()?);
    ((1..=12).contains(&m) && !series.is_empty()).then_some((series, y, m))
}

#[async_trait]
impl FeedAdapter for Bls {
    fn source_id(&self) -> &str {
        "bls"
    }

    async fn fetch(&self, query: &str) -> Result<FeedReading, FeedError> {
        let (series, y, m) = bls_query(query)
            .ok_or_else(|| FeedError::Parse(format!("not a BLS query: {query}")))?;
        let resp = self
            .client
            .post("https://api.bls.gov/publicAPI/v1/timeseries/data/")
            .json(&serde_json::json!({ "seriesid": [series], "startyear": (y - 1).to_string(), "endyear": y.to_string() }))
            .send()
            .await
            .map_err(|e| FeedError::Http(e.without_url().to_string()))?;
        let body = resp
            .text()
            .await
            .map_err(|e| FeedError::Http(e.to_string()))?;
        match (
            bls_index(&body, &series, y, m)?,
            bls_index(&body, &series, y - 1, m)?,
        ) {
            (Some(now), Some(ago)) => Ok(reading(yoy_tenths(now, ago))),
            _ => Err(FeedError::NoData),
        }
    }
}

// --- Hazards ---------------------------------------------------------------------

/// The Saffir Simpson category of a sustained wind in knots (0 below a hurricane).
pub fn category_of_knots(kt: i64) -> i64 {
    match kt {
        k if k >= 137 => 5,
        k if k >= 113 => 4,
        k if k >= 96 => 3,
        k if k >= 83 => 2,
        k if k >= 64 => 1,
        _ => 0,
    }
}

/// A storm's current category from NHC's CurrentStorms (by name, any basin).
pub fn storm_category(body: &str, name: &str) -> Result<Option<i64>, FeedError> {
    let v = json(body)?;
    let storms = v
        .get("activeStorms")
        .and_then(Value::as_array)
        .ok_or_else(|| FeedError::Parse("no activeStorms".into()))?;
    Ok(storms
        .iter()
        .find(|s| {
            s.get("name")
                .and_then(Value::as_str)
                .is_some_and(|n| n.eq_ignore_ascii_case(name))
        })
        .and_then(|s| {
            s.get("intensity")
                .and_then(|i| i.as_i64().or_else(|| i.as_str()?.parse().ok()))
        })
        .map(category_of_knots))
}

/// The highest planetary Kp in `[start, end)` (unix seconds), in hundredths.
pub fn max_kp(body: &str, start: i64, end: i64) -> Result<Option<i64>, FeedError> {
    let v = json(body)?;
    let rows = v
        .as_array()
        .ok_or_else(|| FeedError::Parse("not a Kp list".into()))?;
    Ok(rows
        .iter()
        .filter_map(|r| {
            let t = chrono::NaiveDateTime::parse_from_str(
                r.get("time_tag")?.as_str()?,
                "%Y-%m-%dT%H:%M:%S",
            )
            .ok()?
            .and_utc()
            .timestamp();
            let kp = r.get("Kp")?.as_f64()?;
            (t >= start && t < end).then(|| (kp * 100.0).round() as i64)
        })
        .max())
}

/// `hazard`, query `storm:<name>` or `kp:<start>..<end>`.
pub struct Hazards {
    client: reqwest::Client,
}

impl Hazards {
    pub fn new() -> Self {
        Self {
            client: crate::layers::http(),
        }
    }
}

#[async_trait]
impl FeedAdapter for Hazards {
    fn source_id(&self) -> &str {
        "hazards"
    }

    async fn fetch(&self, query: &str) -> Result<FeedReading, FeedError> {
        if let Some(name) = query.trim().strip_prefix("storm:") {
            let body = get(&self.client, "https://www.nhc.noaa.gov/CurrentStorms.json").await?;
            return storm_category(&body, name)?
                .map(reading)
                .ok_or(FeedError::NoData);
        }
        if let Some((a, b)) = query
            .trim()
            .strip_prefix("kp:")
            .and_then(|w| w.split_once(".."))
        {
            let (start, end): (i64, i64) = (
                a.parse()
                    .map_err(|_| FeedError::Parse("bad window".into()))?,
                b.parse()
                    .map_err(|_| FeedError::Parse("bad window".into()))?,
            );
            let body = get(
                &self.client,
                "https://services.swpc.noaa.gov/products/noaa-planetary-k-index.json",
            )
            .await?;
            return max_kp(&body, start, end)?
                .map(reading)
                .ok_or(FeedError::NoData);
        }
        Err(FeedError::Parse(format!("not a hazard query: {query}")))
    }
}

// --- Attention -------------------------------------------------------------------

/// A Wikimedia article's user views on a day (`YYYYMMDD`); None until the day is complete.
pub fn pageviews_of_day(body: &str, day: &str) -> Result<Option<i64>, FeedError> {
    let v = json(body)?;
    let items = v
        .get("items")
        .and_then(Value::as_array)
        .ok_or_else(|| FeedError::Parse("no items".into()))?;
    Ok(items
        .iter()
        .find(|i| {
            i.get("timestamp")
                .and_then(Value::as_str)
                .is_some_and(|t| t.starts_with(day))
        })
        .and_then(|i| i.get("views")?.as_i64()))
}

pub fn github_stars(body: &str) -> Result<i64, FeedError> {
    json(body)?
        .get("stargazers_count")
        .and_then(Value::as_i64)
        .ok_or_else(|| FeedError::Parse("no stargazers_count".into()))
}

/// `attention`, query `wiki:<project>/<Article>:<YYYYMMDD>`, `github:<owner>/<repo>` or
/// `youtube:<video id>` (views).
pub struct Attention {
    client: reqwest::Client,
    captions: crate::sources::youtube::Captions,
}

impl Attention {
    pub fn new() -> Self {
        Self {
            client: crate::layers::http(),
            captions: crate::sources::youtube::Captions::new(None, None),
        }
    }
}

/// Wikimedia asks for a descriptive agent with a contact (its API policy).
const WIKIMEDIA_AGENT: &str =
    "GodsEyeViewPrediction/0.1 (devnet prediction market; contact via the repository)";

#[async_trait]
impl FeedAdapter for Attention {
    fn source_id(&self) -> &str {
        "attention"
    }

    async fn fetch(&self, query: &str) -> Result<FeedReading, FeedError> {
        let q = query.trim();
        if let Some(rest) = q.strip_prefix("wiki:") {
            let (article, day) = rest
                .rsplit_once(':')
                .ok_or_else(|| FeedError::Parse(format!("not a wiki query: {query}")))?;
            let (project, title) = article
                .split_once('/')
                .ok_or_else(|| FeedError::Parse(format!("not a wiki article: {query}")))?;
            let url = format!("https://wikimedia.org/api/rest_v1/metrics/pageviews/per-article/{project}/all-access/user/{title}/daily/{day}/{day}");
            let resp = self
                .client
                .get(&url)
                .header("user-agent", WIKIMEDIA_AGENT)
                .send()
                .await
                .map_err(|e| FeedError::Http(e.without_url().to_string()))?;
            if resp.status().as_u16() == 404 {
                return Err(FeedError::NoData); // the day is not complete yet
            }
            let body = resp
                .text()
                .await
                .map_err(|e| FeedError::Http(e.to_string()))?;
            return pageviews_of_day(&body, day)?
                .map(reading)
                .ok_or(FeedError::NoData);
        }
        if let Some(repo) = q.strip_prefix("github:") {
            return Ok(reading(github_stars(
                &get(
                    &self.client,
                    &format!("https://api.github.com/repos/{repo}"),
                )
                .await?,
            )?));
        }
        if let Some(id) = q.strip_prefix("youtube:") {
            return Ok(reading(self.captions.video(id).await?.views as i64));
        }
        Err(FeedError::Parse(format!("not an attention query: {query}")))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const BLS: &str = include_str!("../../../../tests/fixtures/bls/cpi-u.json");
    const FRED: &str = include_str!("../../../../tests/fixtures/fred/cpiaucsl.json");
    const NHC: &str = include_str!("../../../../tests/fixtures/nhc/CurrentStorms.json");
    const KP: &str = include_str!("../../../../tests/fixtures/swpc/kp.json");
    const WIKI: &str =
        include_str!("../../../../tests/fixtures/wikimedia_pageviews/donald-trump-2026-09.json");
    const GH: &str = include_str!("../../../../tests/fixtures/github/rust-lang-rust.json");

    #[test]
    fn cpi_year_over_year_from_bls_matches_fred_on_the_release() {
        let now = bls_index(BLS, "CUUR0000SA0", 2026, 8).unwrap().unwrap();
        let ago = bls_index(BLS, "CUUR0000SA0", 2025, 8).unwrap().unwrap();
        assert_eq!(now, 334.98);
        // FRED's NSA CPI in the release day's real time window carries the same August value.
        assert_eq!(fred_value(FRED, "2026-08-01").unwrap(), Some(334.98));
        // 334.980 against 323.976: 3.4 %. A month BLS could not publish ("-") is no value.
        assert_eq!(ago, 323.976);
        assert_eq!(yoy_tenths(now, ago), 34);
        assert_eq!(bls_index(BLS, "CUUR0000SA0", 2025, 10).unwrap(), None);
        assert_eq!(bls_index(BLS, "CUUR0000SA0", 2026, 12).unwrap(), None);
        assert_eq!(
            bls_query("CUUR0000SA0:yoy:2026-08"),
            Some(("CUUR0000SA0".into(), 2026, 8))
        );
        assert_eq!(bls_query("CUUR0000SA0:level:2026-08"), None);
    }

    #[test]
    fn storms_map_to_categories_and_kp_to_the_window_maximum() {
        assert_eq!(
            [63, 64, 82, 83, 96, 113, 136, 137].map(category_of_knots),
            [0, 1, 1, 2, 3, 4, 4, 5]
        );
        assert_eq!(storm_category(NHC, "fay").unwrap(), Some(0)); // a 45 kt tropical storm
        assert_eq!(storm_category(NHC, "nobody").unwrap(), None);
        let start = chrono::NaiveDate::from_ymd_opt(2026, 9, 17)
            .unwrap()
            .and_hms_opt(0, 0, 0)
            .unwrap()
            .and_utc()
            .timestamp();
        let m = max_kp(KP, start, start + 7 * 86_400).unwrap().unwrap();
        assert!((0..=900).contains(&m), "{m}");
        assert_eq!(max_kp(KP, 0, 1).unwrap(), None);
    }

    #[test]
    fn views_of_a_day_and_stars() {
        assert_eq!(pageviews_of_day(WIKI, "20260923").unwrap(), Some(37_665));
        assert_eq!(pageviews_of_day(WIKI, "20260930").unwrap(), None);
        assert_eq!(github_stars(GH).unwrap(), 119_119);
    }
}
