//! User hints and evidence retention (spec 0017 AC-21, AC-10). Every
//! `HINT_CHECK_SECS` the pending hints are fetched behind the SSRF guard, their main
//! text extracted, hashed and stored, their event date checked against the market
//! window, and their registrable domain recorded; the row becomes `checked` or
//! `rejected` with a note the user sees, and a `check_hint` run is recorded. A hint
//! alone never proposes: an early outcome needs the agent's own supporting item on
//! another registrable domain (`corroborated`), else the market is escalated. Once a
//! day the text copies of markets final for `EVIDENCE_TEXT_RETENTION_DAYS` are dropped;
//! url, hashes and dates stay.
use std::io::Write as _;
use std::sync::Arc;
use std::time::Duration;

use flate2::write::GzEncoder;
use serde_json::{json, Value};

use super::evidence::digest;
use super::store::{record_run, Run};
use crate::db::Db;
use crate::indexer::store::hex;
use crate::research::extract::{extract, in_window};
use crate::research::fetch::{fetch, registrable_domain};

/// At most 2 MB of gzip per evidence copy (evidence child).
const MAX_GZ: usize = 2 * 1024 * 1024;

/// An early outcome from a hint needs an item the agent found itself on another
/// registrable domain (AC-21): a hint can never corroborate itself.
pub fn corroborated(hint_domain: &str, agent_domains: &[String]) -> bool {
    agent_domains
        .iter()
        .any(|d| !d.is_empty() && !d.eq_ignore_ascii_case(hint_domain))
}

/// The window a market's evidence must be dated in: the binding's own window when it
/// has one, else from the market's opening to its resolve time.
pub fn market_window(params: &Value, opened: i64, resolve_at: i64) -> (i64, i64) {
    let at = |k: &str| {
        params
            .get(k)
            .and_then(|v| v.as_i64().or_else(|| v.as_str()?.parse().ok()))
    };
    match (at("window_start"), at("window_end")) {
        (Some(a), Some(b)) if a < b => (a, b),
        _ => (opened, resolve_at),
    }
}

pub(crate) fn gzip_capped(text: &str) -> Vec<u8> {
    let mut e = GzEncoder::new(Vec::new(), flate2::Compression::default());
    let _ = e.write_all(text.as_bytes());
    let z = e.finish().unwrap_or_default();
    if z.len() <= MAX_GZ {
        return z;
    }
    // Rare: keep the head of the text that fits (text compresses about 3:1).
    gzip_capped(
        &text
            .chars()
            .take(text.chars().count() * MAX_GZ / z.len() * 9 / 10)
            .collect::<String>(),
    )
}

struct Pending {
    id: i64,
    market_db_id: i64,
    url: String,
    window: (i64, i64),
}

async fn pending(db: &Db) -> Result<Vec<Pending>, tokio_postgres::Error> {
    let rows = db
        .client()
        .query(
            "SELECT e.id, e.market_id, e.url, coalesce(ob.params, '{}'::jsonb), \
                    extract(epoch from coalesce(m.opened_at, m.created_at))::bigint, extract(epoch from m.resolve_at)::bigint \
             FROM evidence e JOIN markets m ON m.id = e.market_id LEFT JOIN oracle_bindings ob ON ob.market_id = m.id \
             WHERE e.origin = 'user_hint' AND e.review_status = 'pending' ORDER BY e.created_at LIMIT 20",
            &[],
        )
        .await?;
    Ok(rows
        .iter()
        .map(|r| {
            let params: Value = r.get(3);
            let opened: Option<i64> = r.get(4);
            let resolve: Option<i64> = r.get(5);
            Pending {
                id: r.get(0),
                market_db_id: r.get(1),
                url: r.get::<_, Option<String>>(2).unwrap_or_default(),
                window: market_window(
                    &params,
                    opened.unwrap_or(0),
                    resolve.unwrap_or(i64::MAX / 2),
                ),
            }
        })
        .collect())
}

/// Check one hint: fetch, extract, date, domain; record the verdict and the run.
async fn check(db: &Db, h: &Pending) -> anyhow::Result<()> {
    let (status, note, fields) = match fetch(&h.url).await {
        Err(e) => ("rejected", format!("not fetched: {e}"), None),
        Ok(page) => {
            let x = extract(&page.body, &page.url);
            let domain = page
                .url
                .host_str()
                .and_then(registrable_domain)
                .unwrap_or_default();
            let verdict = if page.status >= 400 {
                ("rejected", format!("the page answered {}", page.status))
            } else if x.text.is_empty() {
                ("rejected", "no readable text on the page".to_string())
            } else {
                match x.event_date {
                    Some(d) if !in_window(d, h.window.0, h.window.1) => {
                        ("rejected", format!("dated {d}, outside the market window"))
                    }
                    Some(d) => ("checked", format!("checked: {domain}, dated {d}")),
                    None => ("checked", format!("checked: {domain}, no date found")),
                }
            };
            (verdict.0, verdict.1, Some((page.status, x, domain)))
        }
    };
    let c = db.client();
    match &fields {
        Some((http_status, x, domain)) => {
            let excerpt: String = x.text.chars().take(280).collect();
            c.execute(
                "UPDATE evidence SET fetched_at = now(), http_status = $2, content_sha256 = $3, content_gz = $4, title = $5, excerpt = $6, \
                        event_date_detected = $7, registrable_domain = $8, review_status = $9::text::evidence_review_status, review_note = $10 \
                 WHERE id = $1",
                &[&h.id, &(*http_status as i16), &hex(&digest(x.text.as_bytes())), &gzip_capped(&x.text), &x.title, &excerpt, &x.event_date, domain, &status, &note],
            )
            .await?;
        }
        None => {
            c.execute(
                "UPDATE evidence SET fetched_at = now(), review_status = $2::text::evidence_review_status, review_note = $3 WHERE id = $1",
                &[&h.id, &status, &note],
            )
            .await?;
        }
    }
    record_run(
        db,
        h.market_db_id,
        &Run {
            kind: "check_hint",
            verdict: "not_yet",
            reason: Some(&note),
            outcome: None,
            value: None,
            evidence_ids: &[h.id],
            counts: json!({ "status": status }),
        },
    )
    .await?;
    tracing::info!(evidence = h.id, status, note, "hint checked");
    Ok(())
}

pub async fn run(db: Arc<Db>, every: Duration) {
    tracing::info!(every_secs = every.as_secs(), "hint checker started");
    loop {
        match pending(&db).await {
            Ok(list) => {
                for h in &list {
                    if let Err(e) = super::unwind_safe(check(&db, h)).await {
                        tracing::warn!(evidence = h.id, error = %e, "hint check failed");
                    }
                }
            }
            Err(e) => tracing::warn!(error = %e, "hints: cannot read the pending hints"),
        }
        tokio::time::sleep(every).await;
    }
}

/// Drop the text copies of markets final for `days` (AC-10); url, hashes and dates stay.
pub async fn retention(db: &Db, days: i64) -> Result<u64, tokio_postgres::Error> {
    db.client()
        .execute(
            "UPDATE evidence e SET content_gz = NULL FROM markets m \
             WHERE e.market_id = m.id AND e.content_gz IS NOT NULL \
               AND coalesce(m.resolved_at, m.voided_at) < now() - make_interval(days => $1)",
            &[&(days as i32)],
        )
        .await
}

pub async fn run_retention(db: Arc<Db>, days: i64) {
    loop {
        match retention(&db, days).await {
            Ok(n) if n > 0 => tracing::info!(
                rows = n,
                days,
                "evidence text copies dropped after retention"
            ),
            Ok(_) => {}
            Err(e) => tracing::warn!(error = %e, "evidence retention failed"),
        }
        tokio::time::sleep(Duration::from_secs(24 * 3_600)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_hint_needs_the_agents_own_item_on_another_domain() {
        assert!(!corroborated("whitehouse.gov", &[]));
        assert!(!corroborated(
            "whitehouse.gov",
            &["whitehouse.gov".into(), "WHITEHOUSE.GOV".into()]
        ));
        assert!(corroborated(
            "whitehouse.gov",
            &["whitehouse.gov".into(), "apnews.com".into()]
        ));
    }

    #[test]
    fn the_window_is_the_bindings_own_else_open_to_resolve() {
        assert_eq!(
            market_window(&json!({ "window_start": 10, "window_end": 20 }), 1, 99),
            (10, 20)
        );
        assert_eq!(
            market_window(&json!({ "window_start": "10", "window_end": "20" }), 1, 99),
            (10, 20)
        );
        assert_eq!(market_window(&json!({}), 1, 99), (1, 99));
    }

    #[test]
    fn copies_stay_under_two_megabytes_of_gzip() {
        let small = gzip_capped("short text");
        assert!(!small.is_empty() && small.len() < 100);
    }
}
