//! NASA FIRMS active fire adapter (spec 0006 AC-1, AC-3), a poll source needing a
//! free API key. The query is FIRMS area coordinates ("west,south,east,north"):
//! the count of detections over the last day. A market binds
//! "west,south,east,north;end=<unix>": the detections acquired in the 24 hours
//! before `end`, a closed window that reads the same whenever it is read after
//! `end` (spec 0007 AC-4), so a late read (FIRMS near real time data lands hours
//! after the pass) still counts exactly the window the question names.
use async_trait::async_trait;

use chrono::{DateTime, NaiveDate, NaiveTime};

use super::{observed_at, FeedAdapter, FeedError, FeedReading};

const DEFAULT_BASE: &str = "https://firms.modaps.eosdis.nasa.gov/api/area/csv";
/// VIIRS near real time, the freshest detection product FIRMS offers.
const SOURCE: &str = "VIIRS_SNPP_NRT";
/// One day of detections, matching the "count of fires" a market binds to.
const DAY_RANGE: &str = "1";
const WINDOW_SECS: i64 = 86_400;

/// The area and, for a market, the end of its 24 hour window.
fn parse_query(query: &str) -> (&str, Option<i64>) {
    match query.split_once(";end=") {
        Some((area, end)) => (area, end.trim().parse().ok()),
        None => (query, None),
    }
}

/// Detections acquired in (start, end]: FIRMS gives each row its acquisition date
/// (acq_date, YYYY-MM-DD) and time (acq_time, HHMM, UTC).
pub fn count_in_window(body: &str, start: i64, end: i64) -> Result<i64, FeedError> {
    let mut lines = body.lines().map(str::trim).filter(|l| !l.is_empty());
    let header = lines.next().ok_or(FeedError::NoData)?;
    let cols: Vec<&str> = header.split(',').collect();
    let col = |name: &str| cols.iter().position(|c| c.eq_ignore_ascii_case(name));
    let (Some(d), Some(t)) = (col("acq_date"), col("acq_time")) else {
        return Err(FeedError::Parse(format!(
            "unexpected FIRMS response: {header}"
        )));
    };
    let mut n = 0;
    for line in lines {
        let f: Vec<&str> = line.split(',').collect();
        let (Some(date), Some(time)) = (f.get(d), f.get(t)) else {
            continue;
        };
        let hhmm = format!("{:0>4}", time.trim());
        let (Ok(day), Ok(clock)) = (
            NaiveDate::parse_from_str(date.trim(), "%Y-%m-%d"),
            NaiveTime::parse_from_str(&hhmm, "%H%M"),
        ) else {
            continue;
        };
        let at = day.and_time(clock).and_utc().timestamp();
        if at > start && at <= end {
            n += 1;
        }
    }
    Ok(n)
}

pub struct NasaFirmsAdapter {
    base_url: String,
    client: reqwest::Client,
}

impl NasaFirmsAdapter {
    pub fn new() -> Self {
        Self {
            base_url: DEFAULT_BASE.into(),
            client: crate::layers::http(),
        }
    }
    pub fn with_base(base_url: impl Into<String>) -> Self {
        Self {
            base_url: base_url.into(),
            client: crate::layers::http(),
        }
    }
}

impl Default for NasaFirmsAdapter {
    fn default() -> Self {
        Self::new()
    }
}

/// Count of fire detection rows in a FIRMS area CSV response: every line after
/// the header is one detection. A response whose first line isn't a recognizable
/// FIRMS header (e.g. an API error message) is treated as malformed, not a count.
pub fn parse_fire_count(body: &str) -> Result<i64, FeedError> {
    let mut lines = body.lines().map(str::trim).filter(|l| !l.is_empty());
    let header = lines.next().ok_or(FeedError::NoData)?;
    if !header.to_ascii_lowercase().contains("latitude") {
        return Err(FeedError::Parse(format!(
            "unexpected FIRMS response: {header}"
        )));
    }
    Ok(lines.count() as i64)
}

#[async_trait]
impl FeedAdapter for NasaFirmsAdapter {
    fn source_id(&self) -> &str {
        "firms"
    }

    async fn fetch(&self, query: &str) -> Result<FeedReading, FeedError> {
        let api_key = std::env::var("NASA_FIRMS_API_KEY")
            .map_err(|_| FeedError::Http("missing NASA_FIRMS_API_KEY".to_string()))?;
        let (area, end) = parse_query(query);
        // DATE starts the range and it runs forward: the day the window opens plus the next.
        let url = match end {
            Some(end) => {
                let from = DateTime::from_timestamp(end - WINDOW_SECS, 0)
                    .ok_or_else(|| FeedError::Parse(format!("bad window end {end}")))?
                    .date_naive();
                format!(
                    "{}/{}/{}/{}/2/{}",
                    self.base_url, api_key, SOURCE, area, from
                )
            }
            None => format!(
                "{}/{}/{}/{}/{}",
                self.base_url, api_key, SOURCE, area, DAY_RANGE
            ),
        };
        let resp = self
            .client
            .get(&url)
            .send()
            .await
            .map_err(|e| FeedError::Http(e.without_url().to_string()))?;
        if !resp.status().is_success() {
            return Err(FeedError::Http(format!("status {}", resp.status())));
        }
        let body = resp
            .text()
            .await
            .map_err(|e| FeedError::Http(e.without_url().to_string()))?;
        let value = match end {
            Some(end) => count_in_window(&body, end - WINDOW_SECS, end)?,
            None => parse_fire_count(&body)?,
        };
        Ok(FeedReading {
            value,
            observed_at: observed_at(end),
        })
    }

    fn as_of(&self, query: &str) -> Option<i64> {
        parse_query(query).1
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = "latitude,longitude,bright_ti4,scan,track,acq_date,acq_time,satellite,instrument,confidence,version,bright_ti5,frp,daynight\n\
        40.443,-104.881,300.1,0.4,0.4,2026-01-01,0130,N,VIIRS,n,2.0NRT,285.2,3.4,N\n\
        40.5,-104.9,301.0,0.4,0.4,2026-01-01,0130,N,VIIRS,n,2.0NRT,286.0,4.1,N\n";

    #[test]
    fn counts_fire_detection_rows() {
        assert_eq!(parse_fire_count(SAMPLE).unwrap(), 2);
    }

    #[test]
    fn header_only_is_zero_and_blank_body_is_no_data() {
        let header_only = "latitude,longitude,bright_ti4,scan,track,acq_date,acq_time,satellite,instrument,confidence,version,bright_ti5,frp,daynight\n";
        assert_eq!(parse_fire_count(header_only).unwrap(), 0);
        assert!(matches!(parse_fire_count(""), Err(FeedError::NoData)));
    }

    #[test]
    fn a_market_window_counts_only_the_24_hours_before_its_end() {
        // 2026-01-02T00:00:00Z: rows at 2026-01-01 01:30 (inside) and 2025-12-31 23:59 (outside).
        let end = 1_767_312_000;
        let body = "latitude,longitude,bright_ti4,scan,track,acq_date,acq_time,satellite,instrument,confidence,version,bright_ti5,frp,daynight\n\
            40.4,-104.8,300.1,0.4,0.4,2026-01-01,0130,N,VIIRS,n,2.0NRT,285.2,3.4,N\n\
            40.5,-104.9,301.0,0.4,0.4,2025-12-31,2359,N,VIIRS,n,2.0NRT,286.0,4.1,N\n\
            40.6,-104.9,301.0,0.4,0.4,2026-01-01,130,N,VIIRS,n,2.0NRT,286.0,4.1,N\n";
        assert_eq!(count_in_window(body, end - WINDOW_SECS, end).unwrap(), 2);
        assert_eq!(parse_query("1,2,3,4;end=99"), ("1,2,3,4", Some(99)));
        assert_eq!(parse_query("1,2,3,4"), ("1,2,3,4", None));
    }

    #[test]
    fn malformed_response_is_an_error() {
        assert!(parse_fire_count("Invalid MAP_KEY").is_err());
    }
}
