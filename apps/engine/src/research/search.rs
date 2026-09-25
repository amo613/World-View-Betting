//! Evidence search (spec 0017 AC-12, evidence child "Search"): the self hosted SearXNG
//! (JSON, Google, Brave and Bing), at most one query every 2 seconds, each answer
//! cached for 10 minutes (Redis when configured, else in memory), `time_range=day` for
//! fresh events. The Parallel Search API supplements when `PARALLEL_API_KEY` is set
//! and SearXNG is weak (Google unresponsive, fewer than MIN_HITS results, or an
//! error): its new urls join SearXNG's, within the free 5,000 calls a month. Without
//! results anywhere the caller's run ends as `not_yet`. An engine turning
//! unresponsive (Google above all) is logged as a warning.
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::sync::Mutex as AsyncMutex;

use crate::realtime::healing::Healing;

pub const MIN_GAP: Duration = Duration::from_secs(2);
pub const CACHE_TTL: Duration = Duration::from_secs(600);
/// Fewer SearXNG results than this and Parallel supplements.
pub const MIN_HITS: usize = 3;
/// Parallel calls per calendar month (UTC): its free tier.
pub const PARALLEL_MONTHLY_MAX: i64 = 5_000;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Hit {
    pub url: String,
    pub title: String,
    pub snippet: String,
    /// "google", "brave", "bing" or "parallel".
    pub engine: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Freshness {
    Any,
    /// `time_range=day`: Google honors it (Bing returned nothing, Brave ignored it).
    Day,
}

#[derive(Debug, thiserror::Error)]
pub enum SearchError {
    #[error("search failed: {0}")]
    Http(String),
}

/// SearXNG's JSON answer: results plus the engines that did not answer.
pub fn parse_searxng(body: &str) -> Result<(Vec<Hit>, Vec<String>), SearchError> {
    #[derive(Deserialize)]
    struct R {
        url: String,
        #[serde(default)]
        title: String,
        #[serde(default)]
        content: String,
        #[serde(default)]
        engine: String,
    }
    #[derive(Deserialize)]
    struct A {
        #[serde(default)]
        results: Vec<R>,
        #[serde(default)]
        unresponsive_engines: Vec<Vec<String>>,
    }
    let a: A = serde_json::from_str(body)
        .map_err(|e| SearchError::Http(format!("searxng answer: {e}")))?;
    let hits = a
        .results
        .into_iter()
        .map(|r| Hit {
            url: r.url,
            title: r.title,
            snippet: r.content,
            engine: r.engine,
        })
        .collect();
    let down = a
        .unresponsive_engines
        .into_iter()
        .filter_map(|e| e.into_iter().next())
        .collect();
    Ok((hits, down))
}

/// The Parallel Search API answer (`POST /v1beta/search`).
pub fn parse_parallel(body: &str) -> Result<Vec<Hit>, SearchError> {
    #[derive(Deserialize)]
    struct R {
        url: String,
        #[serde(default)]
        title: Option<String>,
        #[serde(default)]
        excerpts: Vec<String>,
    }
    #[derive(Deserialize)]
    struct A {
        #[serde(default)]
        results: Vec<R>,
    }
    let a: A = serde_json::from_str(body)
        .map_err(|e| SearchError::Http(format!("parallel answer: {e}")))?;
    Ok(a.results
        .into_iter()
        .map(|r| Hit {
            url: r.url,
            title: r.title.unwrap_or_default(),
            snippet: r.excerpts.join(" "),
            engine: "parallel".into(),
        })
        .collect())
}

/// Whether SearXNG's answer needs the Parallel supplement.
pub fn weak(hits: usize, down: &[String]) -> bool {
    hits < MIN_HITS || down.iter().any(|e| e == "google")
}

/// SearXNG's hits first, then the supplement's urls it did not have.
pub fn merge(mut primary: Vec<Hit>, extra: Vec<Hit>) -> Vec<Hit> {
    for h in extra {
        if !primary.iter().any(|p| p.url == h.url) {
            primary.push(h);
        }
    }
    primary
}

/// The same query in other case or spacing shares one cache entry.
fn cache_key(q: &str, f: Freshness) -> String {
    let q = q
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase();
    let h = Sha256::digest(format!("{q}|{f:?}").as_bytes());
    format!("gev:search:{}", crate::indexer::store::hex(&h[..16]))
}

pub struct Search {
    http: reqwest::Client,
    searxng_url: String,
    parallel_key: Option<String>,
    redis: Option<Healing>,
    memory: Mutex<HashMap<String, (Instant, Vec<Hit>)>>,
    last: AsyncMutex<Option<Instant>>,
    /// Parallel calls this month without Redis: (month, count).
    parallel_used: Mutex<(String, i64)>,
}

impl Search {
    pub async fn new(
        searxng_url: &str,
        parallel_key: Option<String>,
        redis_url: Option<&str>,
    ) -> Self {
        let redis = match redis_url {
            Some(u) => match redis::Client::open(u) {
                Ok(c) => Healing::connect(c).await.ok(),
                Err(_) => None,
            },
            None => None,
        };
        Self {
            http: reqwest::Client::builder()
                .timeout(Duration::from_secs(20))
                .build()
                .expect("reqwest client"),
            searxng_url: searxng_url.trim_end_matches('/').to_string(),
            parallel_key,
            redis,
            memory: Mutex::new(HashMap::new()),
            last: AsyncMutex::new(None),
            parallel_used: Mutex::new((String::new(), 0)),
        }
    }

    /// Count one Parallel call against the month; false once the free tier is used.
    async fn parallel_allowed(&self) -> bool {
        let month = chrono::Utc::now().format("%Y-%m").to_string();
        if let Some(mut r) = self.redis.as_ref().map(Healing::conn) {
            let key = format!("gev:parallel:{month}");
            let used: Result<i64, _> = redis::AsyncCommands::incr(&mut r, &key, 1).await;
            let _: Result<(), _> = redis::AsyncCommands::expire(&mut r, &key, 40 * 86_400).await;
            return used.map(|n| n <= PARALLEL_MONTHLY_MAX).unwrap_or(false);
        }
        let Ok(mut m) = self.parallel_used.lock() else {
            return false;
        };
        if m.0 != month {
            *m = (month, 0);
        }
        m.1 += 1;
        m.1 <= PARALLEL_MONTHLY_MAX
    }

    async fn cached(&self, key: &str) -> Option<Vec<Hit>> {
        if let Some(mut r) = self.redis.as_ref().map(Healing::conn) {
            let v: Option<String> = redis::AsyncCommands::get(&mut r, key).await.ok().flatten();
            return v.and_then(|s| serde_json::from_str(&s).ok());
        }
        let m = self.memory.lock().ok()?;
        m.get(key)
            .filter(|(at, _)| at.elapsed() < CACHE_TTL)
            .map(|(_, h)| h.clone())
    }

    async fn store(&self, key: &str, hits: &[Hit]) {
        if let Some(mut r) = self.redis.as_ref().map(Healing::conn) {
            let body = serde_json::to_string(hits).unwrap_or_default();
            let _: Result<(), _> =
                redis::AsyncCommands::set_ex(&mut r, key, body, CACHE_TTL.as_secs()).await;
            return;
        }
        if let Ok(mut m) = self.memory.lock() {
            m.retain(|_, (at, _)| at.elapsed() < CACHE_TTL);
            m.insert(key.to_string(), (Instant::now(), hits.to_vec()));
        }
    }

    /// One SearXNG query, at most one every 2 seconds across the engine.
    async fn searxng(&self, q: &str, f: Freshness) -> Result<(Vec<Hit>, Vec<String>), SearchError> {
        let (hits, down) = self.searxng_raw(q, f).await?;
        if down.iter().any(|e| e == "google") {
            tracing::warn!(?down, "searxng: google is unresponsive");
        } else if !down.is_empty() {
            tracing::info!(?down, "searxng: unresponsive engines");
        }
        Ok((hits, down))
    }

    /// The hits and the engines that did not answer (the probe checks Google).
    pub async fn searxng_raw(
        &self,
        q: &str,
        f: Freshness,
    ) -> Result<(Vec<Hit>, Vec<String>), SearchError> {
        {
            let mut last = self.last.lock().await;
            if let Some(at) = *last {
                let wait = MIN_GAP.saturating_sub(at.elapsed());
                if !wait.is_zero() {
                    tokio::time::sleep(wait).await;
                }
            }
            *last = Some(Instant::now());
        }
        let mut req = self
            .http
            .get(format!("{}/search", self.searxng_url))
            .query(&[("q", q), ("format", "json"), ("language", "en")]);
        if f == Freshness::Day {
            req = req.query(&[("time_range", "day")]);
        }
        let body = req
            .send()
            .await
            .map_err(|e| SearchError::Http(e.without_url().to_string()))?
            .text()
            .await
            .map_err(|e| SearchError::Http(e.to_string()))?;
        parse_searxng(&body)
    }

    pub async fn parallel(&self, key: &str, q: &str) -> Result<Vec<Hit>, SearchError> {
        let body = self
            .http
            .post("https://api.parallel.ai/v1beta/search")
            .header("x-api-key", key)
            .header("parallel-beta", "search-extract-2025-10-10")
            .json(&serde_json::json!({ "objective": q, "search_queries": [q], "max_results": 10 }))
            .send()
            .await
            .map_err(|e| SearchError::Http(e.without_url().to_string()))?
            .text()
            .await
            .map_err(|e| SearchError::Http(e.to_string()))?;
        parse_parallel(&body)
    }

    /// Search: the cache, then SearXNG, supplemented by Parallel when SearXNG is weak
    /// and the key and the month's free calls allow. Empty means nothing found anywhere.
    pub async fn search(&self, q: &str, f: Freshness) -> Result<Vec<Hit>, SearchError> {
        let key = cache_key(q, f);
        if let Some(hit) = self.cached(&key).await {
            return Ok(hit);
        }
        let primary = self.searxng(q, f).await;
        let needs_more = match &primary {
            Ok((h, down)) => weak(h.len(), down),
            Err(_) => true,
        };
        let extra = match &self.parallel_key {
            Some(k) if needs_more && self.parallel_allowed().await => {
                Some(self.parallel(k, q).await)
            }
            _ => None,
        };
        let hits = match (primary, extra) {
            (Ok((h, _)), Some(Ok(p))) => merge(h, p),
            (Ok((h, _)), Some(Err(e))) => {
                tracing::info!(error = %e, "search: the Parallel supplement failed");
                h
            }
            (Ok((h, _)), None) => h,
            (Err(_), Some(Ok(p))) => p,
            (Err(e), _) => return Err(e),
        };
        tracing::info!(hits = hits.len(), supplemented = needs_more, "search");
        self.store(&key, &hits).await;
        Ok(hits)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_searxng_results_and_the_unresponsive_engines() {
        let body = r#"{"query":"x","results":[{"url":"https://rollcall.com/factbase/trump/transcript/a/","title":"T","content":"c","engine":"google"}],
                       "unresponsive_engines":[["bing","Suspended: HTTP connection error"],["wikidata","timeout"]]}"#;
        let (hits, down) = parse_searxng(body).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(
            (hits[0].engine.as_str(), hits[0].url.as_str()),
            (
                "google",
                "https://rollcall.com/factbase/trump/transcript/a/"
            )
        );
        assert_eq!(down, vec!["bing".to_string(), "wikidata".to_string()]);
        assert!(parse_searxng("<html>").is_err());
    }

    #[test]
    fn reads_the_parallel_answer_into_hits() {
        let body = r#"{"search_id":"s","results":[{"url":"https://singjupost.com/t/","title":"Transcript","publish_date":null,"excerpts":["a","b"]}],"usage":[]}"#;
        let hits = parse_parallel(body).unwrap();
        assert_eq!(
            hits,
            vec![Hit {
                url: "https://singjupost.com/t/".into(),
                title: "Transcript".into(),
                snippet: "a b".into(),
                engine: "parallel".into()
            }]
        );
    }

    fn hit(url: &str, engine: &str) -> Hit {
        Hit {
            url: url.into(),
            title: String::new(),
            snippet: String::new(),
            engine: engine.into(),
        }
    }

    #[test]
    fn parallel_supplements_few_results_or_a_missing_google() {
        assert!(weak(2, &[]));
        assert!(weak(8, &["google".to_string()]));
        assert!(!weak(3, &["bing".to_string()]));
    }

    #[test]
    fn the_supplement_adds_only_new_urls_after_searxng() {
        let merged = merge(
            vec![hit("https://a/", "google"), hit("https://b/", "brave")],
            vec![hit("https://b/", "parallel"), hit("https://c/", "parallel")],
        );
        let urls: Vec<(&str, &str)> = merged
            .iter()
            .map(|h| (h.url.as_str(), h.engine.as_str()))
            .collect();
        assert_eq!(
            urls,
            vec![
                ("https://a/", "google"),
                ("https://b/", "brave"),
                ("https://c/", "parallel")
            ]
        );
    }

    #[test]
    fn the_same_query_in_other_case_or_spacing_shares_the_cache() {
        assert_eq!(
            cache_key("Trump  Truth Social posts ", Freshness::Any),
            cache_key("trump truth social posts", Freshness::Any)
        );
    }

    #[tokio::test]
    async fn without_redis_the_month_counts_parallel_calls_up_to_the_free_tier() {
        let s = Search::new("http://127.0.0.1:9", Some("k".into()), None).await;
        assert!(s.parallel_allowed().await);
        if let Ok(mut m) = s.parallel_used.lock() {
            m.1 = PARALLEL_MONTHLY_MAX;
        }
        assert!(!s.parallel_allowed().await);
    }

    #[test]
    fn cache_keys_separate_the_freshness() {
        assert_ne!(
            cache_key("q", Freshness::Any),
            cache_key("q", Freshness::Day)
        );
        assert_eq!(
            cache_key("q", Freshness::Day),
            cache_key("q", Freshness::Day)
        );
    }

    #[tokio::test]
    async fn queries_are_spaced_two_seconds_apart() {
        // A closed port answers at once with an error, so only the spacing takes time.
        let s = Search::new("http://127.0.0.1:9", None, None).await;
        let t = Instant::now();
        let _ = s.searxng("a", Freshness::Any).await;
        let _ = s.searxng("b", Freshness::Any).await;
        assert!(t.elapsed() >= MIN_GAP);
    }
}
