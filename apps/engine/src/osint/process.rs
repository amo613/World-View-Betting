//! The process loop (spec 0021): every minute, on its own Postgres connection (so its
//! BEGIN and COMMIT are real transactions), it recovers posts a stopped instance left in
//! flight, runs the analyst while the OSINT budget lasts, confirms, publishes the map
//! layer, writes market seeds, and once a week discovers channels and once a day cleans.
use std::collections::HashMap;
use std::time::Duration;

use redis::aio::ConnectionManager;
use redis::AsyncCommands;

use super::analyze::{self, ChannelInfo};
use super::{confirm, discover, publish, queue};
use crate::agent::model::{self, Model};
use crate::db::Db;
use crate::realtime::healing::Healing;

const TICK: Duration = Duration::from_secs(60);
/// Posts left in flight longer than this return to the queue (a stopped instance).
const STALE_SECS: i64 = 600;
/// Seeds come from confirmed events this important, outside `conflict` (AC-14).
pub const SEED_IMPORTANCE: f64 = 0.7;

/// Market seeds from confirmed events (AC-14), once per event.
pub async fn seeds(db: &Db) -> Result<u64, tokio_postgres::Error> {
    db.client()
        .execute(
            "INSERT INTO topic_seeds (source, title, url, external_ref, score, fetched_at) \
             SELECT 'osint', e.title_en, \
                    (SELECT 'https://t.me/' || c.handle || '/' || p.tg_post_id FROM osint_posts p JOIN osint_channels c ON c.id = p.channel_id \
                      WHERE p.event_id = e.id ORDER BY p.posted_at LIMIT 1), \
                    'osint:' || e.id, e.importance, now() \
             FROM osint_events e WHERE e.status = 'confirmed' AND e.importance >= $1::float8 AND e.category <> 'conflict' \
               AND e.confirmed_at > now() - interval '24 hours' \
             ON CONFLICT (source, external_ref) DO NOTHING",
            &[&SEED_IMPORTANCE],
        )
        .await
}

/// Retention (AC-19): posts of events idle for 30 days, loose posts of 30 days, then
/// the events.
pub async fn clean(db: &Db) -> Result<(u64, u64), tokio_postgres::Error> {
    let posts = db
        .client()
        .execute(
            "DELETE FROM osint_posts WHERE event_id IN (SELECT id FROM osint_events WHERE last_post_at < now() - interval '30 days') \
                OR (event_id IS NULL AND posted_at < now() - interval '30 days')",
            &[],
        )
        .await?;
    let events = db
        .client()
        .execute(
            "DELETE FROM osint_events WHERE last_post_at < now() - interval '30 days'",
            &[],
        )
        .await?;
    Ok((posts, events))
}

/// Whether a scheduled job (keyed by its period, for example the ISO week) has not run
/// in this period yet; marks it as run when it has not.
async fn once_per(
    conn: &mut ConnectionManager,
    job: &str,
    period: &str,
) -> redis::RedisResult<bool> {
    let key = format!("osint:ran:{job}");
    let last: Option<String> = conn.get(&key).await?;
    if last.as_deref() == Some(period) {
        return Ok(false);
    }
    let _: () = conn.set(&key, period).await?;
    Ok(true)
}

/// The weekly discovery's period: Monday from 06:00 UTC (AC-17).
pub fn discovery_period(now: i64) -> Option<String> {
    use chrono::{Datelike, Timelike};
    let t = chrono::DateTime::from_timestamp(now, 0)?;
    let week = t.iso_week();
    let started = t.weekday() != chrono::Weekday::Mon || t.hour() >= 6;
    started.then(|| format!("{}-W{:02}", week.year(), week.week()))
}

/// The daily cleanup's period: the UTC day from 03:30 (AC-19).
pub fn clean_period(now: i64) -> Option<String> {
    use chrono::Timelike;
    let t = chrono::DateTime::from_timestamp(now, 0)?;
    (t.hour() * 60 + t.minute() >= 3 * 60 + 30).then(|| t.format("%Y-%m-%d").to_string())
}

async fn analyze_pass(
    db: &Db,
    model: &Model,
    conn: &mut ConnectionManager,
    budget: f64,
    now: i64,
) -> anyhow::Result<(usize, usize)> {
    let (mut posts, mut events) = (0, 0);
    let mut channels: Option<HashMap<i64, ChannelInfo>> = None;
    for _ in 0..analyze::CALLS_PER_PASS {
        let (waiting, oldest) = queue::waiting(conn).await?;
        if !analyze::due(waiting, oldest, now) || model::osint_spent_today(db).await? >= budget {
            break;
        }
        let taken = queue::take(conn, analyze::BATCH).await?;
        // Posts older than a day are never analyzed (AC-18).
        let (fresh, stale): (Vec<_>, Vec<_>) = taken
            .into_iter()
            .partition(|(_, q)| now - q.posted_at <= super::rules::WINDOW_SECS);
        queue::done(
            conn,
            &stale.iter().map(|(r, _)| r.clone()).collect::<Vec<_>>(),
        )
        .await?;
        if fresh.is_empty() {
            continue;
        }
        if channels.is_none() {
            channels = Some(analyze::channel_infos(db).await?);
        }
        let batch: Vec<queue::Queued> = fresh.iter().map(|(_, q)| q.clone()).collect();
        match analyze::call(db, model, now, &batch, channels.as_ref().expect("loaded")).await {
            Ok((written, missing)) => {
                posts += written.posts;
                events += written.new_events;
                let back: Vec<(String, queue::Queued)> = missing
                    .iter()
                    .filter_map(|i| fresh.get(*i).cloned())
                    .collect();
                let finished: Vec<String> = fresh
                    .iter()
                    .enumerate()
                    .filter(|(i, _)| !missing.contains(i))
                    .map(|(_, (r, _))| r.clone())
                    .collect();
                queue::done(conn, &finished).await?;
                queue::give_back(conn, &back).await?;
            }
            Err(e) => {
                // A failed call (network, timeout, no JSON): the posts go back once (AC-22).
                let returned = queue::give_back(conn, &fresh).await?;
                tracing::warn!(error = %e, returned, "osint: analyst call failed");
                break;
            }
        }
    }
    Ok((posts, events))
}

async fn tick(
    db: &Db,
    model: &Model,
    redis: &Healing,
    budget: f64,
    now: i64,
) -> anyhow::Result<()> {
    let mut conn = redis.conn();
    let recovered = queue::recover(&mut conn, now, STALE_SECS).await?;
    let (posts, new_events) = analyze_pass(db, model, &mut conn, budget, now).await?;
    let budget_left = model::osint_spent_today(db).await? < budget;
    let changed = confirm::pass(db, model, &mut conn, budget_left).await?;
    let queued = queue::peek(&mut conn).await?;
    let rows = publish::pass(db, &queued, now).await?;
    let seeded = seeds(db).await?;
    if posts + new_events + changed.confirmed + changed.contradicted + changed.disputed > 0
        || seeded > 0
        || recovered > 0
    {
        tracing::info!(
            posts,
            new_events,
            confirmed = changed.confirmed,
            contradicted = changed.contradicted,
            disputed = changed.disputed,
            rows,
            seeded,
            recovered,
            queued = queued.len(),
            "osint: process pass"
        );
    }
    if let Some(week) = discovery_period(now) {
        if once_per(&mut conn, "discover", &week).await? {
            match discover::pass(db, model, &mut conn).await {
                Ok(n) => tracing::info!(candidates = n, "osint: weekly discovery"),
                Err(e) => tracing::warn!(error = %e, "osint: discovery failed"),
            }
        }
    }
    if let Some(day) = clean_period(now) {
        if once_per(&mut conn, "clean", &day).await? {
            let (p, e) = clean(db).await?;
            tracing::info!(posts = p, events = e, "osint: retention");
        }
    }
    Ok(())
}

pub async fn run(database_url: String, redis: Healing, model: Model, budget: f64, token: String) {
    // Its own connection: the analyst's and the confirm pass's transactions must not
    // share a connection with the rest of the engine.
    let db = loop {
        match Db::connect(&database_url).await {
            Ok(db) => break db,
            Err(e) => {
                tracing::warn!(error = %e, "osint: cannot connect, retrying");
                tokio::time::sleep(Duration::from_secs(30)).await;
            }
        }
    };
    if let Err(e) = db.ensure_feed(crate::layers::OSINT.source).await {
        tracing::warn!(error = %e, "osint: cannot ensure the feeds row");
    }
    loop {
        let now = crate::now_ts();
        match queue::lock(&mut redis.conn(), "process", &token).await {
            Ok(true) => {
                if let Err(e) = tick(&db, &model, &redis, budget, now).await {
                    tracing::warn!(error = %e, "osint: process pass failed");
                }
            }
            Ok(false) => {}
            Err(e) => tracing::warn!(error = %e, "osint: process lock unavailable"),
        }
        tokio::time::sleep(TICK).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn discovery_runs_from_monday_six_and_cleanup_from_half_past_three() {
        // 2026-09-28 is a Monday.
        let mon_0559 = 1_790_575_140; // 2026-09-28T05:59:00Z
        assert_eq!(discovery_period(mon_0559), None);
        assert_eq!(discovery_period(mon_0559 + 60).as_deref(), Some("2026-W40"));
        assert_eq!(
            discovery_period(mon_0559 + 86_400).as_deref(),
            Some("2026-W40")
        ); // Tuesday, same week
        let day_0329 = 1_790_566_140; // 2026-09-28T03:29:00Z
        assert_eq!(clean_period(day_0329), None);
        assert_eq!(clean_period(day_0329 + 60).as_deref(), Some("2026-09-28"));
    }
}
