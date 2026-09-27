//! The fetch loop (spec 0021 AC-2, AC-3, AC-17): every minute, the due active channels
//! are read through their keyless preview, 4 at a time; new posts at most a day old
//! pass the channel filter into the Redis queue together with the cursor move; forwards
//! from channels we do not follow are counted for discovery; failures back off and the
//! 12th in a row pauses the channel.
use std::collections::HashSet;
use std::sync::Arc;
use std::time::Duration;

use futures_util::stream::{self, StreamExt};

use super::channels::{self, Channel};
use super::preview::{self, Post};
use super::queue::{self, Queued};
use super::rules;
use crate::db::Db;
use crate::realtime::healing::Healing;

const TICK: Duration = Duration::from_secs(60);
/// Channels fetched at once (AC-2).
const PARALLEL: usize = 4;
/// Older pages followed when every post of a page is new (AC-2).
const EXTRA_PAGES: usize = 2;

/// What one channel's fetch brought.
struct Fetched {
    title: Option<String>,
    verified: bool,
    /// Post times of the first page (the measured rate).
    page_posted: Vec<i64>,
    /// Posts above the cursor, oldest first.
    new: Vec<Post>,
    /// The highest post number seen (the next cursor).
    max_id: i64,
}

async fn page(http: &reqwest::Client, url: &str) -> Result<preview::Page, String> {
    let html = crate::layers::get_text(http, url)
        .await
        .map_err(|e| e.to_string())?;
    let p = preview::parse(&html);
    // A redirect to the contact page, a disabled preview or an empty channel: no post.
    if p.posts.is_empty() {
        return Err("no posts on the preview".into());
    }
    Ok(p)
}

async fn fetch_channel(
    http: &reqwest::Client,
    c: &Channel,
    cursor: Option<i64>,
) -> Result<Fetched, String> {
    let base = format!("https://t.me/s/{}", c.handle);
    let first = page(http, &base).await?;
    let page_posted: Vec<i64> = first.posts.iter().map(|p| p.posted).collect();
    let above = |p: &Post| cursor.is_none_or(|k| p.id > k);
    let mut new: Vec<Post> = first.posts.iter().filter(|p| above(p)).cloned().collect();
    let mut max_id = first.posts.iter().map(|p| p.id).max().unwrap_or(0);
    // With a cursor and a page of only new posts, older pages may hold more new ones.
    if let Some(k) = cursor {
        let mut oldest = first.posts.iter().map(|p| p.id).min().unwrap_or(0);
        for _ in 0..EXTRA_PAGES {
            if oldest <= k + 1 {
                break;
            }
            tokio::time::sleep(Duration::from_secs(1)).await;
            let Ok(older) = page(http, &format!("{base}?before={oldest}")).await else {
                break;
            };
            new.extend(older.posts.iter().filter(|p| p.id > k).cloned());
            max_id = max_id.max(older.posts.iter().map(|p| p.id).max().unwrap_or(0));
            let o = older.posts.iter().map(|p| p.id).min().unwrap_or(0);
            if o >= oldest {
                break;
            }
            oldest = o;
        }
    }
    new.sort_by_key(|p| p.id);
    new.dedup_by_key(|p| p.id);
    Ok(Fetched {
        title: first.title,
        verified: first.verified,
        page_posted,
        new,
        max_id: max_id.max(cursor.unwrap_or(0)),
    })
}

/// The posts of a fetch that go to the analyst (AC-2, AC-3): at most a day old, with
/// text, not forwarded from one of our channels, passing the channel filter.
fn keep<'a>(c: &Channel, posts: &'a [Post], ours: &HashSet<String>, now: i64) -> Vec<&'a Post> {
    posts
        .iter()
        .filter(|p| now - p.posted <= rules::WINDOW_SECS)
        .filter(|p| !p.text.is_empty())
        .filter(|p| {
            !p.forwarded_from
                .as_deref()
                .is_some_and(|h| ours.contains(&h.to_lowercase()))
        })
        .filter(|p| c.filter.passes(&p.text))
        .collect()
}

async fn tick(
    db: &Db,
    redis: &Healing,
    http: &reqwest::Client,
    now: i64,
) -> anyhow::Result<(usize, usize, usize)> {
    let mut conn = redis.conn();
    let ours = channels::known_handles(db).await?;
    let mut due = Vec::new();
    for c in channels::active(db).await? {
        let backoff = queue::backoff_until(&mut conn, c.id).await?;
        if rules::due(c.last_fetch_at, c.posts_per_day, backoff, now) {
            let cursor = queue::cursor(&mut conn, c.id).await?;
            due.push((c, cursor));
        }
    }
    let fetched: Vec<(Channel, Result<Fetched, String>)> = stream::iter(due)
        .map(|(c, cursor)| async move {
            let r = fetch_channel(http, &c, cursor).await;
            (c, r)
        })
        .buffer_unordered(PARALLEL)
        .collect()
        .await;
    let (mut ok, mut queued, mut failed) = (0, 0, 0);
    for (c, r) in fetched {
        match r {
            Ok(f) => {
                ok += 1;
                let items: Vec<Queued> = keep(&c, &f.new, &ours, now)
                    .into_iter()
                    .map(|p| Queued {
                        channel_id: c.id,
                        tg_post_id: p.id,
                        posted_at: p.posted,
                        text: p.text.chars().take(4_000).collect(),
                        views: p.views,
                        forwarded_from: p.forwarded_from.clone(),
                        enqueued_at: now,
                        retried: 0,
                    })
                    .collect();
                for p in &f.new {
                    if let Some(h) = p
                        .forwarded_from
                        .as_deref()
                        .filter(|h| !ours.contains(&h.to_lowercase()))
                    {
                        queue::count_forward(&mut conn, h, c.id).await?;
                    }
                }
                queue::push_and_advance(&mut conn, c.id, &items, f.max_id).await?;
                queued += items.len();
                channels::fetched(
                    db,
                    c.id,
                    rules::posts_per_day(&f.page_posted),
                    f.title.as_deref(),
                    f.verified,
                )
                .await?;
            }
            Err(e) => {
                failed += 1;
                let n = channels::failed(db, c.id).await?;
                let wait = rules::backoff_secs(n);
                queue::set_backoff(&mut conn, c.id, now + wait, wait).await?;
                tracing::debug!(channel = %c.handle, failures = n, error = %e, "osint: fetch failed");
            }
        }
    }
    Ok((ok, queued, failed))
}

pub async fn run(db: Arc<Db>, redis: Healing, token: String) {
    let http = crate::layers::http();
    loop {
        let now = crate::now_ts();
        match queue::lock(&mut redis.conn(), "fetch", &token).await {
            Ok(true) => match tick(&db, &redis, &http, now).await {
                Ok((ok, queued, failed)) if ok + failed > 0 => {
                    tracing::info!(fetched = ok, queued, failed, "osint: fetch pass")
                }
                Ok(_) => {}
                Err(e) => tracing::warn!(error = %e, "osint: fetch pass failed"),
            },
            Ok(false) => {}
            Err(e) => tracing::warn!(error = %e, "osint: fetch lock unavailable"),
        }
        tokio::time::sleep(TICK).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn post(id: i64, posted: i64, text: &str, fwd: Option<&str>) -> Post {
        Post {
            id,
            text: text.into(),
            posted,
            views: None,
            forwarded_from: fwd.map(str::to_string),
        }
    }

    #[test]
    fn only_fresh_own_text_posts_that_pass_the_filter_are_kept() {
        let c = Channel {
            id: 1,
            handle: "LastQuake2".into(),
            filter: rules::Filter::from_json(Some(&serde_json::json!({ "minMagnitude": 5 }))),
            posts_per_day: 100.0,
            last_fetch_at: None,
        };
        let now = 1_000_000;
        let ours: HashSet<String> = ["militarysummary".to_string()].into();
        let posts = vec![
            post(1, now - 60, "M5.2 earthquake strikes Chile", None),
            post(2, now - 60, "M4.1 earthquake strikes Chile", None), // filtered
            post(3, now - 90_000, "M6.0 earthquake strikes Japan", None), // older than a day
            post(4, now - 60, "", None),                              // media only
            post(5, now - 60, "M5.5 quake", Some("MilitarySummary")), // forward of ours
            post(6, now - 60, "M5.9 quake", Some("tabzlive")),        // forward of another: kept
        ];
        let kept: Vec<i64> = keep(&c, &posts, &ours, now).iter().map(|p| p.id).collect();
        assert_eq!(kept, vec![1, 6]);
    }
}
