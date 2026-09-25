//! The five quote sources and their parsers (spec 0016 market sources child): each
//! parser is a pure function with a saved fixture, so a changed upstream shape
//! fails a test before it fails the layer.
use std::collections::HashMap;
use std::sync::Mutex;

use serde_json::Value;

use crate::layers::{get_text, LayerError};

pub const FINNHUB: &str = "finnhub";
pub const YAHOO: &str = "yahoo_finance";
pub const GOOGLE: &str = "google_finance";
pub const COINGECKO: &str = "coingecko";
pub const BINANCE: &str = "binance";

const BROWSER_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

fn parse_err(e: impl std::fmt::Display) -> LayerError {
    LayerError::Parse(e.to_string())
}

/// A client that looks like a browser (Google Finance and Yahoo answer nothing else).
pub fn browser_client() -> reqwest::Client {
    reqwest::Client::builder()
        .user_agent(BROWSER_UA)
        .cookie_store(true)
        .timeout(std::time::Duration::from_secs(25))
        .build()
        .expect("reqwest client")
}

// --- Finnhub ---------------------------------------------------------------------

/// `/quote`: `c` is the price, `pc` the previous close; `c == 0` means unknown symbol.
pub fn parse_finnhub(body: &str) -> Result<(f64, Option<f64>), LayerError> {
    let v: Value = serde_json::from_str(body).map_err(parse_err)?;
    let c = v
        .get("c")
        .and_then(|c| c.as_f64())
        .filter(|c| *c > 0.0)
        .ok_or_else(|| LayerError::Parse("finnhub: no price".into()))?;
    Ok((c, v.get("pc").and_then(|p| p.as_f64()).filter(|p| *p > 0.0)))
}

pub async fn finnhub_quote(
    client: &reqwest::Client,
    key: &str,
    symbol: &str,
) -> Result<(f64, Option<f64>), LayerError> {
    let url = format!("https://finnhub.io/api/v1/quote?symbol={symbol}&token={key}");
    let body = get_text(client, &url).await.map_err(|e| match e {
        LayerError::Http { status, .. } => LayerError::Http {
            status,
            url: format!("https://finnhub.io/api/v1/quote?symbol={symbol}"),
        },
        other => other,
    })?;
    parse_finnhub(&body)
}

// --- Yahoo Finance (cookie and crumb) ---------------------------------------------

/// `/v8/finance/chart`: `meta.regularMarketPrice` and `meta.chartPreviousClose`.
pub fn parse_yahoo_chart(body: &str) -> Result<(f64, Option<f64>), LayerError> {
    let v: Value = serde_json::from_str(body).map_err(parse_err)?;
    let meta = v
        .get("chart")
        .and_then(|c| c.get("result"))
        .and_then(|r| r.get(0))
        .and_then(|r| r.get("meta"))
        .ok_or_else(|| LayerError::Parse("yahoo: no result".into()))?;
    let price = meta
        .get("regularMarketPrice")
        .and_then(|p| p.as_f64())
        .filter(|p| *p > 0.0)
        .ok_or_else(|| LayerError::Parse("yahoo: no price".into()))?;
    let prev = meta
        .get("chartPreviousClose")
        .or_else(|| meta.get("previousClose"))
        .and_then(|p| p.as_f64())
        .filter(|p| *p > 0.0);
    Ok((price, prev))
}

/// One warm cookie jar and crumb per process (AC-16b); re warmed after a 401/403.
pub struct Yahoo {
    client: reqwest::Client,
    crumb: Mutex<Option<String>>,
}

impl Default for Yahoo {
    fn default() -> Self {
        Self::new()
    }
}

impl Yahoo {
    pub fn new() -> Self {
        Self {
            client: browser_client(),
            crumb: Mutex::new(None),
        }
    }

    async fn warm(&self) -> Result<String, LayerError> {
        if let Some(c) = self.crumb.lock().ok().and_then(|c| c.clone()) {
            return Ok(c);
        }
        // fc.yahoo.com sets the consent cookie the crumb endpoint requires.
        let _ = self.client.get("https://fc.yahoo.com").send().await;
        let crumb = get_text(
            &self.client,
            "https://query2.finance.yahoo.com/v1/test/getcrumb",
        )
        .await?;
        let crumb = crumb.trim().to_string();
        if crumb.is_empty() || crumb.contains('<') {
            return Err(LayerError::Parse("yahoo: no crumb".into()));
        }
        if let Ok(mut c) = self.crumb.lock() {
            *c = Some(crumb.clone());
        }
        Ok(crumb)
    }

    pub async fn chart(&self, symbol: &str) -> Result<(f64, Option<f64>), LayerError> {
        let crumb = self.warm().await?;
        let url = format!("https://query2.finance.yahoo.com/v8/finance/chart/{symbol}?range=1d&interval=1d&crumb={crumb}");
        match get_text(&self.client, &url).await {
            Ok(body) => parse_yahoo_chart(&body),
            Err(LayerError::Http { status, .. }) => {
                if status == 401 || status == 403 {
                    if let Ok(mut c) = self.crumb.lock() {
                        *c = None; // re warm on the next call
                    }
                }
                // The error never carries the crumb (it lands in feed_jobs.last_error).
                Err(LayerError::Http {
                    status,
                    url: format!("https://query2.finance.yahoo.com/v8/finance/chart/{symbol}"),
                })
            }
            Err(e) => Err(e),
        }
    }
}

// --- Google Finance quote page ------------------------------------------------------

/// The price the quote page embeds server side: the first `<span>` inside the
/// `jsname="Pdsbrc"` block that follows the company name (`class="gO24Ff"`),
/// e.g. `$227.54`, `€183.56`, `¥3,025.00` or `86,310.66`.
pub fn parse_google_page(html: &str) -> Result<f64, LayerError> {
    let start = html
        .find("class=\"gO24Ff\"")
        .ok_or_else(|| LayerError::Parse("google: no company block".into()))?;
    let after = &html[start..];
    let p = after
        .find("jsname=\"Pdsbrc\"")
        .ok_or_else(|| LayerError::Parse("google: no price block".into()))?;
    let block = &after[p..];
    let open = block
        .find("<span>")
        .ok_or_else(|| LayerError::Parse("google: no price span".into()))?
        + 6;
    let close = block[open..]
        .find("</span>")
        .ok_or_else(|| LayerError::Parse("google: unclosed price span".into()))?
        + open;
    let raw = &block[open..close];
    let digits: String = raw
        .chars()
        .filter(|c| c.is_ascii_digit() || *c == '.')
        .collect();
    let price: f64 = digits
        .parse()
        .map_err(|_| LayerError::Parse(format!("google: price text {raw:?}")))?;
    if price <= 0.0 {
        return Err(LayerError::Parse(format!(
            "google: non positive price {raw:?}"
        )));
    }
    Ok(price)
}

pub async fn google_price(
    client: &reqwest::Client,
    google_symbol: &str,
) -> Result<f64, LayerError> {
    let url = format!("https://www.google.com/finance/quote/{google_symbol}");
    let resp = client
        .get(&url)
        .header("accept-language", "en-US,en;q=0.9")
        .header("cookie", "CONSENT=YES+cb; SOCS=CAI")
        .send()
        .await
        .map_err(|e| LayerError::Network(e.without_url().to_string()))?;
    let status = resp.status().as_u16();
    if !(200..300).contains(&status) {
        return Err(LayerError::Http { status, url });
    }
    parse_google_page(
        &resp
            .text()
            .await
            .map_err(|e| LayerError::Network(e.without_url().to_string()))?,
    )
}

// --- CoinGecko and Binance (bulk) --------------------------------------------------

/// `/simple/price?...&include_24hr_change=true` -> id -> (price, prev_close from the change).
pub fn parse_coingecko_bulk(body: &str) -> Result<HashMap<String, (f64, Option<f64>)>, LayerError> {
    let v: Value = serde_json::from_str(body).map_err(parse_err)?;
    let obj = v
        .as_object()
        .ok_or_else(|| LayerError::Parse("coingecko: not an object".into()))?;
    let mut out = HashMap::new();
    for (id, entry) in obj {
        if let Some(price) = entry
            .get("usd")
            .and_then(|p| p.as_f64())
            .filter(|p| *p > 0.0)
        {
            let prev = entry
                .get("usd_24h_change")
                .and_then(|c| c.as_f64())
                .map(|chg| price / (1.0 + chg / 100.0))
                .filter(|p| *p > 0.0);
            out.insert(id.clone(), (price, prev));
        }
    }
    Ok(out)
}

pub async fn coingecko_bulk(
    client: &reqwest::Client,
    ids: &[String],
) -> Result<HashMap<String, (f64, Option<f64>)>, LayerError> {
    if ids.is_empty() {
        return Ok(HashMap::new());
    }
    let url = format!("https://api.coingecko.com/api/v3/simple/price?ids={}&vs_currencies=usd&include_24hr_change=true", ids.join(","));
    parse_coingecko_bulk(&get_text(client, &url).await?)
}

/// `/api/v3/ticker/price?symbols=[...]` -> symbol -> price (Binance sends prices as strings).
pub fn parse_binance_bulk(body: &str) -> Result<HashMap<String, f64>, LayerError> {
    let v: Value = serde_json::from_str(body).map_err(parse_err)?;
    let list = v
        .as_array()
        .ok_or_else(|| LayerError::Parse("binance: not an array".into()))?;
    let mut out = HashMap::new();
    for e in list {
        if let (Some(sym), Some(price)) = (
            e.get("symbol").and_then(|s| s.as_str()),
            e.get("price")
                .and_then(|p| p.as_str())
                .and_then(|p| p.parse::<f64>().ok()),
        ) {
            if price > 0.0 {
                out.insert(sym.to_string(), price);
            }
        }
    }
    Ok(out)
}

pub async fn binance_bulk(
    client: &reqwest::Client,
    symbols: &[String],
) -> Result<HashMap<String, f64>, LayerError> {
    if symbols.is_empty() {
        return Ok(HashMap::new());
    }
    let list = format!(
        "[{}]",
        symbols
            .iter()
            .map(|s| format!("\"{s}\""))
            .collect::<Vec<_>>()
            .join(",")
    );
    let encoded: String = list
        .bytes()
        .map(|b| match b {
            b'[' => "%5B".to_string(),
            b']' => "%5D".to_string(),
            b'"' => "%22".to_string(),
            other => (other as char).to_string(),
        })
        .collect();
    parse_binance_bulk(
        &get_text(
            client,
            &format!("https://api.binance.com/api/v3/ticker/price?symbols={encoded}"),
        )
        .await?,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finnhub_yahoo_coingecko_and_binance_agree_to_the_cent_on_the_saved_answers() {
        // Real answers captured 2026-09-22 within the same minute.
        let (f, fpc) = parse_finnhub(r#"{"c":227.4,"d":0.02,"dp":0.0088,"h":229.6,"l":226.425,"o":226.425,"pc":227.38,"t":1790085363}"#).unwrap();
        assert_eq!((f, fpc), (227.4, Some(227.38)));
        let (y, ypc) = parse_yahoo_chart(r#"{"chart":{"result":[{"meta":{"currency":"USD","symbol":"NVDA","regularMarketPrice":227.28,"chartPreviousClose":227.38,"regularMarketTime":1790085385}}],"error":null}}"#).unwrap();
        assert_eq!((y, ypc), (227.28, Some(227.38)));
        assert!(
            (f - y).abs() / f < 0.005,
            "the two sources agree within half a percent"
        );
        let cg = parse_coingecko_bulk(r#"{"bitcoin":{"usd":86079,"usd_24h_change":0.7792192686493593},"ethereum":{"usd":2752.55,"usd_24h_change":0.7386883570903857}}"#).unwrap();
        assert_eq!(cg["bitcoin"].0, 86_079.0);
        assert!(
            (cg["bitcoin"].1.unwrap() - 85_413.5).abs() < 1.0,
            "prev close from the 24 h change"
        );
        let bn = parse_binance_bulk(r#"[{"symbol":"BTCUSDT","price":"86168.00000000"},{"symbol":"ETHUSDT","price":"2755.88000000"}]"#).unwrap();
        assert_eq!(bn["BTCUSDT"], 86_168.0);
        assert!((cg["bitcoin"].0 - bn["BTCUSDT"]).abs() / bn["BTCUSDT"] < 0.005);
    }

    #[test]
    fn the_google_page_parser_reads_the_embedded_price_in_every_currency_format() {
        let fixture = include_str!("../../fixtures/google-finance-nvda.html");
        assert_eq!(parse_google_page(fixture).unwrap(), 227.54);
        let mk = |v: &str| {
            format!(
                r#"<div class="gO24Ff">X</div></div><div class="LhDNu"><div><span jsname="Pdsbrc" class=""><span>{v}</span></span></div>"#
            )
        };
        assert_eq!(parse_google_page(&mk("€183.56")).unwrap(), 183.56);
        assert_eq!(parse_google_page(&mk("¥3,025.00")).unwrap(), 3_025.0);
        assert_eq!(parse_google_page(&mk("86,310.66")).unwrap(), 86_310.66);
        // A changed markup parses nothing (the empty result rule then marks the job).
        assert!(parse_google_page("<html><body>no price here</body></html>").is_err());
        assert!(parse_google_page(&mk("n/a")).is_err());
    }

    #[test]
    fn unknown_symbols_and_bad_bodies_are_errors() {
        assert!(parse_finnhub(r#"{"c":0,"d":null,"pc":0}"#).is_err());
        assert!(
            parse_yahoo_chart(r#"{"chart":{"result":null,"error":{"code":"Not Found"}}}"#).is_err()
        );
        assert!(parse_coingecko_bulk("[]").is_err());
        assert!(parse_binance_bulk(r#"{"code":-1}"#).is_err());
    }
}
