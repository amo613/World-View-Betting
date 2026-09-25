//! When a mention market may propose (spec 0017 AC-7, AC-11), pure:
//! - a transcript counts only when two fetches at least an hour apart gave the same
//!   `content_sha256` (transcripts get corrected after they first appear);
//! - Factbase (speaker segmented) first, YouTube captions of a speech only upload
//!   second: the same outcome on both proposes, different outcomes escalate;
//! - no speech only upload 6 hours after the event: Factbase alone counts; Factbase
//!   still missing at half the grace: YouTube alone counts.

use chrono::{Datelike, NaiveDate};
use serde_json::{json, Value};

use super::store::OptimisticMarket;
use super::{transcripts, Finding};
use crate::db::Db;
use crate::research::search::{Freshness, Hit};
use crate::research::Research;
use crate::sources::transcript::count_in;
use crate::sources::{factbase, youtube};

/// A transcript is stable once its current hash has held for an hour of fetches.
pub const STABLE_SECS: i64 = 3_600;
/// How long after the event a speech only upload may still appear.
pub const YOUTUBE_WAIT_SECS: i64 = 6 * 3_600;

pub fn stable(first_seen_sha256_at: i64, fetched_at: i64) -> bool {
    fetched_at - first_seen_sha256_at >= STABLE_SECS
}

/// One source's count of the market's words, and the outcome it decides.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SourceCount {
    pub value: i64,
    pub outcome: u8,
    pub stable: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Decision {
    /// Propose this value and outcome, resting on these sources.
    Propose {
        value: i64,
        outcome: u8,
        sources: Vec<&'static str>,
    },
    /// The two sources decide different outcomes: no proposal, escalation.
    Disagree { factbase: i64, youtube: i64 },
    /// Not yet; the reason goes into the agent run.
    Wait(&'static str),
}

/// The decision from the counts so far. `event_end` is when the speech ended; the
/// grace starts at `resolve_at` (a mention market's hold is its stable transcript).
pub fn decide(
    factbase: Option<SourceCount>,
    youtube: Option<SourceCount>,
    event_end: i64,
    resolve_at: i64,
    grace: i64,
    now: i64,
) -> Decision {
    let fb = factbase.filter(|c| c.stable);
    let yt = youtube.filter(|c| c.stable);
    match (fb, yt) {
        (Some(f), Some(y)) if f.outcome == y.outcome => Decision::Propose {
            value: f.value,
            outcome: f.outcome,
            sources: vec!["factbase", "youtube_captions"],
        },
        (Some(f), Some(y)) => Decision::Disagree {
            factbase: f.value,
            youtube: y.value,
        },
        (Some(f), None) if now >= event_end + YOUTUBE_WAIT_SECS => Decision::Propose {
            value: f.value,
            outcome: f.outcome,
            sources: vec!["factbase"],
        },
        (Some(_), None) => Decision::Wait("waiting up to 6 hours for a speech only upload"),
        (None, Some(y)) if now >= resolve_at + grace / 2 => Decision::Propose {
            value: y.value,
            outcome: y.outcome,
            sources: vec!["youtube_captions"],
        },
        (None, Some(_)) => {
            Decision::Wait("waiting for the Factbase transcript until half the grace")
        }
        (None, None) if factbase.is_some() || youtube.is_some() => {
            Decision::Wait("waiting for a stable transcript (two equal fetches an hour apart)")
        }
        (None, None) => Decision::Wait("no transcript yet"),
    }
}

// ---------------------------------------------------------------------------
// The IO: find, fetch and store both transcripts, count, decide (the agent's
// finding for a `mention_count` market).
// ---------------------------------------------------------------------------

/// A mention market's binding params (template or agent written).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MentionParams {
    pub word: String,
    pub speaker: String,
    pub event_title: String,
    pub event_date: NaiveDate,
    /// When the speech ended (unix seconds); the market's resolve time when unknown.
    pub event_end: i64,
    pub factbase_url: Option<String>,
    pub youtube_id: Option<String>,
    pub scheduled_event_id: Option<i64>,
}

pub fn params_of(v: &Value, resolve_at: i64) -> Option<MentionParams> {
    let s = |k: &str| {
        v.get(k)
            .and_then(Value::as_str)
            .map(str::to_string)
            .filter(|x| !x.is_empty())
    };
    let n = |k: &str| {
        v.get(k)
            .and_then(|x| x.as_i64().or_else(|| x.as_str()?.parse().ok()))
    };
    Some(MentionParams {
        word: s("word")?,
        speaker: s("speaker").unwrap_or_else(|| "Donald Trump".into()),
        event_title: s("event_title")?,
        event_date: NaiveDate::parse_from_str(&s("event_date")?, "%Y-%m-%d").ok()?,
        event_end: n("event_end").unwrap_or(resolve_at),
        factbase_url: s("factbase_url"),
        youtube_id: s("youtube_id"),
        scheduled_event_id: n("scheduled_event_id"),
    })
}

const MONTH_NAMES: [&str; 12] = [
    "january",
    "february",
    "march",
    "april",
    "may",
    "june",
    "july",
    "august",
    "september",
    "october",
    "november",
    "december",
];

/// Factbase slugs end with the event date: "...-september-22-2026".
pub fn slug_date(d: NaiveDate) -> String {
    format!(
        "{}-{}-{}",
        MONTH_NAMES[d.month0() as usize],
        d.day(),
        d.year()
    )
}

/// The Factbase transcript among the hits whose slug carries the event date (the
/// date check against last year's speech of the same name).
pub fn pick_factbase(hits: &[Hit], date: NaiveDate) -> Option<String> {
    let want = slug_date(date);
    hits.iter()
        .map(|h| h.url.as_str())
        .find(|u| u.starts_with(factbase::BASE) && u.trim_end_matches('/').ends_with(&want))
        .map(str::to_string)
}

/// YouTube video ids in the hits (watch links and short links), in order, once each.
pub fn youtube_ids(hits: &[Hit]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for h in hits {
        let Ok(u) = url::Url::parse(&h.url) else {
            continue;
        };
        let id = match u.host_str() {
            Some("www.youtube.com") | Some("youtube.com") | Some("m.youtube.com") => u
                .query_pairs()
                .find(|(k, _)| k == "v")
                .map(|(_, v)| v.to_string()),
            Some("youtu.be") => u
                .path_segments()
                .and_then(|mut p| p.next())
                .map(str::to_string),
            _ => None,
        };
        if let Some(id) = id.filter(|i| i.len() == 11 && !out.contains(i)) {
            out.push(id);
        }
    }
    out
}

/// A speech runs at least ten minutes; shorter uploads are clips.
const MIN_SPEECH_SECS: u32 = 600;

struct Counted {
    count: SourceCount,
    stored: transcripts::Stored,
    url: String,
    title: String,
}

async fn factbase_count(
    db: &Db,
    r: &Research,
    om: &OptimisticMarket,
    p: &MentionParams,
) -> Option<Counted> {
    let url = match &p.factbase_url {
        Some(u) => u.clone(),
        None => {
            let d = p.event_date;
            let q = format!(
                "factbase transcript {} {} {}, {}",
                p.event_title,
                MONTH_NAMES[d.month0() as usize],
                d.day(),
                d.year()
            );
            let hits = r.search.search(&q, Freshness::Any).await.ok()?;
            pick_factbase(&hits, d)?
        }
    };
    let (segments, _) = factbase::fetch(&url).await.ok()?;
    let slug = url
        .trim_end_matches('/')
        .rsplit('/')
        .next()
        .unwrap_or(&url)
        .to_string();
    let stored = transcripts::upsert(
        db,
        p.scheduled_event_id,
        "factbase",
        &slug,
        &p.event_title,
        Some(p.event_date),
        &segments,
        false,
    )
    .await
    .ok()?;
    let value = count_in(&segments, Some(&p.speaker), &p.word) as i64;
    let outcome = om.binding.as_ref()?.outcome_for(value)?;
    Some(Counted {
        count: SourceCount {
            value,
            outcome,
            stable: stable(stored.first_seen, stored.fetched_at),
        },
        stored,
        url,
        title: format!("Factbase transcript: {}", p.event_title),
    })
}

async fn youtube_count(
    db: &Db,
    r: &Research,
    om: &OptimisticMarket,
    p: &MentionParams,
) -> Option<Counted> {
    let ids = match &p.youtube_id {
        Some(id) => vec![id.clone()],
        None => {
            let d = p.event_date;
            let q = format!(
                "\"{}\" full speech {} {} {} site:youtube.com",
                p.event_title,
                MONTH_NAMES[d.month0() as usize],
                d.day(),
                d.year()
            );
            youtube_ids(&r.search.search(&q, Freshness::Any).await.ok()?)
        }
    };
    for id in ids.iter().take(5) {
        let Ok((video, cues, _)) = r.captions.fetch(id).await else {
            continue;
        };
        // Captions carry no speakers: only a full speech upload counts (AC-7).
        if !youtube::looks_speech_only(&video, MIN_SPEECH_SECS) {
            continue;
        }
        let stored = transcripts::upsert(
            db,
            p.scheduled_event_id,
            "youtube",
            id,
            &video.title,
            Some(p.event_date),
            &cues,
            true,
        )
        .await
        .ok()?;
        let value = count_in(&cues, None, &p.word) as i64;
        let outcome = om.binding.as_ref()?.outcome_for(value)?;
        return Some(Counted {
            count: SourceCount {
                value,
                outcome,
                stable: stable(stored.first_seen, stored.fetched_at),
            },
            stored,
            url: format!("https://www.youtube.com/watch?v={id}"),
            title: format!("YouTube captions: {}", video.title),
        });
    }
    None
}

/// The agent's finding for a mention market at `now`.
pub async fn finding(
    db: &Db,
    r: &Research,
    om: &OptimisticMarket,
    resolve_at: i64,
    grace: i64,
    now: i64,
) -> anyhow::Result<Finding> {
    let Some(p) = params_of(&om.params, resolve_at) else {
        return Ok(Finding::NotYet(
            "the mention market's binding lacks its word, event or date".into(),
        ));
    };
    let fb = factbase_count(db, r, om, &p).await;
    let yt = youtube_count(db, r, om, &p).await;
    let counts = json!({
        "word": p.word,
        "factbase": fb.as_ref().map(|c| json!({ "value": c.count.value, "stable": c.count.stable, "url": c.url })),
        "youtube": yt.as_ref().map(|c| json!({ "value": c.count.value, "stable": c.count.stable, "url": c.url })),
    });
    match decide(
        fb.as_ref().map(|c| c.count),
        yt.as_ref().map(|c| c.count),
        p.event_end,
        resolve_at,
        grace,
        now,
    ) {
        Decision::Propose {
            value,
            outcome,
            sources,
        } => {
            let mut used = Vec::new();
            for c in [&fb, &yt].into_iter().flatten() {
                let name = if c.url.contains("youtube.com") {
                    "youtube_captions"
                } else {
                    "factbase"
                };
                if sources.contains(&name) {
                    used.push(
                        transcripts::use_as_evidence(db, om.db_id, &c.stored, &c.url, &c.title)
                            .await?,
                    );
                }
            }
            Ok(Finding::Ready {
                outcome,
                value,
                used,
                counts,
            })
        }
        Decision::Disagree { factbase, youtube } => Ok(Finding::Disagree(format!(
            "the sources disagree: Factbase counts {factbase}, the captions {youtube} ({counts})"
        ))),
        Decision::Wait(why) => Ok(Finding::NotYet(format!("{why} ({counts})"))),
    }
}

#[cfg(test)]
mod io_tests {
    use super::*;

    fn hit(url: &str) -> Hit {
        Hit {
            url: url.into(),
            title: String::new(),
            snippet: String::new(),
            engine: "google".into(),
        }
    }

    #[test]
    fn the_factbase_pick_checks_the_date_in_the_slug() {
        let d = NaiveDate::from_ymd_opt(2026, 9, 22).unwrap();
        let hits = [
            hit("https://rollcall.com/factbase/trump/transcript/donald-trump-speech-80th-united-nations-general-assembly-september-23-2025/"),
            hit("https://www.pbs.org/newshour/politics/x"),
            hit("https://rollcall.com/factbase/trump/transcript/donald-trump-speech-81st-united-nations-general-assembly-september-22-2026/"),
        ];
        assert_eq!(slug_date(d), "september-22-2026");
        assert_eq!(
            pick_factbase(&hits, d).as_deref(),
            Some(hits[2].url.as_str())
        );
        assert_eq!(pick_factbase(&hits[..2], d), None);
    }

    #[test]
    fn youtube_ids_come_from_watch_and_short_links_once() {
        let hits = [
            hit("https://www.youtube.com/watch?v=2MjiYpFSCMA"),
            hit("https://youtu.be/2MjiYpFSCMA"),
            hit("https://www.youtube.com/watch?v=P9isZqz73Ro&t=5"),
            hit("https://www.youtube.com/@rsbn"),
        ];
        assert_eq!(
            youtube_ids(&hits),
            vec!["2MjiYpFSCMA".to_string(), "P9isZqz73Ro".to_string()]
        );
    }

    #[test]
    fn params_need_the_word_the_event_and_its_date() {
        let v = json!({ "word": "iran", "event_title": "UN speech", "event_date": "2026-09-22", "event_end": 5 });
        let p = params_of(&v, 99).unwrap();
        assert_eq!(
            (p.word.as_str(), p.speaker.as_str(), p.event_end),
            ("iran", "Donald Trump", 5)
        );
        assert!(params_of(&json!({ "word": "iran" }), 99).is_none());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const END: i64 = 10_000;
    const RESOLVE: i64 = 10_000;
    const GRACE: i64 = 24 * 3_600;

    fn c(value: i64, outcome: u8) -> Option<SourceCount> {
        Some(SourceCount {
            value,
            outcome,
            stable: true,
        })
    }

    #[test]
    fn stability_needs_the_same_hash_for_an_hour() {
        assert!(!stable(1_000, 1_000 + STABLE_SECS - 1));
        assert!(stable(1_000, 1_000 + STABLE_SECS));
    }

    #[test]
    fn both_sources_agreeing_propose_and_disagreeing_escalate() {
        assert_eq!(
            decide(c(15, 0), c(15, 0), END, RESOLVE, GRACE, END + 60),
            Decision::Propose {
                value: 15,
                outcome: 0,
                sources: vec!["factbase", "youtube_captions"]
            }
        );
        // Different counts with the same outcome still propose (on Factbase's value).
        assert!(matches!(
            decide(c(15, 0), c(14, 0), END, RESOLVE, GRACE, END),
            Decision::Propose { value: 15, .. }
        ));
        assert_eq!(
            decide(c(3, 0), c(2, 1), END, RESOLVE, GRACE, END),
            Decision::Disagree {
                factbase: 3,
                youtube: 2
            }
        );
    }

    #[test]
    fn factbase_alone_after_six_hours_youtube_alone_after_half_the_grace() {
        assert!(matches!(
            decide(
                c(5, 0),
                None,
                END,
                RESOLVE,
                GRACE,
                END + YOUTUBE_WAIT_SECS - 1
            ),
            Decision::Wait(_)
        ));
        assert_eq!(
            decide(c(5, 0), None, END, RESOLVE, GRACE, END + YOUTUBE_WAIT_SECS),
            Decision::Propose {
                value: 5,
                outcome: 0,
                sources: vec!["factbase"]
            }
        );
        assert!(matches!(
            decide(None, c(5, 0), END, RESOLVE, GRACE, RESOLVE + GRACE / 2 - 1),
            Decision::Wait(_)
        ));
        assert_eq!(
            decide(None, c(5, 0), END, RESOLVE, GRACE, RESOLVE + GRACE / 2),
            Decision::Propose {
                value: 5,
                outcome: 0,
                sources: vec!["youtube_captions"]
            }
        );
    }

    #[test]
    fn an_unstable_transcript_is_not_counted() {
        let unstable = Some(SourceCount {
            value: 9,
            outcome: 0,
            stable: false,
        });
        assert!(matches!(
            decide(
                unstable,
                None,
                END,
                RESOLVE,
                GRACE,
                END + YOUTUBE_WAIT_SECS * 2
            ),
            Decision::Wait(_)
        ));
        assert!(
            matches!(decide(unstable, c(9, 0), END, RESOLVE, GRACE, RESOLVE + GRACE), Decision::Propose { sources, .. } if sources == vec!["youtube_captions"])
        );
    }
}
