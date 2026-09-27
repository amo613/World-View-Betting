//! `engine probe` (spec 0017 acceptance Part 1): every event source once, through the
//! real adapters and parsers, with the value the keeper would compute, and the cross
//! checks where a second source exists: the flight median's spread, Factbase against
//! YouTube captions on the UN speech, the House Clerk against Congress.gov, BLS against
//! FRED, and SearXNG's Google. Keyed sources run only when their key is set. One call
//! per source (OpenSky one credit, UCDP one page); the rate limit headers of
//! Congress.gov, GitHub and OpenSky are printed. A PASS or FAIL table, never a verdict
//! of its own; the exit code is the number of FAILs.
use chrono::{Datelike, Duration as Days, NaiveDate, Utc};
use serde_json::Value;

use crate::config::EngineConfig;
use crate::feeds::{FeedError, FeedRegistry, FlightsMedian};
use crate::research::search::Freshness;
use crate::research::Research;
use crate::sources::transcript::{count_in, UN_2026_COUNTS};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Outcome {
    Pass,
    Fail,
    Skip,
}

#[derive(Debug, Clone)]
pub struct Row {
    pub name: String,
    pub outcome: Outcome,
    pub detail: String,
}

fn row(name: &str, ok: bool, detail: impl Into<String>) -> Row {
    Row {
        name: name.into(),
        outcome: if ok { Outcome::Pass } else { Outcome::Fail },
        detail: detail.into(),
    }
}

fn skip(name: &str, why: &str) -> Row {
    Row {
        name: name.into(),
        outcome: Outcome::Skip,
        detail: why.into(),
    }
}

/// The flight cross check: all three answered, and their spread is at most 10 % of the
/// median (at least 2 aircraft, so a quiet night sky does not fail on one plane).
pub fn flights_agree(counts: &[i64; 3]) -> (i64, bool) {
    let median = crate::feeds::flights::median(counts).unwrap_or(0);
    let spread = counts.iter().max().unwrap_or(&0) - counts.iter().min().unwrap_or(&0);
    let allowed = ((median as f64) * 0.10).ceil().max(2.0) as i64;
    (median, spread <= allowed)
}

/// A busy circle for the hour: London by day in Europe, Chicago in the American
/// evening, Tokyo in the Asian morning.
pub fn flight_circle(utc_hour: u32) -> (&'static str, &'static str) {
    match utc_hour {
        6..=15 => ("London Heathrow, 100 nm", "51.47,-0.454,100"),
        2..=5 => ("Tokyo Haneda, 100 nm", "35.55,139.78,100"),
        _ => ("Chicago O'Hare, 100 nm", "41.978,-87.904,100"),
    }
}

fn header(resp: &reqwest::Response, name: &str) -> String {
    resp.headers()
        .get(name)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("?")
        .to_string()
}

async fn reading(registry: &FeedRegistry, source: &str, query: &str) -> Result<i64, FeedError> {
    registry
        .get(source)
        .ok_or_else(|| FeedError::Parse(format!("no adapter {source}")))?
        .fetch(query)
        .await
        .map(|r| r.value)
}

/// A source that answered: a value, or "no record yet" where the record comes later.
fn answered(name: &str, r: Result<i64, FeedError>, what: &str) -> Row {
    match r {
        Ok(v) => row(name, true, format!("{what} {v}")),
        Err(FeedError::NoData) => row(
            name,
            true,
            format!("{what}: no record yet (the source answered)"),
        ),
        Err(e) => row(name, false, e.to_string()),
    }
}

pub async fn run(cfg: &EngineConfig, registry: &FeedRegistry, research: &Research) -> Vec<Row> {
    let http = crate::layers::http();
    let now = Utc::now();
    let today = now.date_naive();
    let mut rows = Vec::new();

    // Flights: the median of three and its spread.
    let (place, query) = flight_circle(now.hour_of_day());
    let flights = FlightsMedian::new();
    match flights.counts(query).await {
        Ok([Ok(a), Ok(b), Ok(c)]) => {
            let (median, ok) = flights_agree(&[a, b, c]);
            let left = flights
                .opensky_remaining
                .lock()
                .ok()
                .and_then(|l| l.clone())
                .unwrap_or_else(|| "?".into());
            rows.push(row(
                "flights: adsb.lol, adsb.fi, OpenSky",
                ok,
                format!("{place}: {a}, {b}, {c}; median {median}; OpenSky credits left {left}"),
            ));
        }
        Ok(r) => {
            let show = |x: &Result<i64, FeedError>| {
                x.as_ref().map_or_else(|e| e.to_string(), |v| v.to_string())
            };
            rows.push(row(
                "flights: adsb.lol, adsb.fi, OpenSky",
                false,
                format!(
                    "{place}: {} | {} | {}",
                    show(&r[0]),
                    show(&r[1]),
                    show(&r[2])
                ),
            ));
        }
        Err(e) => rows.push(row(
            "flights: adsb.lol, adsb.fi, OpenSky",
            false,
            e.to_string(),
        )),
    }

    // Transcripts: Factbase against the RSBN captions of the UN speech, word by word.
    let factbase = crate::sources::factbase::fetch(
        "https://rollcall.com/factbase/trump/transcript/donald-trump-speech-81st-united-nations-general-assembly-september-22-2026/",
    )
    .await;
    let captions = research.captions.fetch("2MjiYpFSCMA").await;
    match (factbase, captions) {
        (Ok((fb, _)), Ok((_, yt, _))) => {
            let differ: Vec<String> = UN_2026_COUNTS
                .iter()
                .filter_map(|(w, n)| {
                    let (f, y) = (
                        count_in(&fb, Some("Donald Trump"), w),
                        count_in(&yt, None, w),
                    );
                    (f != *n || y != *n)
                        .then(|| format!("{w}: factbase {f}, youtube {y}, expected {n}"))
                })
                .collect();
            rows.push(row(
                "transcripts: Factbase and YouTube captions",
                differ.is_empty(),
                if differ.is_empty() {
                    format!(
                        "UN speech 2026-09-22: all {} words agree",
                        UN_2026_COUNTS.len()
                    )
                } else {
                    differ.join("; ")
                },
            ));
        }
        (f, y) => rows.push(row(
            "transcripts: Factbase and YouTube captions",
            false,
            format!(
                "factbase {}, youtube {}",
                f.map_or_else(|e| e.to_string(), |_| "ok".into()),
                y.map_or_else(|e| e.to_string(), |_| "ok".into())
            ),
        )),
    }

    // Votes: the House Clerk's roll call 240 of 2025 against Congress.gov's record of it.
    let clerk = async {
        let body = http
            .get("https://clerk.house.gov/evs/2025/roll240.xml")
            .send()
            .await
            .ok()?
            .text()
            .await
            .ok()?;
        crate::sources::politics::house_roll(&body).ok()
    }
    .await;
    let congress = async {
        let resp = http
            .get(format!(
                "https://api.congress.gov/v3/house-vote/119/1/240?format=json&api_key={}",
                cfg.congress_gov_api_key
            ))
            .send()
            .await
            .ok()?;
        let left = header(&resp, "x-ratelimit-remaining");
        let v: Value = resp.json().await.ok()?;
        let result = v
            .pointer("/houseRollCallVote/result")
            .and_then(Value::as_str)
            .map(str::to_string)?;
        Some((result, left))
    }
    .await;
    match (clerk, congress) {
        (Some((passed, bill)), Some((result, left))) => {
            let same = passed == matches!(result.as_str(), "Passed" | "Agreed to");
            rows.push(row("votes: House Clerk and Congress.gov", same, format!("roll 240 (2025, {bill}): clerk passed={passed}, congress.gov {result}; Congress.gov calls left {left}")));
        }
        (c, g) => rows.push(row(
            "votes: House Clerk and Congress.gov",
            false,
            format!("clerk {:?}, congress.gov {:?}", c.is_some(), g.map(|x| x.0)),
        )),
    }
    rows.push(answered(
        "congress_gov: bill actions",
        reading(registry, "congress_gov", "119/hr/3424:house").await,
        "HR 3424 passed the House (1 yes)",
    ));

    // Economy: BLS against FRED on the latest CPI index value.
    match &cfg.fred_api_key {
        None => rows.push(skip("economy: BLS and FRED", "FRED_API_KEY is not set")),
        Some(key) => rows.push(economy(&http, key, today).await),
    }

    // Search: SearXNG with Google answering, then the reserve.
    match research
        .search
        .searxng_raw("Federal Reserve interest rate decision", Freshness::Any)
        .await
    {
        Ok((hits, down)) => rows.push(row(
            "search: SearXNG",
            hits.len() >= 5 && !down.iter().any(|e| e == "google"),
            format!(
                "{} results; unresponsive engines: {}",
                hits.len(),
                if down.is_empty() {
                    "none".into()
                } else {
                    down.join(", ")
                }
            ),
        )),
        Err(e) => rows.push(row("search: SearXNG", false, e.to_string())),
    }
    match &cfg.parallel_api_key {
        None => rows.push(skip("search: Parallel", "PARALLEL_API_KEY is not set")),
        Some(key) => match research
            .search
            .parallel(key, "Federal Reserve interest rate decision")
            .await
        {
            Ok(h) => rows.push(row(
                "search: Parallel",
                !h.is_empty(),
                format!("{} results", h.len()),
            )),
            Err(e) => rows.push(row("search: Parallel", false, e.to_string())),
        },
    }
    match &cfg.bundestag_dip_api_key {
        None => rows.push(skip("Bundestag DIP", "BUNDESTAG_DIP_API_KEY is not set")),
        Some(key) => {
            let r = http
                .get(format!(
                    "https://search.dip.bundestag.de/api/v1/vorgang?format=json&apikey={key}"
                ))
                .send()
                .await;
            let n = match r {
                Ok(resp) => resp
                    .json::<Value>()
                    .await
                    .ok()
                    .and_then(|v| v.get("numFound").and_then(Value::as_i64)),
                Err(_) => None,
            };
            rows.push(row(
                "Bundestag DIP",
                n.is_some_and(|n| n > 0),
                format!("{n:?} proceedings"),
            ));
        }
    }
    match &cfg.ucdp_api_key {
        None => rows.push(skip("UCDP", "UCDP_API_KEY is not set")),
        Some(key) => {
            let (y, m) = crate::layers::ucdp::candidate_versions(now.timestamp())
                .into_iter()
                .nth(1)
                .unwrap_or((today.year(), today.month()));
            let version = crate::layers::ucdp::candidate(y, m);
            let r = http
                .get(format!(
                    "https://ucdpapi.pcr.uu.se/api/gedevents/{version}?pagesize=1&page=0"
                ))
                .header("x-ucdp-access-token", key)
                .send()
                .await;
            let n = match r {
                Ok(resp) => resp
                    .json::<Value>()
                    .await
                    .ok()
                    .and_then(|v| v.get("TotalCount").and_then(Value::as_i64)),
                Err(_) => None,
            };
            rows.push(row(
                "UCDP",
                n.is_some(),
                format!("candidate {version}: {n:?} events (one page)"),
            ));
        }
    }

    // The event kinds' own sources, once each.
    let et_today = (now
        - Days::hours(if crate::sources::calendars::us_dst(today) {
            4
        } else {
            5
        }))
    .date_naive();
    let eastern = |d: NaiveDate| crate::sources::calendars::eastern(d, 0, 0).unwrap_or(0);
    let (start, end) = (eastern(et_today), eastern(et_today + Days::days(1)));
    rows.push(answered(
        "truthsocial_mirror",
        reading(registry, "truthsocial_mirror", &format!("{start}..{end}")).await,
        "posts today (US Eastern)",
    ));
    let month_start = today.with_day(1).unwrap_or(today);
    rows.push(answered(
        "executive_orders",
        reading(
            registry,
            "executive_orders",
            &format!("{month_start}..{today}"),
        )
        .await,
        "orders this month",
    ));
    rows.push(answered(
        "abgeordnetenwatch",
        reading(registry, "abgeordnetenwatch", "poll=6657").await,
        "poll 6657 accepted (1 yes)",
    ));
    rows.push(answered(
        "dawum",
        reading(
            registry,
            "dawum",
            &format!(
                "parliament=0;institute=5;party=7;after={}",
                today - Days::days(30)
            ),
        )
        .await,
        "INSA AfD share in tenths",
    ));
    for (name, q, what) in [
        (
            "sports: OpenLigaDB",
            "openligadb:83156",
            "Bayern 5:1 Stuttgart, home minus away",
        ),
        (
            "sports: MLB",
            "mlb:824223:2026-09-23",
            "Tigers 2, Nationals 4, home minus away",
        ),
        (
            "sports: NHL",
            "nhl:2026010035:2026-09-23",
            "Maple Leafs 6, Senators 1, home minus away",
        ),
        (
            "sports: ESPN",
            "espn:football/nfl:401872948:20260924",
            "NFL game, home minus away",
        ),
        (
            "sports: jolpica",
            "f1:2026/14:antonelli",
            "Antonelli won round 14 (1 yes)",
        ),
    ] {
        rows.push(answered(name, reading(registry, "sports", q).await, what));
    }
    let cpi_month = {
        let d = today - Days::days(45);
        format!("{:04}-{:02}", d.year(), d.month())
    };
    rows.push(answered(
        "bls",
        reading(registry, "bls", &format!("CUUR0000SA0:yoy:{cpi_month}")).await,
        &format!("CPI {cpi_month} year over year, tenths"),
    ));
    rows.push(answered(
        "hazards: SWPC Kp",
        reading(
            registry,
            "hazards",
            &format!("kp:{}..{}", now.timestamp() - 2 * 86_400, now.timestamp()),
        )
        .await,
        "max Kp of 2 days, hundredths",
    ));
    rows.push(nhc(&http, registry).await);
    let day = (today - Days::days(2)).format("%Y%m%d");
    rows.push(answered(
        "attention: Wikimedia",
        reading(
            registry,
            "attention",
            &format!("wiki:en.wikipedia/Main_Page:{day}"),
        )
        .await,
        "Main Page views",
    ));
    rows.push(answered(
        "attention: YouTube",
        reading(registry, "attention", "youtube:2MjiYpFSCMA").await,
        "UN speech views",
    ));
    match http
        .get("https://api.github.com/repos/rust-lang/rust")
        .header("accept", "application/vnd.github+json")
        .send()
        .await
    {
        Ok(resp) => {
            let left = header(&resp, "x-ratelimit-remaining");
            let stars = resp
                .text()
                .await
                .ok()
                .and_then(|b| crate::sources::signals::github_stars(&b).ok());
            rows.push(row(
                "attention: GitHub",
                stars.is_some(),
                format!("rust-lang/rust stars {stars:?}; GitHub calls left {left}"),
            ));
        }
        Err(e) => rows.push(row("attention: GitHub", false, e.to_string())),
    }

    // The factory's topic sources.
    let polymarket = async {
        let b = http.get("https://gamma-api.polymarket.com/events?active=true&closed=false&order=volume24hr&ascending=false&limit=20").send().await.ok()?.text().await.ok()?;
        Some(crate::factory::events::parse_polymarket(&b, now.timestamp()).len())
    }
    .await;
    rows.push(row(
        "topics: Polymarket",
        polymarket.is_some_and(|n| n > 0),
        format!("{polymarket:?} events ending within 60 days"),
    ));
    let kalshi = async {
        let t = now.timestamp();
        let b = http
            .get(format!("https://api.elections.kalshi.com/trade-api/v2/markets?status=open&limit=1000&mve_filter=exclude&min_close_ts={t}&max_close_ts={}", t + 7 * 86_400))
            .send()
            .await
            .ok()?
            .text()
            .await
            .ok()?;
        Some(crate::factory::events::parse_kalshi(&b, t).len())
    }
    .await;
    rows.push(row(
        "topics: Kalshi",
        kalshi.is_some_and(|n| n > 0),
        format!("{kalshi:?} events closing within a week"),
    ));
    rows
}

async fn economy(http: &reqwest::Client, fred_key: &str, today: NaiveDate) -> Row {
    let name = "economy: BLS and FRED";
    let bls = async {
        let body = http
            .post("https://api.bls.gov/publicAPI/v1/timeseries/data/")
            .json(&serde_json::json!({ "seriesid": ["CUUR0000SA0"], "startyear": (today.year() - 1).to_string(), "endyear": today.year().to_string() }))
            .send()
            .await
            .ok()?
            .text()
            .await
            .ok()?;
        // The newest month the series holds.
        (0..4).find_map(|back| {
            let d = today.checked_sub_months(chrono::Months::new(back))?;
            crate::sources::signals::bls_index(&body, "CUUR0000SA0", d.year(), d.month()).ok().flatten().map(|v| (d.year(), d.month(), v))
        })
    }
    .await;
    let Some((y, m, bls_value)) = bls else {
        return row(name, false, "BLS gave no CPI value");
    };
    let date = format!("{y:04}-{m:02}-01");
    let fred = async {
        let url = format!("https://api.stlouisfed.org/fred/series/observations?series_id=CPIAUCNS&api_key={fred_key}&file_type=json&observation_start={date}&observation_end={date}");
        let body = http.get(url).send().await.ok()?.text().await.ok()?;
        crate::sources::signals::fred_value(&body, &date).ok().flatten()
    }
    .await;
    match fred {
        Some(f) => row(
            name,
            (f - bls_value).abs() < 0.0015,
            format!("CPI-U {date}: BLS {bls_value}, FRED CPIAUCNS {f}"),
        ),
        None => row(
            name,
            false,
            format!("FRED gave no value for {date} (BLS {bls_value})"),
        ),
    }
}

/// NHC: the current storms answer; an active storm's category is read by the adapter.
async fn nhc(http: &reqwest::Client, registry: &FeedRegistry) -> Row {
    let body = match http
        .get("https://www.nhc.noaa.gov/CurrentStorms.json")
        .send()
        .await
    {
        Ok(r) => r.text().await.unwrap_or_default(),
        Err(e) => return row("hazards: NHC", false, e.to_string()),
    };
    let v: Value = serde_json::from_str(&body).unwrap_or(Value::Null);
    let Some(storms) = v.get("activeStorms").and_then(Value::as_array) else {
        return row("hazards: NHC", false, "no activeStorms list");
    };
    match storms.first().and_then(|s| s.get("name")?.as_str()) {
        None => row(
            "hazards: NHC",
            true,
            "no active storm right now (the list answered)",
        ),
        Some(name) => answered(
            "hazards: NHC",
            reading(
                registry,
                "hazards",
                &format!("storm:{}", name.to_lowercase()),
            )
            .await,
            &format!("{name}: category"),
        ),
    }
}

/// Print the table; the exit code is the number of FAILs.
pub fn print(rows: &[Row]) -> i32 {
    let mut fails = 0;
    for r in rows {
        let tag = match r.outcome {
            Outcome::Pass => "PASS",
            Outcome::Fail => {
                fails += 1;
                "FAIL"
            }
            Outcome::Skip => "SKIP",
        };
        println!("{tag}  {:<42} {}", r.name, r.detail);
    }
    let pass = rows.iter().filter(|r| r.outcome == Outcome::Pass).count();
    let skipped = rows.iter().filter(|r| r.outcome == Outcome::Skip).count();
    println!("\n{pass} PASS, {fails} FAIL, {skipped} SKIP");
    fails
}

trait HourOfDay {
    fn hour_of_day(&self) -> u32;
}

impl HourOfDay for chrono::DateTime<Utc> {
    fn hour_of_day(&self) -> u32 {
        chrono::Timelike::hour(self)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_flight_spread_is_at_most_a_tenth_of_the_median_or_two_aircraft() {
        assert_eq!(flights_agree(&[240, 239, 224]), (239, true)); // the live test: spread 16, allowed 24
        assert!(flights_agree(&[242, 241, 225]).1);
        assert_eq!(flights_agree(&[6, 6, 5]), (6, true)); // one plane on a quiet night
        assert!(!flights_agree(&[100, 100, 70]).1);
    }

    #[test]
    fn the_circle_follows_the_busy_hours() {
        assert_eq!(flight_circle(9).1, "51.47,-0.454,100");
        assert_eq!(flight_circle(23).1, "41.978,-87.904,100");
        assert_eq!(flight_circle(3).1, "35.55,139.78,100");
    }

    #[test]
    fn the_table_counts_the_fails() {
        let rows = vec![
            row("a", true, ""),
            row("b", false, "x"),
            skip("c", "no key"),
        ];
        assert_eq!(print(&rows), 1);
    }
}
