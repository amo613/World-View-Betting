//! The resolution readout (spec 0019 AC-9): before a trade, which source and value
//! decide a market and where that value stands now; after resolution, the deciding
//! value and time. The live value comes from one reading through the same adapter
//! the keeper resolves with, so the readout never shows a number the market would
//! not use. Answers are cached 60 s per market. The source table, the scaling and
//! the rule shape are pure and tested.
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use shared::resolution::Comparator;
use shared::validation::WinCondition;

use super::{Binding, Rule};
use crate::db::Db;
use crate::feeds::FeedRegistry;

/// How long a readout is served from the cache.
pub const TTL: Duration = Duration::from_secs(60);
/// A live reading that takes longer is left out; the readout still answers.
const LIVE_TIMEOUT: Duration = Duration::from_secs(12);

/// What a reader needs to know about a source: its name, a page to check it, the
/// unit and fixed point divisor of its values, and what backs it up.
#[derive(Debug, Clone, PartialEq)]
pub struct SourceInfo {
    pub name: &'static str,
    pub url: &'static str,
    pub unit: &'static str,
    pub divisor: f64,
    pub fallback: Option<&'static str>,
}

const fn info(
    name: &'static str,
    url: &'static str,
    unit: &'static str,
    divisor: f64,
    fallback: Option<&'static str>,
) -> SourceInfo {
    SourceInfo {
        name,
        url,
        unit,
        divisor,
        fallback,
    }
}

/// The readable description of a feed source (the adapters' value contracts).
pub fn source_info(source: &str, query: &str) -> SourceInfo {
    match source {
        "quotes" => info(
            "Price quotes",
            "https://finance.yahoo.com",
            "$",
            1e6,
            Some("Two of Yahoo Finance, Google Finance, Finnhub, CoinGecko and Binance must agree"),
        ),
        "coingecko" => info("CoinGecko", "https://www.coingecko.com", "$", 1e6, None),
        "binance" => info("Binance", "https://www.binance.com", "$", 1e6, None),
        "dia" => info("DIA", "https://www.diadata.org", "$", 1e6, None),
        "usgs" => info(
            "USGS earthquakes",
            "https://earthquake.usgs.gov/earthquakes/map/",
            "quakes",
            1.0,
            None,
        ),
        "firms" => info(
            "NASA FIRMS fire detections",
            "https://firms.modaps.eosdis.nasa.gov/map/",
            "detections",
            1.0,
            None,
        ),
        "adsb" => info(
            "Aircraft in the air",
            "https://globe.adsb.lol",
            "aircraft",
            1.0,
            Some("The median of adsb.lol, adsb.fi and OpenSky"),
        ),
        "open_meteo" => info("Open-Meteo", "https://open-meteo.com", "°C", 100.0, None),
        "gdelt" => info(
            "GDELT",
            "https://www.gdeltproject.org",
            "articles",
            1.0,
            None,
        ),
        "celestrak" => info(
            "CelesTrak",
            "https://celestrak.org",
            "satellites",
            1.0,
            None,
        ),
        "entsoe" => info(
            "ENTSO-E day ahead price",
            "https://transparency.entsoe.eu",
            "EUR/MWh",
            1e6,
            None,
        ),
        "eia" => info("US EIA", "https://www.eia.gov", "", 1e6, None),
        "fred" => info("FRED", "https://fred.stlouisfed.org", "", 1e6, None),
        "bls" => info(
            "BLS consumer prices",
            "https://www.bls.gov/cpi/",
            "%",
            10.0,
            Some("FRED with the release day as its real time window"),
        ),
        "dawum" => info("DAWUM polls", "https://dawum.de", "%", 10.0, None),
        "sports" => info(
            "Official results",
            "https://www.espn.com",
            "goals",
            1.0,
            Some("OpenLigaDB, ESPN, MLB, NHL and jolpica by league"),
        ),
        "hazards" if query.starts_with("kp:") => info(
            "NOAA SWPC planetary Kp",
            "https://www.swpc.noaa.gov/products/planetary-k-index",
            "Kp",
            100.0,
            None,
        ),
        "hazards" => info(
            "NOAA NHC current storms",
            "https://www.nhc.noaa.gov",
            "category",
            1.0,
            None,
        ),
        "attention" => info(
            "Wikimedia, GitHub and YouTube counts",
            "https://pageviews.wmcloud.org",
            "",
            1.0,
            None,
        ),
        "truthsocial_mirror" => info(
            "Truth Social posts",
            "https://www.trumpstruth.org",
            "posts",
            1.0,
            None,
        ),
        "executive_orders" => info(
            "White House presidential actions",
            "https://www.federalregister.gov/presidential-documents/executive-orders",
            "orders",
            1.0,
            Some("The Federal Register confirms"),
        ),
        "congress_gov" => info("Congress.gov", "https://www.congress.gov", "", 1.0, None),
        "abgeordnetenwatch" => info(
            "Bundestag votes (abgeordnetenwatch)",
            "https://www.abgeordnetenwatch.de",
            "",
            1.0,
            None,
        ),
        "energy_price" => info(
            "Energy-Charts day ahead prices",
            "https://www.energy-charts.info/charts/price_spot_market/chart.htm",
            "quarter hours",
            1.0,
            Some("Bundesnetzagentur and SMARD publish the same auction result"),
        ),
        "launch" => info(
            "Launch Library 2",
            "https://thespacedevs.com/llapi",
            "",
            1.0,
            Some("The provider's own launch announcement"),
        ),
        "outbreak" => info(
            "WHO Disease Outbreak News",
            "https://www.who.int/emergencies/disease-outbreak-news",
            "reports",
            1.0,
            None,
        ),
        "sanctions" if query.starts_with("un:") => info(
            "UN Security Council consolidated list",
            "https://main.un.org/securitycouncil/en/content/un-sc-consolidated-list",
            "entries",
            1.0,
            None,
        ),
        "sanctions" => info(
            "OFAC Recent Actions",
            "https://ofac.treasury.gov/recent-actions",
            "announcements",
            1.0,
            Some("The Federal Register publishes the same designations"),
        ),
        "ground_stop" => info(
            "FAA NAS status (polled every 5 minutes)",
            "https://nasstatus.faa.gov",
            "hours",
            1.0,
            None,
        ),
        "weather" => info(
            "Open-Meteo, MET Norway and NWS",
            "https://open-meteo.com",
            "°C",
            100.0,
            Some("The median of the sources that answer; at least two must"),
        ),
        "conflict_days" => info(
            "GDELT and UCDP conflict days",
            "https://ucdp.uu.se",
            "days",
            1.0,
            Some("Both must agree within the tolerance, else the admin decides"),
        ),
        "gps_jam" => info(
            "ADS-B position accuracy (our adsb.lol readings)",
            "https://gpsjam.org",
            "%",
            100.0,
            None,
        ),
        "searxng" => info(
            "Web evidence",
            "",
            "",
            1.0,
            Some("An AI judge reads the evidence; a dispute goes to the admin"),
        ),
        _ => info("", "", "", 1.0, None),
    }
}

fn comparator(c: Comparator) -> &'static str {
    match c {
        Comparator::Ge => ">=",
        Comparator::Gt => ">",
        Comparator::Le => "<=",
        Comparator::Lt => "<",
    }
}

/// The rule in the source's unit: a line with its comparator, or the buckets.
pub fn rule_json(rule: &Rule, divisor: f64) -> Value {
    let s = |v: i64| v as f64 / divisor;
    match rule {
        Rule::Threshold {
            comparator: c,
            threshold,
        } => json!({ "kind": "threshold", "comparator": comparator(*c), "line": s(*threshold) }),
        Rule::Buckets(list) => json!({
            "kind": "buckets",
            "buckets": list.iter().map(|b| match b {
                WinCondition::Range { lo, hi } => json!({ "lo": lo.map(s), "hi": hi.map(s) }),
                _ => Value::Null,
            }).collect::<Vec<_>>(),
        }),
    }
}

/// One market's stored facts the readout reads.
#[derive(Debug, Clone, Default)]
pub struct MarketFacts {
    pub mode: String,
    pub status: String,
    pub kind: Option<String>,
    pub resolve_at: Option<i64>,
    pub feed_source: Option<String>,
    pub metric: Option<String>,
    pub params: Option<Value>,
    pub edge_cases: Option<Value>,
    pub resolved_value: Option<f64>,
    pub resolved_at: Option<i64>,
    pub winning_outcome: Option<i16>,
    pub void_reason: Option<String>,
    pub question: String,
    /// The Polymarket or Kalshi seed the factory drafted it from (AC-13).
    pub seed: Option<(String, String, Option<String>)>,
}

/// A live reading: the value (raw fixed point) and when the source observed it.
pub type Live = Result<(i64, i64), String>;

/// Build the readout from the stored facts, the binding and an optional live
/// reading. Pure.
pub fn build(
    market_id: &str,
    f: &MarketFacts,
    binding: Option<&Binding>,
    live: Option<Live>,
    external: Option<Value>,
    grace_secs: i64,
    now: i64,
) -> Value {
    let source = f.feed_source.clone().unwrap_or_default();
    let params = f.params.clone().unwrap_or(Value::Null);
    let query = binding
        .map(|b| b.query.clone())
        .or_else(|| {
            params
                .get("query")
                .and_then(Value::as_str)
                .map(str::to_string)
        })
        .or_else(|| f.metric.clone())
        .unwrap_or_default();
    let si = source_info(&source, &query);
    let rule = match binding {
        Some(b) => rule_json(&b.rule, si.divisor),
        // Free form rules have no line: the agent judges the evidence.
        None => json!({
            "kind": "judgment",
            "hints": params.get("hints").cloned().unwrap_or(Value::Null),
            "window_start": params.get("window_start").cloned().unwrap_or(Value::Null),
            "window_end": params.get("window_end").cloned().unwrap_or(Value::Null),
        }),
    };
    let (live, live_error) = match live {
        Some(Ok((v, at))) => (
            json!({
                "value": v as f64 / si.divisor,
                "observed_at": at,
                "outcome": binding.and_then(|b| b.outcome_for(v)),
            }),
            Value::Null,
        ),
        Some(Err(e)) => (Value::Null, json!(e)),
        None => (Value::Null, Value::Null),
    };
    let resolved = match (f.winning_outcome, f.resolved_at) {
        (Some(o), Some(at)) => json!({
            // The attested value is stored raw, in the source's fixed point.
            "value": f.resolved_value.map(|v| v / si.divisor),
            "at": at,
            "outcome": o,
        }),
        _ => Value::Null,
    };
    json!({
        "market": market_id,
        "mode": f.mode,
        "status": f.status,
        "kind": f.kind,
        "source": {
            "id": source,
            "name": if si.name.is_empty() { Value::Null } else { json!(si.name) },
            "url": if si.url.is_empty() { Value::Null } else { json!(si.url) },
            "fallback": si.fallback,
        },
        "metric": f.metric,
        "query": query,
        "unit": si.unit,
        "rule": rule,
        "tolerance": binding.map(|b| b.tolerance as f64 / si.divisor),
        "live": live,
        "live_error": live_error,
        "resolve_at": f.resolve_at,
        "grace_secs": grace_secs,
        "revision": f.edge_cases.as_ref().and_then(|e| e.pointer("/revision/note")).cloned(),
        "resolved": resolved,
        "void_reason": f.void_reason,
        // An outside reference only (AC-13): never an input to the resolution.
        "external": external,
        "checked_at": now,
    })
}

/// The readout service: the market store, the adapters and the 60 s cache.
#[derive(Clone)]
pub struct Readouts {
    pub db: Arc<Db>,
    pub registry: Arc<FeedRegistry>,
    pub grace_secs: i64,
    http: reqwest::Client,
    cache: Arc<Mutex<HashMap<String, (Instant, Value)>>>,
}

impl Readouts {
    pub fn new(db: Arc<Db>, registry: Arc<FeedRegistry>, grace_secs: i64) -> Self {
        Readouts {
            db,
            registry,
            grace_secs,
            http: crate::layers::http(),
            cache: Arc::default(),
        }
    }

    /// The readout of a chain market id; None when no such market exists.
    pub async fn get(&self, market_id: &str) -> Result<Option<Value>, String> {
        if let Some((at, v)) = self
            .cache
            .lock()
            .ok()
            .and_then(|c| c.get(market_id).cloned())
        {
            if at.elapsed() < TTL {
                return Ok(Some(v));
            }
        }
        let Some(f) = self.facts(market_id).await? else {
            return Ok(None);
        };
        let binding = crate::db::build_binding(
            market_id,
            f.feed_source.clone(),
            f.metric.clone(),
            f.params.clone(),
        )
        .ok();
        let settled = matches!(f.status.as_str(), "resolved" | "voided");
        let live = match (&binding, settled) {
            (Some(b), false) => match self.registry.get(&b.source_id) {
                Some(adapter) => Some(
                    match tokio::time::timeout(LIVE_TIMEOUT, adapter.fetch(&b.query)).await {
                        Ok(Ok(r)) => Ok((r.value, r.observed_at)),
                        Ok(Err(e)) => Err(e.to_string()),
                        Err(_) => Err("the source did not answer in time".into()),
                    },
                ),
                None => None,
            },
            _ => None,
        };
        let external = match (&f.seed, settled) {
            (Some((source, reference, url)), false) => {
                crate::factory::external::fetch(
                    &self.http,
                    source,
                    reference,
                    url.as_deref(),
                    &f.question,
                )
                .await
            }
            _ => None,
        };
        let v = build(
            market_id,
            &f,
            binding.as_ref(),
            live,
            external,
            self.grace_secs,
            chrono::Utc::now().timestamp(),
        );
        if let Ok(mut c) = self.cache.lock() {
            c.retain(|_, (at, _)| at.elapsed() < TTL);
            c.insert(market_id.to_string(), (Instant::now(), v.clone()));
        }
        Ok(Some(v))
    }

    async fn facts(&self, market_id: &str) -> Result<Option<MarketFacts>, String> {
        let row = self
            .db
            .client()
            .query_opt(
                "SELECT m.resolution_mode::text, m.status::text, m.kind::text, \
                        extract(epoch from m.resolve_at)::bigint, ob.feed_source, ob.metric, ob.params, \
                        m.edge_cases, r.observed_value::float8, extract(epoch from r.resolved_at)::bigint, \
                        r.winning_outcome_index, r.void_reason::text, m.question, \
                        s.source::text, s.external_ref, s.url \
                 FROM markets m \
                 LEFT JOIN oracle_bindings ob ON ob.market_id = m.id \
                 LEFT JOIN resolutions r ON r.market_id = m.id \
                 LEFT JOIN topic_seeds s ON s.source IN ('polymarket', 'kalshi') \
                      AND s.draft_id = (m.market_id - 4503599627370496)::bigint \
                 WHERE m.market_id = $1::text::numeric",
                &[&market_id],
            )
            .await
            .map_err(|e| e.to_string())?;
        Ok(row.map(|r| MarketFacts {
            mode: r.get(0),
            status: r.get(1),
            kind: r.get(2),
            resolve_at: r.get(3),
            feed_source: r.get(4),
            metric: r.get(5),
            params: r.get(6),
            edge_cases: r.get(7),
            resolved_value: r.get(8),
            resolved_at: r.get(9),
            winning_outcome: r.get(10),
            void_reason: r.get(11),
            question: r.get(12),
            seed: match (
                r.get::<_, Option<String>>(13),
                r.get::<_, Option<String>>(14),
            ) {
                (Some(source), Some(reference)) => Some((source, reference, r.get(15))),
                _ => None,
            },
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn price_facts() -> MarketFacts {
        MarketFacts {
            mode: "direct".into(),
            status: "open".into(),
            kind: Some("price".into()),
            resolve_at: Some(1_790_500_000),
            feed_source: Some("quotes".into()),
            metric: Some("price".into()),
            params: Some(
                json!({ "query": "ethereum", "threshold": 2_710_000_000i64, "tolerance": 13_550_000, "comparator": "gt" }),
            ),
            edge_cases: Some(
                json!({ "revision": { "action": "not_applicable", "note": "The value read at resolution decides." } }),
            ),
            ..Default::default()
        }
    }

    fn binding(f: &MarketFacts) -> Binding {
        crate::db::build_binding(
            "1",
            f.feed_source.clone(),
            f.metric.clone(),
            f.params.clone(),
        )
        .unwrap()
    }

    #[test]
    fn a_price_market_shows_the_line_and_the_live_value_in_dollars() {
        let f = price_facts();
        let b = binding(&f);
        let v = build(
            "7",
            &f,
            Some(&b),
            Some(Ok((2_650_120_000, 1_790_400_000))),
            None,
            86_400,
            5,
        );
        assert_eq!(v["source"]["name"], "Price quotes");
        assert!(v["source"]["fallback"]
            .as_str()
            .unwrap()
            .contains("must agree"));
        assert_eq!(v["query"], "ethereum");
        assert_eq!(v["unit"], "$");
        assert_eq!(
            v["rule"],
            json!({ "kind": "threshold", "comparator": ">", "line": 2710.0 })
        );
        assert_eq!(v["tolerance"], 13.55);
        assert_eq!(v["live"]["value"], 2650.12);
        // 2650.12 is not above 2710: it would resolve No (outcome 1) now.
        assert_eq!(v["live"]["outcome"], 1);
        assert_eq!(v["revision"], "The value read at resolution decides.");
        assert_eq!(v["resolved"], Value::Null);
    }

    #[test]
    fn buckets_and_a_failed_reading_are_shown_as_such() {
        let f = MarketFacts {
            mode: "optimistic".into(),
            status: "open".into(),
            feed_source: Some("sports".into()),
            metric: Some("score_difference".into()),
            params: Some(
                json!({ "query": "nhl:1:2026-09-26", "buckets": [{ "hi": 0 }, { "lo": 0 }] }),
            ),
            ..Default::default()
        };
        let b = binding(&f);
        let v = build(
            "8",
            &f,
            Some(&b),
            Some(Err("no data returned".into())),
            None,
            0,
            5,
        );
        assert_eq!(
            v["rule"],
            json!({ "kind": "buckets", "buckets": [{ "lo": null, "hi": 0.0 }, { "lo": 0.0, "hi": null }] })
        );
        assert_eq!(v["live"], Value::Null);
        assert_eq!(v["live_error"], "no data returned");
    }

    #[test]
    fn a_free_form_market_is_judged_from_evidence_and_a_resolved_one_shows_its_value() {
        let f = MarketFacts {
            mode: "optimistic".into(),
            status: "resolved".into(),
            feed_source: Some("searxng".into()),
            metric: Some("free_form".into()),
            params: Some(
                json!({ "query": "Pope visit Italy", "hints": ["vatican.va"], "window_end": 9 }),
            ),
            resolved_value: Some(1.0),
            resolved_at: Some(100),
            winning_outcome: Some(0),
            ..Default::default()
        };
        assert!(crate::db::build_binding(
            "1",
            f.feed_source.clone(),
            f.metric.clone(),
            f.params.clone()
        )
        .is_err());
        let v = build(
            "9",
            &f,
            None,
            None,
            Some(json!({ "venue": "Polymarket" })),
            0,
            5,
        );
        assert_eq!(v["external"]["venue"], "Polymarket");
        assert_eq!(v["rule"]["kind"], "judgment");
        assert_eq!(v["rule"]["hints"], json!(["vatican.va"]));
        assert_eq!(v["query"], "Pope visit Italy");
        assert_eq!(
            v["resolved"],
            json!({ "value": 1.0, "at": 100, "outcome": 0 })
        );
    }

    #[test]
    fn scales_follow_the_adapter_contracts() {
        assert_eq!(source_info("open_meteo", "").divisor, 100.0);
        assert_eq!(source_info("hazards", "kp:1..2").unit, "Kp");
        assert_eq!(source_info("hazards", "storm:Polo").unit, "category");
        assert_eq!(source_info("dawum", "").divisor, 10.0);
        assert_eq!(source_info("nope", "").name, "");
    }
}
