//! Alerts (spec 0019 AC-23 to AC-25, and the AC-20 index change): once a minute
//! the engine checks what its watchers asked for and delivers each alert once
//! (alerts::deliver): a watched market's chance crossing a line, closing within the
//! hour, resolving; a proposal on a market a user holds; a followed trader's trade;
//! new events and markets inside a watch area (every 15 minutes, summed); and a
//! large 24 hour instability change in a watched country. Cursors in
//! `alert_cursors` keep each stream's place across restarts; a new cursor starts at
//! now, so history never floods an inbox.
pub mod deliver;
pub mod push;
pub mod rules;
pub mod telegram;

use std::sync::Arc;
use std::time::Duration;

use serde_json::Value;

use crate::db::Db;
use deliver::{Alert, Delivery};
use rules::{area_summary, crossings, osint_market_matches, pct, Area, AREA_LAYERS, OSINT_LAYER};

/// Watch areas are summed over this long, so a busy region sends one alert.
const AREA_EVERY_SECS: i64 = 900;
const HOUR: i64 = 3_600;

async fn cursor(db: &Db, name: &str, start: i64) -> anyhow::Result<i64> {
    let row = db
        .client()
        .query_one(
            "INSERT INTO alert_cursors (name, value) VALUES ($1, $2) ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name RETURNING value",
            &[&name, &start],
        )
        .await?;
    Ok(row.get(0))
}

async fn set_cursor(db: &Db, name: &str, value: i64) -> anyhow::Result<()> {
    db.client()
        .execute(
            "UPDATE alert_cursors SET value = $2 WHERE name = $1",
            &[&name, &value],
        )
        .await?;
    Ok(())
}

fn label_or(v: Option<String>, i: Option<i16>) -> String {
    v.unwrap_or_else(|| format!("outcome {}", i.map_or(1, |i| i + 1)))
}

/// Watched markets: chance lines, closing within the hour, resolved.
async fn watched(db: &Db, d: &Delivery, now: i64) -> anyhow::Result<usize> {
    let rows = db
        .client()
        .query(
            "SELECT w.user_id, m.id, m.market_id::text, m.question, m.status::text, \
                    coalesce(extract(epoch from m.trading_closes_at)::int8, 0), \
                    w.chance_above_bps, w.chance_below_bps, w.last_chance_bps, w.notify_close, w.close_notified, \
                    w.notify_resolved, w.resolved_notified, \
                    (SELECT (t.prices_after->>0)::int FROM trades t WHERE t.market_id = m.id AND t.prices_after IS NOT NULL ORDER BY t.id DESC LIMIT 1), \
                    greatest(m.outcome_count, 1)::int, r.winning_outcome_index, \
                    (SELECT o.label FROM market_outcomes o WHERE o.market_id = m.id AND o.outcome_index = r.winning_outcome_index) \
             FROM watchlist w JOIN markets m ON m.id = w.market_id LEFT JOIN resolutions r ON r.market_id = m.id \
             WHERE m.market_id IS NOT NULL",
            &[],
        )
        .await?;
    let mut sent = 0;
    for r in rows {
        let user: String = r.get(0);
        let db_id: i64 = r.get(1);
        let mid: String = r.get(2);
        let question: String = r.get(3);
        let status: String = r.get(4);
        let closes: i64 = r.get(5);
        let url = format!("/?market={mid}");
        let now_bps: i32 = r
            .get::<_, Option<i32>>(13)
            .unwrap_or(10_000 / r.get::<_, i32>(14));
        for (dir, line) in crossings(r.get(8), now_bps, r.get(6), r.get(7)) {
            let a = Alert {
                user_id: user.clone(),
                kind: "chance",
                title: format!("Chance {dir} {}: {question}", pct(line)),
                body: format!("Now {}.", pct(now_bps)),
                url: url.clone(),
                market_id: Some(mid.clone()),
                dedup: format!("chance:{mid}:{dir}:{line}:{}", now / HOUR),
            };
            sent += d.send(db, &a).await? as usize;
        }
        if r.get::<_, Option<i32>>(8) != Some(now_bps) {
            db.client()
                .execute(
                    "UPDATE watchlist SET last_chance_bps = $3 WHERE user_id = $1 AND market_id = $2",
                    &[&user, &db_id, &now_bps],
                )
                .await?;
        }
        let (notify_close, close_done): (bool, bool) = (r.get(9), r.get(10));
        if status == "open" && notify_close && !close_done && closes > now && closes - now <= HOUR {
            let a = Alert {
                user_id: user.clone(),
                kind: "closing",
                title: format!("Closes within the hour: {question}"),
                body: format!("Trading stops in {} minutes.", (closes - now) / 60),
                url: url.clone(),
                market_id: Some(mid.clone()),
                dedup: format!("close:{mid}"),
            };
            sent += d.send(db, &a).await? as usize;
            db.client()
                .execute(
                    "UPDATE watchlist SET close_notified = true WHERE user_id = $1 AND market_id = $2",
                    &[&user, &db_id],
                )
                .await?;
        }
        let (notify_res, res_done): (bool, bool) = (r.get(11), r.get(12));
        if (status == "resolved" || status == "voided") && notify_res && !res_done {
            let body = if status == "voided" {
                "Voided: every position is refunded.".to_string()
            } else {
                format!("Resolved {}.", label_or(r.get(16), r.get(15)))
            };
            let a = Alert {
                user_id: user.clone(),
                kind: "resolved",
                title: format!("Final: {question}"),
                body,
                url: url.clone(),
                market_id: Some(mid.clone()),
                dedup: format!("resolved:{mid}"),
            };
            sent += d.send(db, &a).await? as usize;
            db.client()
                .execute(
                    "UPDATE watchlist SET resolved_notified = true WHERE user_id = $1 AND market_id = $2",
                    &[&user, &db_id],
                )
                .await?;
        }
    }
    Ok(sent)
}

/// A new proposal on a market alerts everyone holding a position in it.
async fn proposals(db: &Db, d: &Delivery) -> anyhow::Result<usize> {
    let max: i64 = db
        .client()
        .query_one(
            "SELECT coalesce(max(id), 0)::int8 FROM market_proposals",
            &[],
        )
        .await?
        .get(0);
    let from = cursor(db, "proposal", max).await?;
    let rows = db
        .client()
        .query(
            "SELECT p.id, m.id, m.market_id::text, m.question, p.outcome_index, \
                    (SELECT o.label FROM market_outcomes o WHERE o.market_id = m.id AND o.outcome_index = p.outcome_index), \
                    extract(epoch from p.challenge_ends_at)::int8 \
             FROM market_proposals p JOIN markets m ON m.id = p.market_id WHERE p.id > $1 ORDER BY p.id LIMIT 200",
            &[&from],
        )
        .await?;
    let mut sent = 0;
    let mut last = from;
    for r in rows {
        let pid: i64 = r.get(0);
        last = last.max(pid);
        let mid: String = r.get(2);
        let label = label_or(r.get(5), r.get(4));
        let holders = db
            .client()
            .query(
                "SELECT DISTINCT u.id FROM positions pos JOIN users u ON u.wallet_pubkey = pos.wallet_pubkey \
                 WHERE pos.market_id = $1 AND pos.shares > 0",
                &[&r.get::<_, i64>(1)],
            )
            .await?;
        for h in holders {
            let a = Alert {
                user_id: h.get(0),
                kind: "proposal",
                title: format!("Proposed {label}: {}", r.get::<_, String>(3)),
                body: "You hold a position. You can dispute during the challenge window.".into(),
                url: format!("/?market={mid}"),
                market_id: Some(mid.clone()),
                dedup: format!("proposal:{pid}"),
            };
            sent += d.send(db, &a).await? as usize;
        }
    }
    set_cursor(db, "proposal", last).await?;
    Ok(sent)
}

/// A followed trader's trade alerts the followers (only a trader with a public profile).
async fn follows(db: &Db, d: &Delivery) -> anyhow::Result<usize> {
    let max: i64 = db
        .client()
        .query_one("SELECT coalesce(max(id), 0)::int8 FROM trades", &[])
        .await?
        .get(0);
    let from = cursor(db, "trade", max).await?;
    let rows = db
        .client()
        .query(
            "SELECT t.id, t.wallet_pubkey, t.side::text, t.cost::float8, m.market_id::text, m.question, u.handle, \
                    (SELECT o.label FROM market_outcomes o WHERE o.market_id = m.id AND o.outcome_index = t.outcome_index), t.outcome_index \
             FROM trades t JOIN markets m ON m.id = t.market_id \
             JOIN users u ON u.wallet_pubkey = t.wallet_pubkey AND u.public_profile \
             WHERE t.id > $1 AND EXISTS (SELECT 1 FROM follows f WHERE f.wallet = t.wallet_pubkey) ORDER BY t.id LIMIT 500",
            &[&from],
        )
        .await?;
    let mut sent = 0;
    for r in rows {
        let tid: i64 = r.get(0);
        let wallet: String = r.get(1);
        let who = r
            .get::<_, Option<String>>(6)
            .unwrap_or_else(|| format!("{}…{}", &wallet[..4], &wallet[wallet.len() - 4..]));
        let mid: String = r.get(4);
        let side: String = r.get(2);
        let followers = db
            .client()
            .query(
                "SELECT f.user_id FROM follows f JOIN users u ON u.id = f.user_id WHERE f.wallet = $1 AND u.wallet_pubkey <> $1",
                &[&wallet],
            )
            .await?;
        for f in followers {
            let a = Alert {
                user_id: f.get(0),
                kind: "follow",
                title: format!(
                    "{who} {} {}: {}",
                    if side == "buy" { "bought" } else { "sold" },
                    label_or(r.get(7), r.get(8)),
                    r.get::<_, String>(5)
                ),
                body: format!(
                    "{:.2} tUSDC",
                    r.get::<_, Option<f64>>(3).unwrap_or(0.0) / 1e6
                ),
                url: format!("/?market={mid}"),
                market_id: Some(mid.clone()),
                dedup: format!("trade:{tid}"),
            };
            sent += d.send(db, &a).await? as usize;
        }
    }
    set_cursor(db, "trade", max.max(from)).await?;
    Ok(sent)
}

/// Every watch area, parsed.
async fn areas(db: &Db) -> anyhow::Result<Vec<(i64, String, String, Area, Vec<String>, bool)>> {
    let rows = db
        .client()
        .query(
            "SELECT id, user_id, name, shape, layers, markets FROM watch_areas",
            &[],
        )
        .await?;
    Ok(rows
        .into_iter()
        .filter_map(|r| {
            let shape: Value = r.get(3);
            Some((
                r.get(0),
                r.get(1),
                r.get(2),
                Area::from_json(&shape)?,
                r.get(4),
                r.get(5),
            ))
        })
        .collect())
}

/// New events of the followed layers inside each area, summed per area; new markets.
async fn watch_areas(db: &Db, d: &Delivery, now: i64) -> anyhow::Result<usize> {
    let from = cursor(db, "area_events", now).await?;
    let list = areas(db).await?;
    let mut sent = 0;
    if now - from >= AREA_EVERY_SECS {
        // OSINT alerts per confirmed event instead (osint_events below).
        let layers: Vec<String> = AREA_LAYERS
            .iter()
            .filter(|l| **l != OSINT_LAYER)
            .map(|s| s.to_string())
            .collect();
        let events = db
            .client()
            .query(
                "SELECT layer, latitude::float8, longitude::float8 FROM map_events_latest \
                 WHERE layer = ANY($1) AND observed_at > to_timestamp($2::float8) AND observed_at <= to_timestamp($3::float8) LIMIT 50000",
                &[&layers, &(from as f64), &(now as f64)],
            )
            .await?;
        for (id, user, name, area, follow, _) in &list {
            let mut counts: Vec<(String, i64)> = follow.iter().map(|l| (l.clone(), 0)).collect();
            for e in &events {
                let layer: String = e.get(0);
                if let Some(c) = counts.iter_mut().find(|(l, _)| *l == layer) {
                    if area.contains(e.get(1), e.get(2)) {
                        c.1 += 1;
                    }
                }
            }
            let summary = area_summary(&counts);
            if summary.is_empty() {
                continue;
            }
            let a = Alert {
                user_id: user.clone(),
                kind: "area",
                title: format!("New in {name}: {summary}"),
                body: "Open the map to see them.".into(),
                url: "/".into(),
                market_id: None,
                dedup: format!("area:{id}:{now}"),
            };
            sent += d.send(db, &a).await? as usize;
        }
        set_cursor(db, "area_events", now).await?;
    }
    let max: i64 = db
        .client()
        .query_one("SELECT coalesce(max(id), 0)::int8 FROM markets", &[])
        .await?
        .get(0);
    let mfrom = cursor(db, "area_market", max).await?;
    let markets = db
        .client()
        .query(
            "SELECT market_id::text, question, latitude::float8, longitude::float8 FROM markets \
             WHERE id > $1 AND market_id IS NOT NULL AND latitude IS NOT NULL AND longitude IS NOT NULL",
            &[&mfrom],
        )
        .await?;
    for m in &markets {
        let mid: String = m.get(0);
        for (id, user, name, area, _, want) in &list {
            if !*want || !area.contains(m.get(2), m.get(3)) {
                continue;
            }
            let a = Alert {
                user_id: user.clone(),
                kind: "area_market",
                title: format!("New market in {name}: {}", m.get::<_, String>(1)),
                body: "A market opened inside your watch area.".into(),
                url: format!("/?market={mid}"),
                market_id: Some(mid.clone()),
                dedup: format!("areamarket:{id}:{mid}"),
            };
            sent += d.send(db, &a).await? as usize;
        }
    }
    set_cursor(db, "area_market", max.max(mfrom)).await?;
    Ok(sent)
}

/// A confirmation that commits after a later one is still read within this overlap; the
/// dedup key keeps a re-read from landing twice.
const OSINT_OVERLAP_SECS: i64 = 300;

/// A newly confirmed OSINT event (spec 0021 AC-15) alerts the watch areas that follow
/// the OSINT layer and hold its point (`osint_area`), and the users whose open watched
/// market is about it (`osint_market`); one alert per user and event.
async fn osint_events(db: &Db, d: &Delivery, now: i64) -> anyhow::Result<usize> {
    let from = cursor(db, "osint_confirmed", now).await?;
    let rows = db
        .client()
        .query(
            "SELECT id, title_en, summary_en, country::text, latitude, longitude, floor(extract(epoch from confirmed_at))::int8 \
             FROM osint_events WHERE status = 'confirmed' AND confirmed_at > to_timestamp($1::float8) ORDER BY confirmed_at LIMIT 200",
            &[&((from - OSINT_OVERLAP_SECS) as f64)],
        )
        .await?;
    if rows.is_empty() {
        return Ok(0);
    }
    let list = areas(db).await?;
    let watched = db
        .client()
        .query(
            "SELECT w.user_id, m.market_id::text, m.question, m.country FROM watchlist w JOIN markets m ON m.id = w.market_id \
             WHERE m.status = 'open' AND m.market_id IS NOT NULL",
            &[],
        )
        .await?;
    let mut sent = 0;
    let mut last = from;
    for r in rows {
        let id: i64 = r.get(0);
        let (title, summary): (String, String) = (r.get(1), r.get(2));
        let country: Option<String> = r.get(3);
        let point: Option<(f64, f64)> = r.get::<_, Option<f64>>(4).zip(r.get::<_, Option<f64>>(5));
        last = last.max(r.get(6));
        let dedup = format!("osint:{id}");
        if let Some((lat, lon)) = point {
            for (_, user, name, area, follow, _) in &list {
                if !follow.iter().any(|l| l == OSINT_LAYER) || !area.contains(lat, lon) {
                    continue;
                }
                let a = Alert {
                    user_id: user.clone(),
                    kind: "osint_area",
                    title: format!("Confirmed in {name}: {title}"),
                    body: summary.clone(),
                    url: format!("/?osint={id}"),
                    market_id: None,
                    dedup: dedup.clone(),
                };
                sent += d.send(db, &a).await? as usize;
            }
        }
        for w in &watched {
            let question: String = w.get(2);
            if !osint_market_matches(
                &question,
                w.get::<_, Option<String>>(3).as_deref(),
                &title,
                &summary,
                country.as_deref(),
            ) {
                continue;
            }
            let mid: String = w.get(1);
            let a = Alert {
                user_id: w.get(0),
                kind: "osint_market",
                title: format!("Confirmed: {title}"),
                body: format!("About your watched market: {question}"),
                url: format!("/?market={mid}"),
                market_id: Some(mid),
                dedup: dedup.clone(),
            };
            sent += d.send(db, &a).await? as usize;
        }
    }
    set_cursor(db, "osint_confirmed", last).await?;
    Ok(sent)
}

/// A large 24 hour index change alerts the areas that hold the country's center.
async fn instability(db: &Db, d: &Delivery, now: i64) -> anyhow::Result<usize> {
    let from = cursor(db, "instability", now).await?;
    let rows = db
        .client()
        .query(
            "SELECT country, score::float8, delta::float8, band, extract(epoch from created_at)::int8, day::text \
             FROM instability_alerts WHERE created_at > to_timestamp($1::float8) ORDER BY created_at",
            &[&(from as f64)],
        )
        .await?;
    if rows.is_empty() {
        return Ok(0);
    }
    let list = areas(db).await?;
    let geo = crate::geo::countries();
    let mut sent = 0;
    let mut last = from;
    for r in rows {
        let iso: String = r.get(0);
        last = last.max(r.get(4));
        let Some((lon, lat)) = geo.center_of(&iso) else {
            continue;
        };
        let name = geo.name_of(&iso).unwrap_or(&iso).to_string();
        let (score, delta): (f64, f64) = (r.get(1), r.get(2));
        let band: Option<String> = r.get(3);
        let day: String = r.get(5);
        for (_, user, area_name, area, _, _) in &list {
            if !area.contains(lat, lon) {
                continue;
            }
            let a = Alert {
                user_id: user.clone(),
                kind: "instability",
                title: format!(
                    "Instability in {name}: {:.0} ({}), {}{:.0} in 24 h",
                    score,
                    band.clone().unwrap_or_default(),
                    if delta >= 0.0 { "+" } else { "" },
                    delta
                ),
                body: format!("Inside your watch area {area_name}."),
                url: format!("/?country={iso}"),
                market_id: None,
                dedup: format!("cii:{iso}:{day}"),
            };
            sent += d.send(db, &a).await? as usize;
        }
    }
    set_cursor(db, "instability", last).await?;
    Ok(sent)
}

/// The alert loop: every minute, each stream on its own so one failure spares the rest.
pub async fn run(db: Arc<Db>, d: Delivery) {
    tokio::time::sleep(Duration::from_secs(30)).await;
    loop {
        let now = chrono::Utc::now().timestamp();
        let results = [
            ("watched", watched(&db, &d, now).await),
            ("proposals", proposals(&db, &d).await),
            ("follows", follows(&db, &d).await),
            ("areas", watch_areas(&db, &d, now).await),
            ("instability", instability(&db, &d, now).await),
            ("osint", osint_events(&db, &d, now).await),
        ];
        for (name, r) in results {
            match r {
                Ok(0) => {}
                Ok(n) => tracing::info!(stream = name, sent = n, "alerts delivered"),
                Err(e) => tracing::warn!(stream = name, error = %e, "alerts failed"),
            }
        }
        tokio::time::sleep(Duration::from_secs(60)).await;
    }
}
