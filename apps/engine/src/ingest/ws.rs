//! Push ingestion over a free WebSocket (spec 0006 AC-2): Binance streams crypto
//! trades into feed_samples without polling and reconnects with backoff on any
//! drop. (Ships moved to the `layers::ships` job, spec 0016.)
use std::sync::Arc;
use std::time::Duration;

use futures_util::StreamExt;
use tokio_tungstenite::connect_async;
use tokio_tungstenite::tungstenite::Message;

use crate::db::Db;

const BINANCE_WS: &str = "wss://stream.binance.com:9443/ws/btcusdt@trade";

/// Parse the USD price (e6) from a Binance `@trade` frame (`{"p":"65000.10",...}`).
pub fn parse_trade_price(body: &str) -> Option<i64> {
    let v: serde_json::Value = serde_json::from_str(body).ok()?;
    let p = v.get("p")?.as_str()?.parse::<f64>().ok()?;
    Some((p * 1_000_000.0).round() as i64)
}

/// Subscribe to the Binance BTCUSDT trade stream and write each price to
/// feed_samples. Loops forever, reconnecting with a capped backoff.
pub async fn binance(db: Arc<Db>) {
    let _ = db.ensure_feed("binance").await;
    let mut backoff = 1u64;
    loop {
        match connect_async(BINANCE_WS).await {
            Ok((mut stream, _)) => {
                tracing::info!("binance ws connected");
                backoff = 1;
                while let Some(msg) = stream.next().await {
                    match msg {
                        Ok(Message::Text(text)) => {
                            if let Some(price) = parse_trade_price(&text) {
                                let now = chrono::Utc::now().timestamp();
                                if let Err(e) = db
                                    .write_feed_sample("binance", "btcusdt_trade", price, now)
                                    .await
                                {
                                    tracing::warn!(error = %e, "binance ws: write failed");
                                }
                            }
                        }
                        Ok(Message::Ping(_)) | Ok(Message::Pong(_)) => {}
                        Ok(Message::Close(_)) | Err(_) => break,
                        _ => {}
                    }
                }
                tracing::warn!("binance ws stream ended; reconnecting");
            }
            Err(e) => tracing::warn!(error = %e, "binance ws connect failed"),
        }
        tokio::time::sleep(Duration::from_secs(backoff)).await;
        backoff = (backoff * 2).min(30);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_binance_trade_price_to_e6() {
        assert_eq!(
            parse_trade_price(r#"{"e":"trade","p":"65000.50","q":"0.1"}"#),
            Some(65_000_500_000)
        );
        assert_eq!(parse_trade_price(r#"{"p":"abc"}"#), None);
        assert_eq!(parse_trade_price("not json"), None);
    }
}
