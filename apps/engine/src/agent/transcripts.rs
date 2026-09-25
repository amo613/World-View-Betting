//! The transcript store (spec 0017 AC-11): one row per source and reference, shared
//! by every market on the same event; counting runs on it. A fetch with a new hash
//! restarts the stability clock (`first_seen_sha256_at`), an equal hash keeps it, so a
//! transcript counts only after two equal fetches at least an hour apart (AC-7).
use chrono::NaiveDate;
use serde_json::json;

use super::evidence::{digest, UsedRow};
use crate::db::Db;
use crate::indexer::store::hex;
use crate::sources::transcript::{word_count, Segment};

#[derive(Debug, Clone)]
pub struct Stored {
    pub id: i64,
    pub first_seen: i64,
    pub fetched_at: i64,
    pub sha: [u8; 32],
}

#[allow(clippy::too_many_arguments)]
pub async fn upsert(
    db: &Db,
    scheduled_event_id: Option<i64>,
    source: &str,
    source_ref: &str,
    title: &str,
    event_date: Option<NaiveDate>,
    segments: &[Segment],
    speech_only: bool,
) -> Result<Stored, tokio_postgres::Error> {
    let body = serde_json::to_vec(segments).unwrap_or_default();
    let sha = digest(&body);
    let segs = serde_json::to_value(segments).unwrap_or_else(|_| json!([]));
    let row = db
        .client()
        .query_one(
            "INSERT INTO transcripts (scheduled_event_id, source, source_ref, title, event_date, segments, speech_only, word_count, content_sha256) \
             VALUES ($1, $2::text::transcript_source, $3, $4, $5, $6, $7, $8, $9) \
             ON CONFLICT (source, source_ref) DO UPDATE SET \
               first_seen_sha256_at = CASE WHEN transcripts.content_sha256 = EXCLUDED.content_sha256 THEN transcripts.first_seen_sha256_at ELSE now() END, \
               content_sha256 = EXCLUDED.content_sha256, segments = EXCLUDED.segments, word_count = EXCLUDED.word_count, \
               title = EXCLUDED.title, speech_only = EXCLUDED.speech_only, fetched_at = now(), \
               scheduled_event_id = COALESCE(transcripts.scheduled_event_id, EXCLUDED.scheduled_event_id), \
               event_date = COALESCE(EXCLUDED.event_date, transcripts.event_date) \
             RETURNING id, extract(epoch from first_seen_sha256_at)::bigint, extract(epoch from fetched_at)::bigint",
            &[&scheduled_event_id, &source, &source_ref, &title, &event_date, &segs, &speech_only, &(word_count(segments) as i32), &hex(&sha)],
        )
        .await?;
    Ok(Stored {
        id: row.get(0),
        first_seen: row.get(1),
        fetched_at: row.get(2),
        sha,
    })
}

/// The transcript a proposal counted, as its used evidence row (source kind
/// `transcript`, the transcript's own hash).
pub async fn use_as_evidence(
    db: &Db,
    market_db_id: i64,
    t: &Stored,
    url: &str,
    title: &str,
) -> Result<UsedRow, tokio_postgres::Error> {
    let row = db
        .client()
        .query_one(
            "INSERT INTO evidence (market_id, origin, url, registrable_domain, source_kind, transcript_id, fetched_at, http_status, \
                                   content_sha256, title, review_status) \
             VALUES ($1, 'agent', $2, $3, 'transcript', $4, to_timestamp($5::float8), 200, $6, $7, 'used') RETURNING id",
            &[
                &market_db_id,
                &url,
                &crate::research::fetch::registrable_domain(url::Url::parse(url).ok().and_then(|u| u.host_str().map(str::to_string)).as_deref().unwrap_or("")),
                &t.id,
                &(t.fetched_at as f64),
                &hex(&t.sha),
                &title,
            ],
        )
        .await?;
    Ok(UsedRow {
        id: row.get(0),
        digest: t.sha,
    })
}
