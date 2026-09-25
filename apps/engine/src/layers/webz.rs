//! webz.io News API Lite (spec 0016 AC-17, AC-17a): once a day the twenty most
//! unstable countries by our own index get ten English posts each (page two for
//! the top ten), about 30 requests a day, under a hard monthly cap the engine
//! enforces. The counter lives in `api_budgets`, is written in the same
//! transaction as the stored posts, and is reconciled from the API's own
//! `requestsLeft` after every call so drift cannot compound. Sentiment labels
//! from webz are the only sentiment the platform shows.
use std::sync::Arc;
use std::time::Duration;

use serde_json::Value;

use super::news::events_for;
use super::store::{self, budget_set, budget_used, upsert_news_with, NewsRow};
use super::{LayerError, LayerSpec, MapEvent};
use crate::db::Db;
use crate::geo;

pub const SPEC: LayerSpec = LayerSpec {
    job: "news_webz",
    layer: "news",
    source: "webz",
    interval_secs: 86_400,
    window_secs: 24 * 3_600,
    retention_secs: 7 * 24 * 3_600,
    replace_set: false,
};
pub const PROVIDER: &str = "webz";
/// Our hard cap: a 5 percent reserve under the 1,000 request plan (AC-17a).
pub const DEFAULT_CAP: i64 = 950;
/// The plan size the API's `requestsLeft` counts down from.
pub const PLAN_REQUESTS: i64 = 1_000;
const BASE: &str = "https://api.webz.io";
const TOP: usize = 20;
const SECOND_PAGE_TOP: usize = 10;
const RUN_HOUR_UTC: u32 = 4;

/// The counter after a call: the API's own remaining count wins when present
/// (`plan - requestsLeft`, so the counter equals the real monthly usage).
pub fn next_used(used: i64, requests_left: Option<i64>) -> i64 {
    match requests_left {
        Some(left) => (PLAN_REQUESTS - left).max(0),
        None => used + 1,
    }
}

pub fn may_request(used: i64, cap: i64) -> bool {
    used < cap
}

pub fn first_page_url(token: &str, iso: &str) -> String {
    format!("{BASE}/newsApiLite?token={token}&q=thread.country%3A{iso}%20language%3Aenglish&sort=relevancy&size=10")
}

pub struct Page {
    pub rows: Vec<NewsRow>,
    pub next: Option<String>,
    pub requests_left: Option<i64>,
}

fn label(v: Option<&Value>) -> Option<String> {
    match v.and_then(|s| s.as_str()).map(|s| s.to_ascii_lowercase()) {
        Some(s) if s == "positive" || s == "neutral" || s == "negative" => Some(s),
        _ => None,
    }
}

/// The field map of the spec: title, url, published, sentiment, thread.site, thread.country.
pub fn parse_page(body: &str, now: i64) -> Result<Page, LayerError> {
    let v: Value = serde_json::from_str(body).map_err(|e| LayerError::Parse(e.to_string()))?;
    let posts = v
        .get("posts")
        .and_then(|p| p.as_array())
        .ok_or_else(|| LayerError::Parse("no posts array".into()))?;
    let mut rows = Vec::new();
    for p in posts {
        let Some(url) = p
            .get("url")
            .and_then(|u| u.as_str())
            .filter(|u| u.starts_with("http"))
        else {
            continue;
        };
        let Some(title) = p
            .get("title")
            .and_then(|t| t.as_str())
            .map(str::trim)
            .filter(|t| !t.is_empty())
        else {
            continue;
        };
        let thread = p.get("thread").cloned().unwrap_or(Value::Null);
        let country = thread
            .get("country")
            .and_then(|c| c.as_str())
            .map(|c| c.to_uppercase())
            .filter(|c| c.len() == 2);
        let published_at = p
            .get("published")
            .and_then(|d| d.as_str())
            .and_then(|d| chrono::DateTime::parse_from_rfc3339(d).ok())
            .map(|d| d.timestamp())
            .unwrap_or(now);
        let center = country
            .as_deref()
            .and_then(|c| geo::countries().center_of(c));
        rows.push(NewsRow {
            url: url.to_string(),
            source: PROVIDER.to_string(),
            headline: title.to_string(),
            summary: p
                .get("text")
                .and_then(|t| t.as_str())
                .map(|t| t.chars().take(600).collect()),
            published_at,
            lat: center.map(|c| c.1),
            lon: center.map(|c| c.0),
            country,
            sentiment_label: label(p.get("sentiment")),
            site: thread
                .get("site")
                .and_then(|s| s.as_str())
                .map(String::from),
        });
    }
    let next = v.get("next").and_then(|n| n.as_str()).map(|n| {
        if n.starts_with("http") {
            n.to_string()
        } else {
            format!("{BASE}{n}")
        }
    });
    let requests_left = v.get("requestsLeft").and_then(|r| r.as_i64());
    Ok(Page {
        rows,
        next,
        requests_left,
    })
}

/// One request under the budget, stored with the counter in one transaction.
/// Returns the page, or None when the budget is exhausted.
async fn request_and_store(
    db: &mut Db,
    client: &reqwest::Client,
    url: &str,
    cap: i64,
    now: i64,
) -> Result<Option<Page>, LayerError> {
    // This job owns its connection, so a plain BEGIN/COMMIT is a real transaction here.
    let pg = |e: tokio_postgres::Error| LayerError::Db(e.to_string());
    let tx = db.client();
    tx.batch_execute("BEGIN").await.map_err(pg)?;
    let used = match budget_used(&*tx, PROVIDER).await {
        Ok(u) => u,
        Err(e) => {
            let _ = tx.batch_execute("ROLLBACK").await;
            return Err(e);
        }
    };
    if !may_request(used, cap) {
        let _ = tx.batch_execute("ROLLBACK").await;
        tracing::warn!(used, cap, "webz: monthly cap reached; skipping");
        return Ok(None);
    }
    let fetched: Result<Page, LayerError> = async {
        let resp = client
            .get(url)
            .send()
            .await
            .map_err(|e| LayerError::Network(e.without_url().to_string()))?;
        let status = resp.status().as_u16();
        if !(200..300).contains(&status) {
            return Err(LayerError::Http {
                status,
                url: url.split("token=").next().unwrap_or("").to_string(),
            });
        }
        let body = resp
            .text()
            .await
            .map_err(|e| LayerError::Network(e.without_url().to_string()))?;
        parse_page(&body, now)
    }
    .await;
    let page = match fetched {
        Ok(p) => p,
        Err(e) => {
            let _ = tx.batch_execute("ROLLBACK").await;
            return Err(e);
        }
    };
    if !page.rows.is_empty() {
        let mut seen = std::collections::HashSet::new();
        let rows: Vec<&NewsRow> = page
            .rows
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
        let sentiments: Vec<Option<&str>> =
            rows.iter().map(|r| r.sentiment_label.as_deref()).collect();
        let raws: Vec<Option<Value>> = rows
            .iter()
            .map(|r| r.site.as_ref().map(|s| serde_json::json!({ "site": s })))
            .collect();
        if let Err(e) = upsert_news_with(
            &*tx,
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
        .await
        {
            let _ = tx.batch_execute("ROLLBACK").await;
            return Err(e);
        }
    }
    if let Err(e) = budget_set(&*tx, PROVIDER, next_used(used, page.requests_left), cap).await {
        let _ = tx.batch_execute("ROLLBACK").await;
        return Err(e);
    }
    tx.batch_execute("COMMIT").await.map_err(pg)?;
    Ok(Some(page))
}

/// The daily pass: top twenty by score, page two for the top ten.
pub async fn run_once(
    db: &mut Db,
    shared: &Db,
    client: &reqwest::Client,
    token: &str,
    cap: i64,
) -> Result<usize, LayerError> {
    let now = chrono::Utc::now().timestamp();
    let ranked = store::ranked_countries(shared).await?;
    let top: Vec<String> = ranked
        .iter()
        .take(TOP)
        .map(|(iso, _)| iso.clone())
        .collect();
    let mut stored = 0usize;
    let mut all_rows: Vec<NewsRow> = Vec::new();
    for (i, iso) in top.iter().enumerate() {
        let mut url = Some(first_page_url(token, iso));
        let mut pages = 0usize;
        while let Some(u) = url.take() {
            match request_and_store(db, client, &u, cap, now).await {
                Ok(Some(page)) => {
                    stored += page.rows.len();
                    all_rows.extend(page.rows);
                    pages += 1;
                    if i < SECOND_PAGE_TOP && pages < 2 {
                        url = page.next;
                    }
                }
                Ok(None) => return Ok(stored),
                Err(e) => {
                    tracing::warn!(country = %iso, error = %e, "webz: request failed");
                    break;
                }
            }
            tokio::time::sleep(Duration::from_secs(2)).await;
        }
    }
    // The stored posts also mark the news layer (keyed by news_items.id).
    if !all_rows.is_empty() {
        let ids = store::upsert_news(shared, &all_rows).await?;
        let events: Vec<MapEvent> = events_for(&all_rows, &ids);
        store::write_layer(shared, SPEC.layer, &events, Some(SPEC.window_secs)).await?;
    }
    Ok(stored)
}

/// Seconds until the next 04:00 UTC.
pub fn secs_until_run(now: chrono::DateTime<chrono::Utc>) -> u64 {
    use chrono::{Duration as CDuration, Timelike};
    let today = now
        .date_naive()
        .and_hms_opt(RUN_HOUR_UTC, 0, 0)
        .unwrap()
        .and_utc();
    let next = if now.hour() < RUN_HOUR_UTC {
        today
    } else {
        today + CDuration::days(1)
    };
    (next - now).num_seconds().max(1) as u64
}

pub async fn run(shared: Arc<Db>, database_url: String) {
    let Some(token) = std::env::var("NEWS_LITE_API_KEY")
        .ok()
        .filter(|k| !k.trim().is_empty())
    else {
        tracing::warn!("NEWS_LITE_API_KEY not set; webz job disabled");
        return;
    };
    let cap = std::env::var("WEBZ_MONTHLY_CAP")
        .ok()
        .and_then(|c| c.parse().ok())
        .unwrap_or(DEFAULT_CAP);
    let client = super::http();
    let _ = shared.ensure_feed(SPEC.source).await;
    // A first pass at start when the job has not run in the last 20 hours; then daily at 04:00 UTC.
    let last_run: Option<chrono::DateTime<chrono::Utc>> = shared
        .client()
        .query(
            "SELECT last_run_at FROM feed_jobs WHERE job = $1",
            &[&SPEC.job],
        )
        .await
        .ok()
        .and_then(|r| {
            r.first()
                .and_then(|row| row.get::<_, Option<chrono::DateTime<chrono::Utc>>>(0))
        });
    let mut run_now = last_run
        .map(|t| chrono::Utc::now() - t > chrono::Duration::hours(20))
        .unwrap_or(true);
    loop {
        if !run_now {
            tokio::time::sleep(Duration::from_secs(secs_until_run(chrono::Utc::now()))).await;
        }
        run_now = false;
        match Db::connect(&database_url).await {
            Ok(mut own) => match run_once(&mut own, &shared, &client, &token, cap).await {
                Ok(n) => {
                    tracing::info!(posts = n, "webz: daily pass done");
                    let _ = store::job_result(
                        &shared,
                        &SPEC,
                        Some(n as i32),
                        super::empty_result_error(n, 0),
                    )
                    .await;
                }
                Err(e) => {
                    tracing::warn!(error = %e, "webz: pass failed");
                    let _ = store::job_result(&shared, &SPEC, None, Some(&e.to_string())).await;
                }
            },
            Err(e) => tracing::warn!(error = %e, "webz: cannot open its own connection"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = r#"{"posts":[
      {"thread":{"site":"jossica.com","country":"UA","title":"t"},"url":"https://jossica.com/germany-carsten-breuer/","published":"2026-09-20T14:02:00.000+03:00","title":"Germany's top general to lead NATO's highest military authority","text":"Some text","sentiment":"negative","language":"english"},
      {"thread":{"site":"x.com","country":"ua"},"url":"https://x.com/a","published":"2026-09-21T10:00:00.000+00:00","title":"Second","sentiment":null},
      {"thread":{},"url":"nope","title":"no url"}
    ],"totalResults":5806,"moreResultsAvailable":5796,"next":"/newsApiLite?token=T&ts=1&q=thread.country%3AUA+language%3Aenglish&sort=relevancy&order=desc&from=10","requestsLeft":940,"warnings":null}"#;

    #[test]
    fn maps_the_documented_fields_and_the_next_link() {
        let page = parse_page(SAMPLE, 5).unwrap();
        assert_eq!(page.rows.len(), 2);
        let r = &page.rows[0];
        assert_eq!(r.source, "webz");
        assert_eq!(r.country.as_deref(), Some("UA"));
        assert_eq!(r.sentiment_label.as_deref(), Some("negative"));
        assert_eq!(r.site.as_deref(), Some("jossica.com"));
        assert_eq!(r.published_at, 1_789_902_120);
        assert!(
            r.lat.is_some() && r.lon.is_some(),
            "anchored at the country"
        );
        assert_eq!(page.rows[1].sentiment_label, None);
        assert_eq!(
            page.rows[1].country.as_deref(),
            Some("UA"),
            "lowercase country is normalized"
        );
        assert_eq!(page.next.as_deref(), Some("https://api.webz.io/newsApiLite?token=T&ts=1&q=thread.country%3AUA+language%3Aenglish&sort=relevancy&order=desc&from=10"));
        assert_eq!(page.requests_left, Some(940));
        assert!(parse_page(r#"{"x":1}"#, 0).is_err());
    }

    #[test]
    fn the_budget_rule_reconciles_from_requests_left_and_stops_at_the_cap() {
        assert_eq!(next_used(10, Some(940)), 60); // plan - requestsLeft, the real usage
        assert_eq!(next_used(10, None), 11);
        assert_eq!(next_used(0, Some(1_000)), 0);
        assert_eq!(next_used(0, Some(969)), 31); // the first pass: 30 requests plus one probe
        assert!(may_request(949, 950));
        assert!(!may_request(950, 950));
        assert!(first_page_url("T", "NE")
            .contains("q=thread.country%3ANE%20language%3Aenglish&sort=relevancy&size=10"));
    }

    #[test]
    fn the_daily_run_lands_at_04_utc() {
        let t = chrono::DateTime::parse_from_rfc3339("2026-09-22T03:00:00Z")
            .unwrap()
            .with_timezone(&chrono::Utc);
        assert_eq!(secs_until_run(t), 3_600);
        let t = chrono::DateTime::parse_from_rfc3339("2026-09-22T04:00:01Z")
            .unwrap()
            .with_timezone(&chrono::Utc);
        assert_eq!(secs_until_run(t), 86_399);
    }
}
