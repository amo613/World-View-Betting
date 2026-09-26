//! Conflict days of a country (spec 0019 AC-19): how many days of a window had
//! conflict events, counted once from GDELT (material conflict events) and once from
//! UCDP (verified organized violence). Both are logged per country and day
//! (`conflict_day_log`) from the conflict layer as they arrive, so the counts survive
//! the layer's short retention. A market resolves only once UCDP covers the whole
//! window (it publishes weeks late), and only when the two counts agree within the
//! market's tolerance; otherwise the sources disagree and the admin decides.
use std::sync::Arc;

use async_trait::async_trait;
use chrono::{NaiveDate, TimeZone, Utc};

use super::{FeedAdapter, FeedError, FeedReading};
use crate::db::Db;

/// Parse `days:<ISO2>:<start>..<end>:<tolerance>`.
pub fn parse_query(q: &str) -> Option<(String, i64, i64, i64)> {
    let mut parts = q.trim().strip_prefix("days:")?.split(':');
    let iso = parts.next()?;
    let (a, b) = parts.next()?.split_once("..")?;
    let tol = parts.next()?.parse().ok()?;
    let ok = iso.len() == 2 && iso.chars().all(|c| c.is_ascii_uppercase());
    ok.then(|| (iso.to_string(), a.parse().ok(), b.parse().ok(), tol))
        .and_then(|(i, a, b, t)| Some((i, a?, b?, t)))
}

/// The agreed count of conflict days, or why there is none: UCDP not yet covering
/// the window (no reading yet), or the two counts further apart than `tolerance`.
pub fn agree(gdelt: i64, ucdp: i64, ucdp_covers: bool, tolerance: i64) -> Result<i64, FeedError> {
    if !ucdp_covers {
        return Err(FeedError::NoData);
    }
    if (gdelt - ucdp).abs() > tolerance {
        return Err(FeedError::Disagree(format!(
            "GDELT counts {gdelt} conflict days, UCDP {ucdp}: more than {tolerance} apart"
        )));
    }
    Ok((gdelt + ucdp).div_euclid(2))
}

fn day(ts: i64) -> NaiveDate {
    Utc.timestamp_opt(ts, 0)
        .single()
        .map(|t| t.date_naive())
        .unwrap_or_default()
}

/// Fold the conflict layer's current rows into the day log (idempotent; a count
/// only grows, so rows leaving the layer never lower it).
pub async fn log(db: &Db) -> Result<u64, tokio_postgres::Error> {
    db.client()
        .execute(
            "INSERT INTO conflict_day_log (country, day, source, events) \
             SELECT country, (observed_at AT TIME ZONE 'UTC')::date, \
                    CASE WHEN props->>'source' LIKE 'UCDP%' THEN 'ucdp' ELSE 'gdelt' END, count(*)::int \
             FROM map_events_latest \
             WHERE layer = 'conflict' AND country IS NOT NULL \
               AND (props->>'source' LIKE 'UCDP%' OR props->>'event_type' = 'Material conflict') \
             GROUP BY 1, 2, 3 \
             ON CONFLICT (country, day, source) DO UPDATE SET events = GREATEST(conflict_day_log.events, EXCLUDED.events)",
            &[],
        )
        .await
}

/// Log every hour (spawned with the layer jobs).
pub async fn run_log(db: Arc<Db>) {
    loop {
        match log(&db).await {
            Ok(n) => tracing::info!(rows = n, "conflict day log folded"),
            Err(e) => tracing::warn!(error = %e, "conflict day log failed"),
        }
        tokio::time::sleep(std::time::Duration::from_secs(3_600)).await;
    }
}

/// `conflict_days`, query `days:<ISO2>:<start>..<end>:<tolerance>`.
pub struct ConflictDays {
    db: Arc<Db>,
}

impl ConflictDays {
    pub fn new(db: Arc<Db>) -> Self {
        Self { db }
    }
}

#[async_trait]
impl FeedAdapter for ConflictDays {
    fn source_id(&self) -> &str {
        "conflict_days"
    }

    async fn fetch(&self, query: &str) -> Result<FeedReading, FeedError> {
        let (iso, start, end, tol) =
            parse_query(query).ok_or_else(|| FeedError::Parse(format!("bad query {query}")))?;
        let (first, last) = (day(start), day(end - 1));
        let row = self
            .db
            .client()
            .query_one(
                "SELECT \
                   (SELECT count(*)::int8 FROM conflict_day_log WHERE country = $1 AND source = 'gdelt' AND events > 0 AND day BETWEEN $2 AND $3), \
                   (SELECT count(*)::int8 FROM conflict_day_log WHERE country = $1 AND source = 'ucdp' AND events > 0 AND day BETWEEN $2 AND $3), \
                   coalesce((SELECT max(day) FROM conflict_day_log WHERE source = 'ucdp') >= $3, false)",
                &[&iso, &first, &last],
            )
            .await
            .map_err(|e| FeedError::Http(e.to_string()))?;
        Ok(FeedReading {
            value: agree(row.get(0), row.get(1), row.get(2), tol)?,
            observed_at: super::observed_at(Some(end)),
        })
    }

    fn as_of(&self, query: &str) -> Option<i64> {
        parse_query(query).map(|(_, _, end, _)| end)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn two_sources_must_agree_within_the_tolerance() {
        assert_eq!(agree(5, 4, true, 1).unwrap(), 4);
        assert_eq!(agree(6, 6, true, 0).unwrap(), 6);
        assert!(matches!(agree(7, 3, true, 1), Err(FeedError::Disagree(_))));
        // UCDP publishes late: no reading until it covers the window.
        assert!(matches!(agree(5, 0, false, 1), Err(FeedError::NoData)));
    }

    #[test]
    fn reads_the_query() {
        assert_eq!(
            parse_query("days:UA:1790000000..1790604800:1"),
            Some(("UA".into(), 1_790_000_000, 1_790_604_800, 1))
        );
        assert_eq!(parse_query("days:ua:1..2:1"), None);
        assert_eq!(parse_query("days:UA:1..2"), None);
    }
}
