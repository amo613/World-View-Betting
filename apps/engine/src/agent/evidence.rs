//! Evidence (spec 0017 AC-10): what a proposal rests on. Every row stores its source,
//! fetch time, HTTP status, the sha256 of its content and a gzip copy of it. The
//! bundle hash that goes on chain is sha256 over the raw 32 byte content digests of
//! the rows a proposal used, deduplicated and sorted ascending.
use std::io::Write as _;

use flate2::write::GzEncoder;
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::db::Db;
use crate::indexer::store::hex;
use crate::sources::truth_social::{Post, PostKind};

/// sha256 of a content copy.
pub fn digest(content: &[u8]) -> [u8; 32] {
    Sha256::digest(content).into()
}

/// The bundle hash over the used rows' digests: deduplicated, sorted ascending, joined.
pub fn bundle_hash(digests: &[[u8; 32]]) -> [u8; 32] {
    let mut d = digests.to_vec();
    d.sort_unstable();
    d.dedup();
    let mut h = Sha256::new();
    for x in &d {
        h.update(x);
    }
    h.finalize().into()
}

pub fn from_hex32(s: &str) -> Option<[u8; 32]> {
    if s.len() != 64 {
        return None;
    }
    let mut out = [0u8; 32];
    for (i, b) in out.iter_mut().enumerate() {
        *b = u8::from_str_radix(&s[2 * i..2 * i + 2], 16).ok()?;
    }
    Some(out)
}

fn gzip(bytes: &[u8]) -> Vec<u8> {
    let mut e = GzEncoder::new(Vec::new(), flate2::Compression::default());
    // Writing into a Vec cannot fail.
    let _ = e.write_all(bytes);
    e.finish().unwrap_or_default()
}

fn excerpt(text: &str, max: usize) -> String {
    let t = text.trim();
    match t.char_indices().nth(max) {
        Some((i, _)) => format!("{}...", &t[..i]),
        None => t.to_string(),
    }
}

/// A row the proposal used: its id and its content digest.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UsedRow {
    pub id: i64,
    pub digest: [u8; 32],
}

/// Store a seen post as evidence of its market, once per post id (a later poll of the
/// same post changes nothing, and a post deleted later keeps its row, AC-8). A reply
/// is stored rejected, so the record shows why it did not count. True when new.
pub async fn store_post(
    db: &Db,
    market_db_id: i64,
    post: &Post,
) -> Result<bool, tokio_postgres::Error> {
    let content = post.raw.as_bytes();
    let (status, note) = match post.kind {
        PostKind::Reply => ("rejected", Some("a reply does not count (spec 0017 AC-8)")),
        _ => ("checked", None),
    };
    let n = db
        .client()
        .execute(
            "INSERT INTO evidence (market_id, origin, url, registrable_domain, source_kind, fetched_at, http_status, content_sha256, \
                                   content_gz, title, event_date_detected, excerpt, review_status, review_note, external_ref, event_at) \
             VALUES ($1, 'feed', $2, 'trumpstruth.org', 'feed_snapshot', now(), 200, $3, $4, $5, to_timestamp($6::float8)::date, $7, \
                     $8::text::evidence_review_status, $9, $10, to_timestamp($6::float8)) \
             ON CONFLICT (market_id, external_ref) WHERE external_ref IS NOT NULL DO NOTHING",
            &[
                &market_db_id,
                &post.url,
                &hex(&digest(content)),
                &gzip(content),
                &format!("{} post {}", post.kind.label(), post.id),
                &(post.published_at as f64),
                &excerpt(&post.text, 280),
                &status,
                &note,
                &post.id,
            ],
        )
        .await?;
    Ok(n == 1)
}

/// The posts of a market that count inside `[start, end)`, each id once (AC-8).
pub async fn count_posts(
    db: &Db,
    market_db_id: i64,
    start: i64,
    end: i64,
) -> Result<i64, tokio_postgres::Error> {
    let row = db
        .client()
        .query_one(
            "SELECT count(DISTINCT external_ref) FROM evidence \
             WHERE market_id = $1 AND origin = 'feed' AND review_status IN ('checked', 'used') \
               AND event_at >= to_timestamp($2::float8) AND event_at < to_timestamp($3::float8)",
            &[&market_db_id, &(start as f64), &(end as f64)],
        )
        .await?;
    Ok(row.get(0))
}

/// Mark the counted posts of the window as used by the proposal and return them.
pub async fn use_posts(
    db: &Db,
    market_db_id: i64,
    start: i64,
    end: i64,
) -> Result<Vec<UsedRow>, tokio_postgres::Error> {
    let rows = db
        .client()
        .query(
            "UPDATE evidence SET review_status = 'used' \
             WHERE market_id = $1 AND origin = 'feed' AND review_status IN ('checked', 'used') \
               AND event_at >= to_timestamp($2::float8) AND event_at < to_timestamp($3::float8) \
             RETURNING id, content_sha256",
            &[&market_db_id, &(start as f64), &(end as f64)],
        )
        .await?;
    Ok(rows
        .iter()
        .filter_map(|r| {
            let digest = from_hex32(&r.get::<_, String>(1))?;
            Some(UsedRow {
                id: r.get(0),
                digest,
            })
        })
        .collect())
}

/// A data reading as its own used evidence row (an `api_response` snapshot of the
/// source, the query, the value and when it was observed).
pub async fn store_reading(
    db: &Db,
    market_db_id: i64,
    source: &str,
    snapshot: &Value,
    observed_at: i64,
) -> Result<UsedRow, tokio_postgres::Error> {
    let content = serde_json::to_vec(snapshot).unwrap_or_default();
    let d = digest(&content);
    let row = db
        .client()
        .query_one(
            "INSERT INTO evidence (market_id, origin, url, source_kind, fetched_at, http_status, content_sha256, content_gz, title, \
                                   event_date_detected, excerpt, review_status, event_at) \
             VALUES ($1, 'feed', $2, 'api_response', now(), 200, $3, $4, $5, to_timestamp($6::float8)::date, $7, 'used', to_timestamp($6::float8)) \
             RETURNING id",
            &[
                &market_db_id,
                &format!("feed:{source}"),
                &hex(&d),
                &gzip(&content),
                &format!("{source} reading"),
                &(observed_at as f64),
                &excerpt(&snapshot.to_string(), 280),
            ],
        )
        .await?;
    Ok(UsedRow {
        id: row.get(0),
        digest: d,
    })
}

/// The admin's proposal note as its own used evidence row (origin `admin`, AC-23).
pub async fn store_admin_note(
    db: &Db,
    market_db_id: i64,
    note: &Value,
) -> Result<UsedRow, tokio_postgres::Error> {
    let content = serde_json::to_vec(note).unwrap_or_default();
    let d = digest(&content);
    let row = db
        .client()
        .query_one(
            "INSERT INTO evidence (market_id, origin, source_kind, fetched_at, content_sha256, content_gz, title, excerpt, review_status, event_at) \
             VALUES ($1, 'admin', 'api_response', now(), $2, $3, 'admin proposal note', $4, 'used', now()) RETURNING id",
            &[&market_db_id, &hex(&d), &gzip(&content), &excerpt(note.get("note").and_then(Value::as_str).unwrap_or(""), 280)],
        )
        .await?;
    Ok(UsedRow {
        id: row.get(0),
        digest: d,
    })
}

/// Link the used rows to the mirrored proposal.
pub async fn link_to_proposal(
    db: &Db,
    proposal_id: i64,
    ids: &[i64],
) -> Result<(), tokio_postgres::Error> {
    db.client()
        .execute(
            "UPDATE evidence SET proposal_id = $1 WHERE id = ANY($2)",
            &[&proposal_id, &ids],
        )
        .await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_bundle_hash_ignores_order_and_duplicates() {
        let a = digest(b"post a");
        let b = digest(b"post b");
        let one = bundle_hash(&[a, b]);
        assert_eq!(one, bundle_hash(&[b, a, b]));
        // It is sha256 over the sorted raw digests.
        let (lo, hi) = if a < b { (a, b) } else { (b, a) };
        let mut joined = lo.to_vec();
        joined.extend_from_slice(&hi);
        assert_eq!(one, digest(&joined));
        assert_ne!(one, bundle_hash(&[a]));
    }

    #[test]
    fn hex_round_trips_and_rejects_bad_input() {
        let d = digest(b"x");
        assert_eq!(from_hex32(&hex(&d)), Some(d));
        assert_eq!(from_hex32("ab"), None);
        assert_eq!(from_hex32(&"zz".repeat(32)), None);
    }

    #[test]
    fn excerpts_stop_at_a_character_boundary() {
        assert_eq!(excerpt("  short ", 280), "short");
        assert_eq!(excerpt("Türkiye und Bangladesch", 3), "Tür...");
    }

    #[test]
    fn gzip_copies_decompress_to_the_content() {
        use std::io::Read as _;
        let z = gzip(b"<item>post</item>");
        let mut out = String::new();
        flate2::read::GzDecoder::new(&z[..])
            .read_to_string(&mut out)
            .unwrap();
        assert_eq!(out, "<item>post</item>");
    }
}
