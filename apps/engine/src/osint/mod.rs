//! OSINT channel intelligence (spec 0021): a managed list of public Telegram channels
//! read through their keyless preview pages, a cheap analyst model that translates,
//! places and groups the posts into events, a confirmation rule (two camps, a verified
//! independent news item, or a matching hazard feed), channel trust, and the events'
//! way on into the map, the news panel, the ticker, the analysis, market seeds, alerts,
//! the public API and resolution evidence.
//!
//! Three loops: `fetch` (every minute, the shared connection, single statements) pulls
//! new posts into the Redis queue; `process` (every minute, its own connection, so its
//! transactions are real) analyzes, confirms, seeds, discovers and cleans; `publish`
//! (every minute, the shared connection) replaces the map layer, whatever the analyst
//! is busy with.
pub mod analyze;
pub mod channels;
pub mod confirm;
pub mod discover;
pub mod fetch;
pub mod gazetteer;
pub mod preview;
pub mod probe;
pub mod process;
pub mod publish;
pub mod queue;
pub mod rules;
pub mod words;

use std::sync::Arc;

use crate::agent::model::Model;
use crate::db::Db;
use crate::realtime::healing::Healing;

/// The domain every OSINT evidence row carries: the judge's "never decisive alone" test.
pub const DOMAIN: &str = "t.me";

/// Start the three loops. Without Redis (the bus fell back to in process) the pipeline stays
/// off and says so: its cursors, queue and locks live in Redis.
pub fn spawn(db: Arc<Db>, database_url: String, redis: Option<Healing>, model: Model, budget: f64) {
    let Some(redis) = redis else {
        tracing::error!("osint: Redis is unavailable, the OSINT pipeline stays off");
        return;
    };
    // This instance's lock token: a second instance during a deploy overlap waits.
    let token = format!("{}-{}", std::process::id(), crate::now_ts());
    tokio::spawn(fetch::run(db.clone(), redis.clone(), token.clone()));
    tokio::spawn(publish::run(db, redis.clone(), token.clone()));
    tokio::spawn(process::run(database_url, redis, model, budget, token));
}
