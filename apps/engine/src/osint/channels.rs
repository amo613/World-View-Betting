//! The channel rows the fetch loop reads and updates (spec 0021 AC-1, AC-2): single
//! statements on the shared connection, each safe on its own.
use std::collections::HashSet;

use serde_json::Value;

use super::rules::{Filter, PAUSE_AFTER};
use crate::db::Db;

/// An active channel as the fetch loop needs it.
#[derive(Debug, Clone)]
pub struct Channel {
    pub id: i64,
    pub handle: String,
    pub filter: Filter,
    pub posts_per_day: f64,
    pub last_fetch_at: Option<i64>,
}

pub async fn active(db: &Db) -> Result<Vec<Channel>, tokio_postgres::Error> {
    Ok(db
        .client()
        .query(
            "SELECT id, handle, filter, posts_per_day::float8, extract(epoch from last_fetch_at)::bigint \
             FROM osint_channels WHERE status = 'active' ORDER BY id",
            &[],
        )
        .await?
        .iter()
        .map(|r| Channel {
            id: r.get(0),
            handle: r.get(1),
            filter: Filter::from_json(r.get::<_, Option<Value>>(2).as_ref()),
            posts_per_day: r.get(3),
            last_fetch_at: r.get(4),
        })
        .collect())
}

/// Every handle we follow or followed, lower case, whatever its status: a forward from
/// one of them is never analyzed again, and discovery never proposes it.
pub async fn known_handles(db: &Db) -> Result<HashSet<String>, tokio_postgres::Error> {
    Ok(db
        .client()
        .query("SELECT lower(handle) FROM osint_channels", &[])
        .await?
        .iter()
        .map(|r| r.get(0))
        .collect())
}

pub async fn fetched(
    db: &Db,
    id: i64,
    posts_per_day: f64,
    title: Option<&str>,
    verified: bool,
) -> Result<(), tokio_postgres::Error> {
    db.client()
        .execute(
            "UPDATE osint_channels SET last_fetch_at = now(), consecutive_failures = 0, posts_per_day = $2::float8::real, \
               title = coalesce($3, title), verified = $4, updated_at = now() WHERE id = $1",
            &[&id, &posts_per_day, &title, &verified],
        )
        .await?;
    Ok(())
}

/// Count a failed fetch; the 12th in a row pauses an active channel (never a removed
/// one). Returns the failures in a row.
pub async fn failed(db: &Db, id: i64) -> Result<i32, tokio_postgres::Error> {
    let row = db
        .client()
        .query_one(
            "UPDATE osint_channels SET consecutive_failures = consecutive_failures + 1, last_fetch_at = now(), updated_at = now(), \
               status = CASE WHEN consecutive_failures + 1 >= $2 AND status = 'active' THEN 'paused'::osint_channel_status ELSE status END, \
               status_reason = CASE WHEN consecutive_failures + 1 >= $2 AND status = 'active' THEN 'fetch_failures' ELSE status_reason END \
             WHERE id = $1 RETURNING consecutive_failures",
            &[&id, &PAUSE_AFTER],
        )
        .await?;
    Ok(row.get(0))
}
