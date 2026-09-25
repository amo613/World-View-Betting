//! Stock and crypto quotes (spec 0016 market sources child, AC-16): the curated
//! `instruments` list is polled on a tiered cadence that stays inside every
//! source's free limit, one request at a time per source. Every sample lands in
//! an in memory book (latest sample per source per instrument); after each
//! sample the observed price is selected over the sources inside the five minute
//! window (`select`) and one `quotes` row is written. Nothing here is an average.
pub mod adapter;
pub mod select;
pub mod sources;
pub mod store;

use std::collections::HashMap;
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};

use crate::db::Db;
use crate::layers::{self, LayerSpec};

pub const WINDOW_SECS: i64 = 300;

#[derive(Clone, Debug, PartialEq)]
pub struct Instrument {
    pub id: i64,
    pub symbol: String,
    pub yahoo_symbol: String,
    pub google_symbol: String,
    pub binance_symbol: Option<String>,
    pub kind: String, // "stock" | "crypto"
    pub tier: i16,
}

impl Instrument {
    pub fn is_stock(&self) -> bool {
        self.kind == "stock"
    }
    /// The anchor source: Finnhub for stocks, CoinGecko for crypto.
    pub fn anchor(&self) -> &'static str {
        if self.is_stock() {
            sources::FINNHUB
        } else {
            sources::COINGECKO
        }
    }
}

pub type Instruments = Arc<RwLock<Vec<Instrument>>>;

#[derive(Clone, Debug, PartialEq)]
pub struct Sample {
    pub source: &'static str,
    pub price: f64,
    pub prev_close: Option<f64>,
    pub at: i64,
}

/// Latest sample per source per instrument.
#[derive(Default)]
pub struct BookInner {
    pub by_instrument: HashMap<i64, HashMap<&'static str, Sample>>,
}
pub type Book = Arc<Mutex<BookInner>>;

pub fn record(book: &Book, id: i64, sample: Sample) {
    if let Ok(mut b) = book.lock() {
        b.by_instrument
            .entry(id)
            .or_default()
            .insert(sample.source, sample);
    }
}

/// The samples inside the window for one instrument.
pub fn snapshot(book: &Book, id: i64, now: i64) -> Vec<Sample> {
    book.lock()
        .map(|b| {
            b.by_instrument
                .get(&id)
                .map(|m| {
                    m.values()
                        .filter(|s| now - s.at <= WINDOW_SECS)
                        .cloned()
                        .collect()
                })
                .unwrap_or_default()
        })
        .unwrap_or_default()
}

// feed_jobs rows per source (layer "quotes").
const D: i64 = 24 * 3_600;
pub const JOB_FINNHUB: LayerSpec = LayerSpec {
    job: "quotes_finnhub",
    layer: "quotes",
    source: "finnhub",
    interval_secs: 60,
    window_secs: WINDOW_SECS,
    retention_secs: 90 * D,
    replace_set: false,
};
pub const JOB_YAHOO: LayerSpec = LayerSpec {
    job: "quotes_yahoo",
    layer: "quotes",
    source: "yahoo_finance",
    interval_secs: 300,
    window_secs: WINDOW_SECS,
    retention_secs: 90 * D,
    replace_set: false,
};
pub const JOB_GOOGLE: LayerSpec = LayerSpec {
    job: "quotes_google",
    layer: "quotes",
    source: "google_finance",
    interval_secs: 600,
    window_secs: WINDOW_SECS,
    retention_secs: 90 * D,
    replace_set: false,
};
pub const JOB_COINGECKO: LayerSpec = LayerSpec {
    job: "quotes_coingecko",
    layer: "quotes",
    source: "coingecko",
    interval_secs: 60,
    window_secs: WINDOW_SECS,
    retention_secs: 90 * D,
    replace_set: false,
};
pub const JOB_BINANCE: LayerSpec = LayerSpec {
    job: "quotes_binance",
    layer: "quotes",
    source: "binance",
    interval_secs: 60,
    window_secs: WINDOW_SECS,
    retention_secs: 90 * D,
    replace_set: false,
};

/// Finnhub cadence (AC-16b): tier 1 every minute, tier 2 every third minute; with
/// thirty and thirty that is at most 60 calls in a minute.
pub fn finnhub_due(instruments: &[Instrument], minute: u64) -> Vec<Instrument> {
    instruments
        .iter()
        .filter(|i| i.is_stock() && (i.tier == 1 || minute.is_multiple_of(3)))
        .cloned()
        .collect()
}

fn now() -> i64 {
    chrono::Utc::now().timestamp()
}

/// Record a sample, select over the window and write one quotes row.
async fn land(db: &Db, book: &Book, inst: &Instrument, sample: Sample) {
    let at = sample.at;
    record(book, inst.id, sample);
    let samples = snapshot(book, inst.id, at);
    if let Some(sel) = select::select(&samples, inst.anchor()) {
        if let Err(e) = store::write_quote(db, inst.id, &sel, at).await {
            tracing::warn!(symbol = %inst.symbol, error = %e, "quotes: write failed");
        }
    }
}

fn stocks(instruments: &Instruments) -> Vec<Instrument> {
    instruments
        .read()
        .map(|v| v.iter().filter(|i| i.is_stock()).cloned().collect())
        .unwrap_or_default()
}
fn crypto(instruments: &Instruments) -> Vec<Instrument> {
    instruments
        .read()
        .map(|v| v.iter().filter(|i| !i.is_stock()).cloned().collect())
        .unwrap_or_default()
}
fn all(instruments: &Instruments) -> Vec<Instrument> {
    instruments.read().map(|v| v.clone()).unwrap_or_default()
}

pub async fn run_finnhub(
    db: Arc<Db>,
    instruments: Instruments,
    book: Book,
    client: reqwest::Client,
) {
    let Some(key) = std::env::var("FINNHUB_API_KEY")
        .ok()
        .filter(|k| !k.trim().is_empty())
    else {
        tracing::warn!("FINNHUB_API_KEY not set; Finnhub quotes disabled");
        return;
    };
    let _ = db.ensure_feed(JOB_FINNHUB.source).await;
    let mut minute = 0u64;
    loop {
        let started = Instant::now();
        let due = finnhub_due(&all(&instruments), minute);
        let mut ok = 0usize;
        let mut last_error = None;
        for inst in &due {
            match sources::finnhub_quote(&client, &key, &inst.symbol).await {
                Ok((price, prev_close)) => {
                    ok += 1;
                    land(
                        &db,
                        &book,
                        inst,
                        Sample {
                            source: sources::FINNHUB,
                            price,
                            prev_close,
                            at: now(),
                        },
                    )
                    .await;
                }
                Err(e) => last_error = Some(e.to_string()),
            }
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
        let _ =
            layers::store::job_result(&db, &JOB_FINNHUB, Some(ok as i32), last_error.as_deref())
                .await;
        tracing::info!(calls = due.len(), ok, "quotes: finnhub minute done");
        minute += 1;
        let elapsed = started.elapsed();
        if elapsed < Duration::from_secs(60) {
            tokio::time::sleep(Duration::from_secs(60) - elapsed).await;
        }
    }
}

pub async fn run_yahoo(
    db: Arc<Db>,
    instruments: Instruments,
    book: Book,
    yahoo: Arc<sources::Yahoo>,
) {
    let _ = db.ensure_feed(JOB_YAHOO.source).await;
    loop {
        let started = Instant::now();
        let list = all(&instruments);
        let mut ok = 0usize;
        let mut last_error = None;
        for inst in &list {
            match yahoo.chart(&inst.yahoo_symbol).await {
                Ok((price, prev_close)) => {
                    ok += 1;
                    land(
                        &db,
                        &book,
                        inst,
                        Sample {
                            source: sources::YAHOO,
                            price,
                            prev_close,
                            at: now(),
                        },
                    )
                    .await;
                }
                Err(e) => {
                    last_error = Some(e.to_string());
                    if e.is_throttle() {
                        tokio::time::sleep(Duration::from_secs(60)).await;
                    }
                }
            }
            tokio::time::sleep(Duration::from_secs(2)).await;
        }
        let _ = layers::store::job_result(&db, &JOB_YAHOO, Some(ok as i32), last_error.as_deref())
            .await;
        tracing::info!(instruments = list.len(), ok, "quotes: yahoo round done");
        let elapsed = started.elapsed();
        if elapsed < Duration::from_secs(JOB_YAHOO.interval_secs) {
            tokio::time::sleep(Duration::from_secs(JOB_YAHOO.interval_secs) - elapsed).await;
        }
    }
}

pub async fn run_google(
    db: Arc<Db>,
    instruments: Instruments,
    book: Book,
    client: reqwest::Client,
) {
    let _ = db.ensure_feed(JOB_GOOGLE.source).await;
    let mut empty_runs = 0u32;
    loop {
        let started = Instant::now();
        let list = stocks(&instruments);
        let mut ok = 0usize;
        let mut last_error = None;
        for inst in &list {
            match sources::google_price(&client, &inst.google_symbol).await {
                Ok(price) => {
                    ok += 1;
                    land(
                        &db,
                        &book,
                        inst,
                        Sample {
                            source: sources::GOOGLE,
                            price,
                            prev_close: None,
                            at: now(),
                        },
                    )
                    .await;
                }
                Err(e) => {
                    last_error = Some(e.to_string());
                    if e.is_throttle() {
                        tokio::time::sleep(Duration::from_secs(120)).await;
                    }
                }
            }
            tokio::time::sleep(Duration::from_secs(10)).await;
        }
        // The empty result rule (AC-7): a changed page markup parses nothing twice in a row.
        let error = last_error
            .as_deref()
            .or(layers::empty_result_error(ok, empty_runs));
        empty_runs = if ok == 0 { empty_runs + 1 } else { 0 };
        let _ = layers::store::job_result(&db, &JOB_GOOGLE, Some(ok as i32), error).await;
        tracing::info!(pages = list.len(), ok, "quotes: google round done");
        let elapsed = started.elapsed();
        if elapsed < Duration::from_secs(JOB_GOOGLE.interval_secs) {
            tokio::time::sleep(Duration::from_secs(JOB_GOOGLE.interval_secs) - elapsed).await;
        }
    }
}

pub async fn run_coingecko(
    db: Arc<Db>,
    instruments: Instruments,
    book: Book,
    client: reqwest::Client,
) {
    let _ = db.ensure_feed(JOB_COINGECKO.source).await;
    loop {
        let list = crypto(&instruments);
        let ids: Vec<String> = list.iter().map(|i| i.symbol.clone()).collect();
        match sources::coingecko_bulk(&client, &ids).await {
            Ok(prices) => {
                let mut ok = 0usize;
                for inst in &list {
                    if let Some((price, prev_close)) = prices.get(&inst.symbol) {
                        ok += 1;
                        land(
                            &db,
                            &book,
                            inst,
                            Sample {
                                source: sources::COINGECKO,
                                price: *price,
                                prev_close: *prev_close,
                                at: now(),
                            },
                        )
                        .await;
                    }
                }
                let _ = layers::store::job_result(&db, &JOB_COINGECKO, Some(ok as i32), None).await;
            }
            Err(e) => {
                let _ = layers::store::job_result(&db, &JOB_COINGECKO, None, Some(&e.to_string()))
                    .await;
                if e.is_throttle() {
                    tokio::time::sleep(Duration::from_secs(120)).await;
                }
            }
        }
        tokio::time::sleep(Duration::from_secs(JOB_COINGECKO.interval_secs)).await;
    }
}

pub async fn run_binance(
    db: Arc<Db>,
    instruments: Instruments,
    book: Book,
    client: reqwest::Client,
) {
    let _ = db.ensure_feed(JOB_BINANCE.source).await;
    loop {
        let list = crypto(&instruments);
        let symbols: Vec<String> = list
            .iter()
            .filter_map(|i| i.binance_symbol.clone())
            .collect();
        match sources::binance_bulk(&client, &symbols).await {
            Ok(prices) => {
                let mut ok = 0usize;
                for inst in &list {
                    if let Some(price) = inst.binance_symbol.as_ref().and_then(|s| prices.get(s)) {
                        ok += 1;
                        land(
                            &db,
                            &book,
                            inst,
                            Sample {
                                source: sources::BINANCE,
                                price: *price,
                                prev_close: None,
                                at: now(),
                            },
                        )
                        .await;
                    }
                }
                let _ = layers::store::job_result(&db, &JOB_BINANCE, Some(ok as i32), None).await;
            }
            Err(e) => {
                let _ =
                    layers::store::job_result(&db, &JOB_BINANCE, None, Some(&e.to_string())).await;
                if e.is_throttle() {
                    tokio::time::sleep(Duration::from_secs(120)).await;
                }
            }
        }
        tokio::time::sleep(Duration::from_secs(JOB_BINANCE.interval_secs)).await;
    }
}

/// Reload the active instruments every ten minutes (the admin list can change).
pub async fn run_instruments_refresh(db: Arc<Db>, instruments: Instruments) {
    loop {
        tokio::time::sleep(Duration::from_secs(600)).await;
        match store::load_instruments(&db).await {
            Ok(list) => {
                if let Ok(mut w) = instruments.write() {
                    *w = list;
                }
            }
            Err(e) => tracing::warn!(error = %e, "quotes: instruments reload failed"),
        }
    }
}

/// Load the instruments and spawn every quote job.
pub async fn spawn_all(db: Arc<Db>, instruments: Instruments, yahoo: Arc<sources::Yahoo>) {
    match store::load_instruments(&db).await {
        Ok(list) => {
            tracing::info!(instruments = list.len(), "quotes: instruments loaded");
            if let Ok(mut w) = instruments.write() {
                *w = list;
            }
        }
        Err(e) => tracing::warn!(error = %e, "quotes: instruments load failed"),
    }
    let book: Book = Arc::new(Mutex::new(BookInner::default()));
    let client = layers::http();
    tokio::spawn(run_finnhub(
        db.clone(),
        instruments.clone(),
        book.clone(),
        client.clone(),
    ));
    tokio::spawn(run_yahoo(
        db.clone(),
        instruments.clone(),
        book.clone(),
        yahoo,
    ));
    tokio::spawn(run_google(
        db.clone(),
        instruments.clone(),
        book.clone(),
        sources::browser_client(),
    ));
    tokio::spawn(run_coingecko(
        db.clone(),
        instruments.clone(),
        book.clone(),
        client.clone(),
    ));
    tokio::spawn(run_binance(
        db.clone(),
        instruments.clone(),
        book.clone(),
        client,
    ));
    tokio::spawn(run_instruments_refresh(db, instruments));
}

#[cfg(test)]
mod tests {
    use super::*;

    fn inst(id: i64, kind: &str, tier: i16) -> Instrument {
        Instrument {
            id,
            symbol: format!("S{id}"),
            yahoo_symbol: String::new(),
            google_symbol: String::new(),
            binance_symbol: None,
            kind: kind.into(),
            tier,
        }
    }

    #[test]
    fn a_simulated_minute_never_issues_more_than_sixty_finnhub_calls() {
        let mut list: Vec<Instrument> = (0..30).map(|i| inst(i, "stock", 1)).collect();
        list.extend((30..60).map(|i| inst(i, "stock", 2)));
        list.extend((60..90).map(|i| inst(i, "crypto", 1)));
        for minute in 0..12u64 {
            let due = finnhub_due(&list, minute);
            assert!(due.len() <= 60, "minute {minute}: {} calls", due.len());
            assert!(
                due.iter().all(|i| i.is_stock()),
                "crypto never goes to Finnhub"
            );
            if minute % 3 == 0 {
                assert_eq!(due.len(), 60);
            } else {
                assert_eq!(due.len(), 30);
            }
        }
    }

    #[test]
    fn the_book_keeps_the_latest_sample_per_source_inside_the_window() {
        let book: Book = Arc::new(Mutex::new(BookInner::default()));
        record(
            &book,
            1,
            Sample {
                source: sources::FINNHUB,
                price: 1.0,
                prev_close: None,
                at: 100,
            },
        );
        record(
            &book,
            1,
            Sample {
                source: sources::FINNHUB,
                price: 2.0,
                prev_close: None,
                at: 200,
            },
        );
        record(
            &book,
            1,
            Sample {
                source: sources::YAHOO,
                price: 2.1,
                prev_close: None,
                at: 200,
            },
        );
        record(
            &book,
            1,
            Sample {
                source: sources::GOOGLE,
                price: 9.0,
                prev_close: None,
                at: 10,
            },
        ); // stale
        let s = snapshot(&book, 1, 400);
        assert_eq!(s.len(), 2);
        assert!(s
            .iter()
            .any(|x| x.source == sources::FINNHUB && x.price == 2.0));
        assert!(snapshot(&book, 2, 400).is_empty());
        assert_eq!(inst(1, "stock", 1).anchor(), sources::FINNHUB);
        assert_eq!(inst(1, "crypto", 1).anchor(), sources::COINGECKO);
    }
}
