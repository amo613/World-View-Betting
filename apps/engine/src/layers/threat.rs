//! Headline threat ratings for the instability index (cii-v3): every 2 minutes Jev
//! rates up to RATED_PER_COUNTRY headlines per country over any 24 hours, the wire
//! feeds before Google News and the newest first, 4 at a time, into
//! `news_items.threat` (0..4). The index reads the severe share, so the sample size
//! does not matter; the cap keeps it near 3,500 ratings (about $0.05) a day.
use std::sync::Arc;
use std::time::Duration;

use futures_util::StreamExt;

use crate::db::Db;
use crate::jev::Jev;

pub const RATED_PER_COUNTRY: i64 = 20;
const EVERY: Duration = Duration::from_secs(120);
const BATCH: i64 = 200;
const PARALLEL: usize = 4;

async fn due(db: &Db) -> Result<Vec<(i64, String)>, tokio_postgres::Error> {
    let rows = db
        .client()
        .query(
            "WITH rated AS (SELECT country, count(*) AS n FROM news_items \
                            WHERE published_at > now() - interval '24 hours' AND threat IS NOT NULL GROUP BY country) \
             SELECT t.id, t.headline FROM ( \
               SELECT id, headline, country, row_number() OVER (PARTITION BY country ORDER BY source = 'google_news', published_at DESC) AS rn \
               FROM news_items WHERE country IS NOT NULL AND threat IS NULL AND published_at > now() - interval '24 hours') t \
             LEFT JOIN rated r ON r.country = t.country \
             WHERE t.rn <= $1 - coalesce(r.n, 0) LIMIT $2",
            &[&RATED_PER_COUNTRY, &BATCH],
        )
        .await?;
    Ok(rows.iter().map(|r| (r.get(0), r.get(1))).collect())
}

/// One pass: rate what is due; returns (rated, cost in USD).
pub async fn pass(db: &Db, jev: &Jev) -> Result<(usize, f64), tokio_postgres::Error> {
    let due = due(db).await?;
    let rated: Vec<(i64, f64, f64)> = futures_util::stream::iter(due)
        .map(|(id, headline)| async move {
            match jev.threat(&headline).await {
                Ok((score, cost)) => Some((id, score, cost)),
                Err(e) => {
                    tracing::debug!(id, error = %e, "threat: rating failed");
                    None
                }
            }
        })
        .buffer_unordered(PARALLEL)
        .filter_map(|r| async move { r })
        .collect()
        .await;
    let mut cost = 0.0;
    for (id, score, c) in &rated {
        db.client()
            .execute(
                "UPDATE news_items SET threat = $2::float8 WHERE id = $1",
                &[id, score],
            )
            .await?;
        cost += c;
    }
    Ok((rated.len(), cost))
}

pub async fn run(db: Arc<Db>, jev: Jev) {
    loop {
        match pass(&db, &jev).await {
            Ok((n, cost)) if n > 0 => tracing::info!(rated = n, cost, "threat ratings"),
            Ok(_) => {}
            Err(e) => tracing::warn!(error = %e, "threat ratings failed"),
        }
        tokio::time::sleep(EVERY).await;
    }
}
