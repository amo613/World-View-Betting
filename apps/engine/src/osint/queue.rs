//! The Redis side of the OSINT pipeline (spec 0021, short lived state): per channel
//! cursors, the queue of raw posts waiting for the analyst with its in flight list, the
//! fetch backoff, the forward counts discovery reads, and the single flight locks that
//! keep a second engine instance (a Railway deploy overlap) from running a loop twice.
use redis::aio::ConnectionManager;
use redis::AsyncCommands;
use serde::{Deserialize, Serialize};

pub const QUEUE: &str = "osint:queue";
pub const PROCESSING: &str = "osint:processing";
/// Forward counts are kept this long (AC-17: forwards in the last 30 days).
pub const FORWARD_TTL_SECS: i64 = 30 * 86_400;
/// A lock outlives a stalled loop by this much at most.
pub const LOCK_SECS: u64 = 300;

/// One raw post waiting for the analyst.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Queued {
    pub channel_id: i64,
    pub tg_post_id: i64,
    pub posted_at: i64,
    pub text: String,
    pub views: Option<i64>,
    pub forwarded_from: Option<String>,
    pub enqueued_at: i64,
    /// 0 on the first try, 1 once a failed call returned it to the queue (AC-22).
    #[serde(default)]
    pub retried: u8,
}

pub fn cursor_key(channel_id: i64) -> String {
    format!("osint:cursor:{channel_id}")
}

pub fn backoff_key(channel_id: i64) -> String {
    format!("osint:backoff:{channel_id}")
}

pub fn forward_key(handle: &str) -> String {
    format!("osint:fwd:{}", handle.to_lowercase())
}

/// Take a single flight lock for `name`; true when this instance holds it now.
pub async fn lock(
    conn: &mut ConnectionManager,
    name: &str,
    token: &str,
) -> redis::RedisResult<bool> {
    let got: Option<String> = redis::cmd("SET")
        .arg(format!("osint:lock:{name}"))
        .arg(token)
        .arg("NX")
        .arg("EX")
        .arg(LOCK_SECS)
        .query_async(conn)
        .await?;
    if got.is_some() {
        return Ok(true);
    }
    // Ours already (the previous pass of this instance): extend it.
    let holder: Option<String> = conn.get(format!("osint:lock:{name}")).await?;
    if holder.as_deref() == Some(token) {
        let _: bool = conn
            .expire(format!("osint:lock:{name}"), LOCK_SECS as i64)
            .await?;
        return Ok(true);
    }
    Ok(false)
}

pub async fn cursor(
    conn: &mut ConnectionManager,
    channel_id: i64,
) -> redis::RedisResult<Option<i64>> {
    conn.get(cursor_key(channel_id)).await
}

pub async fn backoff_until(
    conn: &mut ConnectionManager,
    channel_id: i64,
) -> redis::RedisResult<Option<i64>> {
    conn.get(backoff_key(channel_id)).await
}

pub async fn set_backoff(
    conn: &mut ConnectionManager,
    channel_id: i64,
    until: i64,
    secs: i64,
) -> redis::RedisResult<()> {
    conn.set_ex(backoff_key(channel_id), until, secs.max(1) as u64)
        .await
}

pub async fn clear_backoff(
    conn: &mut ConnectionManager,
    channel_id: i64,
) -> redis::RedisResult<()> {
    conn.del(backoff_key(channel_id)).await
}

/// Queue the new posts and move the cursor in one transaction, so a crash between the
/// two can never queue a post twice or skip one (AC-2).
pub async fn push_and_advance(
    conn: &mut ConnectionManager,
    channel_id: i64,
    posts: &[Queued],
    cursor: i64,
) -> redis::RedisResult<()> {
    let mut pipe = redis::pipe();
    pipe.atomic();
    let items: Vec<String> = posts
        .iter()
        .filter_map(|p| serde_json::to_string(p).ok())
        .collect();
    if !items.is_empty() {
        pipe.rpush(QUEUE, items).ignore();
    }
    pipe.set(cursor_key(channel_id), cursor).ignore();
    pipe.query_async(conn).await
}

/// Count a forward from a channel we do not follow (discovery reads these).
pub async fn count_forward(
    conn: &mut ConnectionManager,
    handle: &str,
    by_channel: i64,
) -> redis::RedisResult<()> {
    let key = forward_key(handle);
    let mut pipe = redis::pipe();
    pipe.hincr(&key, by_channel, 1)
        .ignore()
        .expire(&key, FORWARD_TTL_SECS)
        .ignore();
    pipe.query_async(conn).await
}

/// Move up to `n` queued posts into the in flight list (crash safe: nothing is lost
/// until `done` removes them).
pub async fn take(
    conn: &mut ConnectionManager,
    n: usize,
) -> redis::RedisResult<Vec<(String, Queued)>> {
    let mut out = Vec::new();
    for _ in 0..n {
        let raw: Option<String> = redis::cmd("LMOVE")
            .arg(QUEUE)
            .arg(PROCESSING)
            .arg("LEFT")
            .arg("RIGHT")
            .query_async(conn)
            .await?;
        let Some(raw) = raw else { break };
        match serde_json::from_str::<Queued>(&raw) {
            Ok(q) => out.push((raw, q)),
            Err(_) => {
                let _: i64 = conn.lrem(PROCESSING, 1, &raw).await?;
            }
        }
    }
    Ok(out)
}

/// Drop finished (or expired) posts from the in flight list.
pub async fn done(conn: &mut ConnectionManager, raws: &[String]) -> redis::RedisResult<()> {
    let mut pipe = redis::pipe();
    for r in raws {
        pipe.lrem(PROCESSING, 1, r).ignore();
    }
    pipe.query_async(conn).await
}

/// Return posts from the in flight list to the queue, marked as retried; a post that
/// was already retried is dropped instead (AC-22: retried once, then requeued once).
pub async fn give_back(
    conn: &mut ConnectionManager,
    items: &[(String, Queued)],
) -> redis::RedisResult<usize> {
    let mut pipe = redis::pipe();
    pipe.atomic();
    let mut back = 0;
    for (raw, q) in items {
        pipe.lrem(PROCESSING, 1, raw).ignore();
        if q.retried == 0 {
            let mut again = q.clone();
            again.retried = 1;
            if let Ok(s) = serde_json::to_string(&again) {
                pipe.rpush(QUEUE, s).ignore();
                back += 1;
            }
        }
    }
    pipe.query_async::<()>(conn).await?;
    Ok(back)
}

/// Crash recovery: posts left in flight by a stopped instance go back to the queue
/// after `stale_secs`.
pub async fn recover(
    conn: &mut ConnectionManager,
    now: i64,
    stale_secs: i64,
) -> redis::RedisResult<usize> {
    let raws: Vec<String> = conn.lrange(PROCESSING, 0, -1).await?;
    let stale: Vec<(String, Queued)> = raws
        .into_iter()
        .filter_map(|r| serde_json::from_str::<Queued>(&r).ok().map(|q| (r, q)))
        .filter(|(_, q)| now - q.enqueued_at > stale_secs)
        .collect();
    if stale.is_empty() {
        return Ok(0);
    }
    let mut pipe = redis::pipe();
    pipe.atomic();
    for (raw, _) in &stale {
        pipe.lrem(PROCESSING, 1, raw)
            .ignore()
            .rpush(QUEUE, raw)
            .ignore();
    }
    pipe.query_async::<()>(conn).await?;
    Ok(stale.len())
}

/// The whole queue (for the raw fallback of AC-18) without taking anything.
pub async fn peek(conn: &mut ConnectionManager) -> redis::RedisResult<Vec<Queued>> {
    let raws: Vec<String> = conn.lrange(QUEUE, 0, -1).await?;
    Ok(raws
        .iter()
        .filter_map(|r| serde_json::from_str(r).ok())
        .collect())
}

/// How many posts wait, and when the oldest was queued.
pub async fn waiting(conn: &mut ConnectionManager) -> redis::RedisResult<(usize, Option<i64>)> {
    let len: usize = conn.llen(QUEUE).await?;
    let first: Option<String> = conn.lindex(QUEUE, 0).await?;
    let oldest = first
        .and_then(|r| serde_json::from_str::<Queued>(&r).ok())
        .map(|q| q.enqueued_at);
    Ok((len, oldest))
}

/// Every forward count: (forwarded handle, our channel id, count).
pub async fn forwards(conn: &mut ConnectionManager) -> redis::RedisResult<Vec<(String, i64, i64)>> {
    let mut keys: Vec<String> = Vec::new();
    let mut cursor: u64 = 0;
    loop {
        let (next, batch): (u64, Vec<String>) = redis::cmd("SCAN")
            .arg(cursor)
            .arg("MATCH")
            .arg("osint:fwd:*")
            .arg("COUNT")
            .arg(500)
            .query_async(conn)
            .await?;
        keys.extend(batch);
        if next == 0 {
            break;
        }
        cursor = next;
    }
    keys.sort();
    keys.dedup();
    let mut out = Vec::new();
    for k in keys {
        let h: std::collections::HashMap<i64, i64> = conn.hgetall(&k).await?;
        let handle = k.trim_start_matches("osint:fwd:").to_string();
        out.extend(h.into_iter().map(|(ch, n)| (handle.clone(), ch, n)));
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_queued_post_round_trips_and_an_old_one_without_retried_reads_as_first_try() {
        let q = Queued {
            channel_id: 3,
            tg_post_id: 15241,
            posted_at: 1_790_348_231,
            text: "Fed cuts".into(),
            views: Some(82_300),
            forwarded_from: None,
            enqueued_at: 1_790_348_300,
            retried: 0,
        };
        let s = serde_json::to_string(&q).unwrap();
        assert_eq!(serde_json::from_str::<Queued>(&s).unwrap(), q);
        let legacy = r#"{"channel_id":1,"tg_post_id":2,"posted_at":3,"text":"t","views":null,"forwarded_from":null,"enqueued_at":4}"#;
        assert_eq!(serde_json::from_str::<Queued>(legacy).unwrap().retried, 0);
        assert_eq!(forward_key("TabzLive"), "osint:fwd:tabzlive");
    }
}
