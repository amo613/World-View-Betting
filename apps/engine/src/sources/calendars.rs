//! Calendars into `scheduled_events` (spec 0017 AC-3 "Where rows come from"): sports
//! fixtures (OpenLigaDB, ESPN, MLB, NHL) and release dates (FRED) are mirrored with
//! their live status, so a moved start or a cancellation reaches the markets on them
//! (the event watcher reacts). Speeches come from the admin (and the agent). Pure
//! mappings, tested on the saved answers; a job refreshes them every 10 minutes.
use std::sync::Arc;
use std::time::Duration;

use chrono::{Days, NaiveDate, Utc};
use serde_json::Value;

use crate::db::Db;

#[derive(Debug, Clone, PartialEq)]
pub struct CalendarEvent {
    pub kind: &'static str,
    pub title: String,
    pub subject: Option<String>,
    pub starts_at: i64,
    pub source: &'static str,
    pub external_ref: String,
    pub status: &'static str,
    pub country: Option<&'static str>,
}

fn ts(s: &str) -> Option<i64> {
    chrono::DateTime::parse_from_rfc3339(s)
        .ok()
        .map(|d| d.timestamp())
}

/// OpenLigaDB matches (a season or a matchday list).
pub fn openligadb_events(body: &str) -> Vec<CalendarEvent> {
    let v: Value = serde_json::from_str(body).unwrap_or(Value::Null);
    v.as_array()
        .into_iter()
        .flatten()
        .filter_map(|m| {
            let home = m.pointer("/team1/teamName")?.as_str()?;
            let away = m.pointer("/team2/teamName")?.as_str()?;
            Some(CalendarEvent {
                kind: "match",
                title: format!("{home} vs {away}"),
                subject: m
                    .pointer("/leagueName")
                    .and_then(Value::as_str)
                    .map(str::to_string),
                starts_at: ts(m.get("matchDateTimeUTC")?.as_str()?)?,
                source: "openligadb",
                external_ref: m.get("matchID")?.as_i64()?.to_string(),
                status: if m
                    .get("matchIsFinished")
                    .and_then(Value::as_bool)
                    .unwrap_or(false)
                {
                    "finished"
                } else {
                    "scheduled"
                },
                country: Some("DE"),
            })
        })
        .collect()
}

/// ESPN scoreboard events of a league path (e.g. `football/nfl`).
pub fn espn_events(body: &str, path: &str) -> Vec<CalendarEvent> {
    let v: Value = serde_json::from_str(body).unwrap_or(Value::Null);
    v.get("events")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|e| {
            let name = e
                .pointer("/status/type/name")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let status = match (
                name,
                e.pointer("/status/type/state").and_then(Value::as_str),
            ) {
                ("STATUS_POSTPONED", _) => "postponed",
                ("STATUS_CANCELED", _) | ("STATUS_CANCELLED", _) => "cancelled",
                (_, Some("in")) => "live",
                (_, Some("post")) => "finished",
                _ => "scheduled",
            };
            Some(CalendarEvent {
                kind: "match",
                title: e.get("name")?.as_str()?.to_string(),
                subject: Some(path.to_string()),
                starts_at: chrono::DateTime::parse_from_str(
                    &format!("{}:00+0000", e.get("date")?.as_str()?.trim_end_matches('Z')),
                    "%Y-%m-%dT%H:%M:%S%z",
                )
                .ok()
                .map(|d| d.timestamp())
                .or_else(|| ts(e.get("date")?.as_str()?))?,
                source: "espn",
                external_ref: format!("{path}:{}", e.get("id")?.as_str()?),
                status,
                country: Some("US"),
            })
        })
        .collect()
}

/// MLB games of a schedule answer.
pub fn mlb_events(body: &str) -> Vec<CalendarEvent> {
    let v: Value = serde_json::from_str(body).unwrap_or(Value::Null);
    v.get("dates")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|d| d.get("games")?.as_array())
        .flatten()
        .filter_map(|g| {
            let state = g
                .pointer("/status/detailedState")
                .and_then(Value::as_str)
                .unwrap_or_default();
            let status = match (
                state,
                g.pointer("/status/abstractGameState")
                    .and_then(Value::as_str),
            ) {
                ("Postponed", _) => "postponed",
                ("Cancelled", _) => "cancelled",
                (_, Some("Final")) => "finished",
                (_, Some("Live")) => "live",
                _ => "scheduled",
            };
            Some(CalendarEvent {
                kind: "match",
                title: format!(
                    "{} at {}",
                    g.pointer("/teams/away/team/name")?.as_str()?,
                    g.pointer("/teams/home/team/name")?.as_str()?
                ),
                subject: Some("MLB".into()),
                starts_at: ts(g.get("gameDate")?.as_str()?)?,
                source: "mlb",
                external_ref: g.get("gamePk")?.as_i64()?.to_string(),
                status,
                country: Some("US"),
            })
        })
        .collect()
}

/// NHL games of a day.
pub fn nhl_events(body: &str) -> Vec<CalendarEvent> {
    let v: Value = serde_json::from_str(body).unwrap_or(Value::Null);
    v.get("games")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|g| {
            let status = match g.get("gameState").and_then(Value::as_str) {
                Some("LIVE" | "CRIT") => "live",
                Some("FINAL" | "OFF") => "finished",
                Some("PPD") => "postponed",
                Some("CNCL") => "cancelled",
                _ => "scheduled",
            };
            Some(CalendarEvent {
                kind: "match",
                title: format!(
                    "{} at {}",
                    g.pointer("/awayTeam/abbrev")?.as_str()?,
                    g.pointer("/homeTeam/abbrev")?.as_str()?
                ),
                subject: Some("NHL".into()),
                starts_at: ts(g.get("startTimeUTC")?.as_str()?)?,
                source: "nhl",
                external_ref: g.get("id")?.as_i64()?.to_string(),
                status,
                country: Some("US"),
            })
        })
        .collect()
}

/// US daylight saving time: from the second Sunday of March to the first Sunday of
/// November (the dates the release clocks follow).
pub fn us_dst(day: NaiveDate) -> bool {
    use chrono::Datelike;
    let nth_sunday = |month: u32, n: u32| {
        let first = NaiveDate::from_ymd_opt(day.year(), month, 1).unwrap_or(day);
        let to_sun = (7 - first.weekday().num_days_from_sunday()) % 7;
        first + Days::new(u64::from(to_sun + 7 * (n - 1)))
    };
    day >= nth_sunday(3, 2) && day < nth_sunday(11, 1)
}

/// A US Eastern wall clock time of a day in unix seconds.
pub fn eastern(day: NaiveDate, hour: u32, minute: u32) -> Option<i64> {
    let offset = if us_dst(day) { 4 } else { 5 };
    Some(day.and_hms_opt(hour, minute, 0)?.and_utc().timestamp() + offset * 3_600)
}

/// FRED release dates as data releases at their Eastern clock time (CPI, release 10,
/// at 8:30).
pub fn fred_release_events(
    body: &str,
    release_id: i64,
    name: &str,
    hour: u32,
    minute: u32,
) -> Vec<CalendarEvent> {
    let v: Value = serde_json::from_str(body).unwrap_or(Value::Null);
    v.get("release_dates")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|r| {
            let day = NaiveDate::parse_from_str(r.get("date")?.as_str()?, "%Y-%m-%d").ok()?;
            Some(CalendarEvent {
                kind: "data_release",
                title: format!("{name} release"),
                subject: Some(name.to_string()),
                starts_at: eastern(day, hour, minute)?,
                source: "fred",
                external_ref: format!("{release_id}:{day}"),
                status: "scheduled",
                country: Some("US"),
            })
        })
        .collect()
}

pub async fn upsert(db: &Db, e: &CalendarEvent) -> Result<(), tokio_postgres::Error> {
    db.client()
        .execute(
            "INSERT INTO scheduled_events (kind, title, subject, starts_at, source, external_ref, status, country, status_checked_at) \
             VALUES ($1::text::scheduled_event_kind, $2, $3, to_timestamp($4::float8), $5, $6, $7::text::scheduled_event_status, $8, now()) \
             ON CONFLICT (source, external_ref) DO UPDATE SET title = EXCLUDED.title, starts_at = EXCLUDED.starts_at, \
               status = EXCLUDED.status, status_checked_at = now()",
            &[&e.kind, &e.title, &e.subject, &(e.starts_at as f64), &e.source, &e.external_ref, &e.status, &e.country],
        )
        .await?;
    Ok(())
}

async fn fetch(client: &reqwest::Client, url: &str) -> Option<String> {
    let r = client.get(url).send().await.ok()?;
    r.status().is_success().then_some(())?;
    r.text().await.ok()
}

/// One refresh: the fixtures of the next week and the upcoming CPI releases.
async fn refresh(db: &Db, client: &reqwest::Client, fred_key: Option<&str>) -> usize {
    let today = Utc::now().date_naive();
    let mut all: Vec<CalendarEvent> = Vec::new();
    let season = if today.format("%m").to_string().parse::<u32>().unwrap_or(1) >= 7 {
        today.format("%Y").to_string()
    } else {
        (today - Days::new(365)).format("%Y").to_string()
    };
    if let Some(b) = fetch(
        client,
        &format!("https://api.openligadb.de/getmatchdata/bl1/{season}"),
    )
    .await
    {
        all.extend(openligadb_events(&b));
    }
    for i in 0..7u64 {
        let day = today + Days::new(i);
        if let Some(b) = fetch(
            client,
            &format!("https://statsapi.mlb.com/api/v1/schedule?sportId=1&date={day}"),
        )
        .await
        {
            all.extend(mlb_events(&b));
        }
        if let Some(b) = fetch(client, &format!("https://api-web.nhle.com/v1/score/{day}")).await {
            all.extend(nhl_events(&b));
        }
        for path in ["football/nfl", "basketball/nba"] {
            let url = format!(
                "https://site.web.api.espn.com/apis/site/v2/sports/{path}/scoreboard?dates={}",
                day.format("%Y%m%d")
            );
            if let Some(b) = fetch(client, &url).await {
                all.extend(espn_events(&b, path));
            }
        }
    }
    if let Some(key) = fred_key {
        let url = format!("https://api.stlouisfed.org/fred/release/dates?release_id=10&file_type=json&include_release_dates_with_no_data=true&sort_order=desc&limit=24&api_key={key}");
        if let Some(b) = fetch(client, &url).await {
            all.extend(fred_release_events(&b, 10, "US CPI", 8, 30));
        }
    }
    // Only the window markets can use: yesterday (status updates) to 60 days ahead.
    let now = Utc::now().timestamp();
    let mut n = 0;
    for e in all
        .iter()
        .filter(|e| e.starts_at > now - 86_400 && e.starts_at < now + 60 * 86_400)
    {
        if upsert(db, e).await.is_ok() {
            n += 1;
        }
    }
    n
}

pub async fn run(db: Arc<Db>, fred_key: Option<String>, every: Duration) {
    let client = crate::layers::http();
    loop {
        let n = refresh(&db, &client, fred_key.as_deref()).await;
        tracing::info!(events = n, "calendars refreshed");
        tokio::time::sleep(every).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const OLDB: &str = include_str!("../../../../tests/fixtures/openligadb/bl1-2026.json");
    const ESPN: &str = include_str!("../../../../tests/fixtures/espn/nfl-scoreboard.json");
    const MLB: &str = include_str!("../../../../tests/fixtures/mlb/schedule-2026-09-23.json");
    const NHL: &str = include_str!("../../../../tests/fixtures/nhl/score-2026-09-23.json");
    const FRED: &str = include_str!("../../../../tests/fixtures/fred/release-dates.json");

    #[test]
    fn fixtures_become_events_with_their_status() {
        let bl = openligadb_events(OLDB);
        let bayern = bl.iter().find(|e| e.external_ref == "83156").unwrap();
        assert_eq!(
            (bayern.title.as_str(), bayern.status, bayern.kind),
            ("FC Bayern München vs VfB Stuttgart", "finished", "match")
        );
        assert_eq!(bayern.starts_at, ts("2026-08-28T18:30:00Z").unwrap());
        let nfl = espn_events(ESPN, "football/nfl");
        let gb = nfl
            .iter()
            .find(|e| e.external_ref == "football/nfl:401872948")
            .unwrap();
        assert_eq!(
            (gb.status, gb.title.as_str()),
            ("scheduled", "Atlanta Falcons at Green Bay Packers")
        );
        assert!(mlb_events(MLB)
            .iter()
            .any(|e| e.external_ref == "824223" && e.status == "finished"));
        assert!(nhl_events(NHL)
            .iter()
            .any(|e| e.external_ref == "2026010035" && e.status == "finished"));
    }

    #[test]
    fn cpi_release_dates_become_data_releases_at_830_eastern() {
        let ev = fred_release_events(FRED, 10, "US CPI", 8, 30);
        // November 10 is standard time (the switch was November 1): 13:30 UTC.
        let nov = ev
            .iter()
            .find(|e| e.external_ref == "10:2026-11-10")
            .unwrap();
        assert_eq!(nov.kind, "data_release");
        assert_eq!(nov.starts_at, ts("2026-11-10T13:30:00Z").unwrap());
        assert!(openligadb_events("not json").is_empty());
    }

    #[test]
    fn daylight_saving_follows_the_us_rules() {
        let d = |y, m, day| NaiveDate::from_ymd_opt(y, m, day).unwrap();
        assert!(!us_dst(d(2026, 3, 7)) && us_dst(d(2026, 3, 8))); // second Sunday of March 2026
        assert!(us_dst(d(2026, 10, 31)) && !us_dst(d(2026, 11, 1))); // first Sunday of November 2026
        assert_eq!(eastern(d(2026, 9, 11), 8, 30), ts("2026-09-11T12:30:00Z"));
    }
}
