//! Outside odds (spec 0019 AC-13): a market the factory drafted from a Polymarket
//! or Kalshi seed shows that venue's current Yes price, labelled as an outside
//! reference and never used to resolve. The seed names the venue's event; the
//! venue market shown is the open one whose question shares the most words with
//! ours (then the busiest). Parsers are pure and tested.
use std::time::Duration;

use serde_json::{json, Value};

use super::events::{similarity, words};

const POLYMARKET: &str = "https://gamma-api.polymarket.com/events/";
const KALSHI: &str = "https://api.elections.kalshi.com/trade-api/v2/events/";

/// One venue market as a reference: its question, the Yes chance and the 24 hour volume.
#[derive(Debug, Clone, PartialEq)]
pub struct Quote {
    pub question: String,
    pub yes_bps: u32,
    pub volume_24h: f64,
}

fn num(v: Option<&Value>) -> Option<f64> {
    v.and_then(|v| v.as_f64().or_else(|| v.as_str()?.parse().ok()))
}

fn bps(p: f64) -> Option<u32> {
    (0.0..=1.0)
        .contains(&p)
        .then(|| (p * 10_000.0).round() as u32)
}

/// How many words a venue question must share with ours (Jaccard) to stand as a
/// reference; an event with a single market needs less. Below it nothing is shown,
/// so a different question is never passed off as ours.
const MIN_MATCH: f64 = 0.3;
const MIN_MATCH_SINGLE: f64 = 0.15;

/// The best matching candidate for our question: most shared words, then volume.
fn best(ours: &str, candidates: Vec<Quote>) -> Option<Quote> {
    let mine = words(ours);
    let floor = if candidates.len() == 1 {
        MIN_MATCH_SINGLE
    } else {
        MIN_MATCH
    };
    candidates
        .into_iter()
        .map(|q| (similarity(&mine, &words(&q.question)), q))
        .filter(|(s, _)| *s >= floor)
        .max_by(|(sa, a), (sb, b)| sa.total_cmp(sb).then(a.volume_24h.total_cmp(&b.volume_24h)))
        .map(|(_, q)| q)
}

/// A Polymarket event (Gamma `/events/{id}`): its open markets, Yes = the first
/// outcome price.
pub fn polymarket(body: &str, ours: &str) -> Option<Quote> {
    let v: Value = serde_json::from_str(body).ok()?;
    let list = v.get("markets")?.as_array()?;
    let candidates = list
        .iter()
        .filter(|m| m.get("closed").and_then(Value::as_bool) != Some(true))
        .filter_map(|m| {
            let prices: Vec<String> =
                serde_json::from_str(m.get("outcomePrices")?.as_str()?).ok()?;
            Some(Quote {
                question: m.get("question")?.as_str()?.to_string(),
                yes_bps: bps(prices.first()?.parse().ok()?)?,
                volume_24h: num(m.get("volume24hr")).unwrap_or(0.0),
            })
        })
        .collect();
    best(ours, candidates)
}

/// A Kalshi event (`/events/{ticker}?with_nested_markets=true`): its active
/// markets, Yes = the mid of bid and ask when both stand, else the last price.
pub fn kalshi(body: &str, ours: &str) -> Option<Quote> {
    let v: Value = serde_json::from_str(body).ok()?;
    let list = v
        .pointer("/event/markets")
        .or_else(|| v.get("markets"))?
        .as_array()?;
    let candidates = list
        .iter()
        .filter(|m| {
            matches!(
                m.get("status").and_then(Value::as_str),
                Some("active" | "open")
            )
        })
        .filter_map(|m| {
            let bid = num(m.get("yes_bid_dollars")).unwrap_or(0.0);
            let ask = num(m.get("yes_ask_dollars")).unwrap_or(0.0);
            let p = if bid > 0.0 && ask > 0.0 && ask < 1.0 {
                (bid + ask) / 2.0
            } else {
                num(m.get("last_price_dollars"))?
            };
            let title = m.get("title")?.as_str()?;
            let sub = m.get("yes_sub_title").and_then(Value::as_str).unwrap_or("");
            Some(Quote {
                question: if sub.is_empty() || title.contains(sub) {
                    title.to_string()
                } else {
                    format!("{title} ({sub})")
                },
                yes_bps: bps(p)?,
                volume_24h: num(m.get("volume_24h_fp")).unwrap_or(0.0),
            })
        })
        .collect();
    best(ours, candidates)
}

/// The outside reference of a seeded market, or None (no seed, venue down).
pub async fn fetch(
    http: &reqwest::Client,
    source: &str,
    external_ref: &str,
    url: Option<&str>,
    ours: &str,
) -> Option<Value> {
    let (venue, api) = match source {
        "polymarket" => ("Polymarket", format!("{POLYMARKET}{external_ref}")),
        "kalshi" => (
            "Kalshi",
            format!("{KALSHI}{external_ref}?with_nested_markets=true"),
        ),
        _ => return None,
    };
    let resp = http
        .get(&api)
        .timeout(Duration::from_secs(8))
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let body = resp.text().await.ok()?;
    let q = if source == "polymarket" {
        polymarket(&body, ours)
    } else {
        kalshi(&body, ours)
    }?;
    Some(json!({
        "venue": venue,
        "url": url,
        "question": q.question,
        "yes_bps": q.yes_bps,
        "volume_24h": q.volume_24h,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn picks_the_polymarket_market_closest_to_our_question() {
        let body = r#"{"markets":[
          {"question":"Will Geraldo Alckmin win the 2026 Brazilian presidential election?","outcomePrices":"[\"0.0015\",\"0.9985\"]","volume24hr":89024,"closed":false},
          {"question":"Will Luiz Inácio Lula da Silva win the 2026 Brazilian presidential election?","outcomePrices":"[\"0.425\",\"0.575\"]","volume24hr":129528.7,"closed":false},
          {"question":"Will Lula da Silva win the first round?","outcomePrices":"[\"0.3\",\"0.7\"]","volume24hr":5,"closed":true}
        ]}"#;
        let q = polymarket(
            body,
            "Will Lula da Silva win Brazil's 2026 presidential election?",
        )
        .unwrap();
        assert!(q.question.contains("Luiz Inácio Lula"));
        assert_eq!(q.yes_bps, 4_250);
        // A different question gets no reference at all.
        assert!(polymarket(body, "Something else").is_none());
        assert!(polymarket(
            body,
            "Will a candidate win Brazil's presidential election outright in the first round on October 4, 2026?"
        )
        .is_none());
        assert!(polymarket(r#"{"markets":[]}"#, "x").is_none());
    }

    #[test]
    fn a_kalshi_price_is_the_mid_of_bid_and_ask_else_the_last_trade() {
        let body = r#"{"event":{"markets":[
          {"title":"Will Bitcoin be above $100000 by October 1, 2026?","yes_sub_title":"Before October 2026","status":"active",
           "yes_bid_dollars":"0.0000","yes_ask_dollars":"0.0200","last_price_dollars":"0.0200","volume_24h_fp":"1597.12"},
          {"title":"Will Bitcoin be above $100000 by November 1, 2026?","yes_sub_title":"Before November 2026","status":"active",
           "yes_bid_dollars":"0.1200","yes_ask_dollars":"0.1400","last_price_dollars":"0.1300","volume_24h_fp":"900"},
          {"title":"Will Bitcoin be above $100000 by Sep 1, 2026?","status":"finalized","last_price_dollars":"0.0100"}
        ]}}"#;
        let nov = kalshi(body, "Will Bitcoin top $100,000 before November 2026?").unwrap();
        assert_eq!(nov.yes_bps, 1_300);
        assert!(nov.question.contains("(Before November 2026)"));
        let oct = kalshi(body, "Will Bitcoin be above $100k by October 1?").unwrap();
        assert_eq!(oct.yes_bps, 200);
    }
}
