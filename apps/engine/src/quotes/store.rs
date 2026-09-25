//! SQL for instruments and quotes (spec 0016 market sources child).
use crate::db::Db;
use crate::layers::LayerError;

use super::select::Selection;
use super::Instrument;

fn pg(e: tokio_postgres::Error) -> LayerError {
    LayerError::Db(e.to_string())
}

/// The active instruments, tier 1 first.
pub async fn load_instruments(db: &Db) -> Result<Vec<Instrument>, LayerError> {
    let rows = db
        .client()
        .query(
            "SELECT id, symbol, yahoo_symbol, google_symbol, binance_symbol, kind, tier FROM instruments WHERE active ORDER BY tier, kind, symbol",
            &[],
        )
        .await
        .map_err(pg)?;
    Ok(rows
        .into_iter()
        .map(|r| Instrument {
            id: r.get(0),
            symbol: r.get(1),
            yahoo_symbol: r.get(2),
            google_symbol: r.get(3),
            binance_symbol: r.get(4),
            kind: r.get(5),
            tier: r.get(6),
        })
        .collect())
}

/// One quotes row at `at` (second precision); a second write in the same second
/// replaces the first, which by then selected over more samples.
pub async fn write_quote(
    db: &Db,
    instrument_id: i64,
    sel: &Selection,
    at: i64,
) -> Result<(), LayerError> {
    db.client()
        .execute(
            "INSERT INTO quotes (time, instrument_id, price, prev_close, source, sources_agreeing) \
             VALUES (to_timestamp($1::float8), $2, $3::text::numeric, $4::text::numeric, $5, $6) \
             ON CONFLICT (instrument_id, time) DO UPDATE SET price = EXCLUDED.price, prev_close = EXCLUDED.prev_close, \
               source = EXCLUDED.source, sources_agreeing = EXCLUDED.sources_agreeing",
            &[
                &(at as f64),
                &instrument_id,
                &format!("{:.8}", sel.price),
                &sel.prev_close.map(|p| format!("{p:.8}")),
                &sel.source,
                &sel.agreeing,
            ],
        )
        .await
        .map_err(pg)?;
    Ok(())
}
