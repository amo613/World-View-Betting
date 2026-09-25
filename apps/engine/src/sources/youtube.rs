//! YouTube captions without a key (`youtube_captions`, spec 0017 AC-12): a port of the
//! engineer's Search-Video `fetchTranscript`. The InnerTube player endpoint is asked
//! with the iOS client (the Android client as the fallback); the manual English track
//! wins over the automatic one; its `json3` events become cues. Client versions are
//! configuration, because they age. Captions carry no speakers, so they count only
//! for a speech only upload (checked by title and duration, AC-7).
use std::time::Duration;

use serde_json::Value;

use super::transcript::Segment;
use crate::feeds::FeedError;

pub const SOURCE: &str = "youtube_captions";
/// The public InnerTube web key (not a secret: every youtube.com page carries it).
const INNERTUBE_KEY: &str = "AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8";

/// One InnerTube client identity.
#[derive(Debug, Clone)]
pub struct Client {
    pub name: &'static str,
    pub version: String,
    pub user_agent: String,
    context: Value,
}

impl Client {
    /// `YOUTUBE_IOS_CLIENT_VERSION` overrides the version (default 20.10.4).
    pub fn ios(version: Option<String>) -> Self {
        let v = version.unwrap_or_else(|| "20.10.4".into());
        Self {
            name: "IOS",
            user_agent: format!(
                "com.google.ios.youtube/{v} (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X)"
            ),
            context: serde_json::json!({ "client": { "clientName": "IOS", "clientVersion": v, "deviceModel": "iPhone16,2", "hl": "en", "gl": "US" } }),
            version: v,
        }
    }

    /// `YOUTUBE_ANDROID_CLIENT_VERSION` overrides the version (default 20.10.38, SDK 34).
    pub fn android(version: Option<String>) -> Self {
        let v = version.unwrap_or_else(|| "20.10.38".into());
        Self {
            name: "ANDROID",
            user_agent: format!("com.google.android.youtube/{v} (Linux; U; Android 14) gzip"),
            context: serde_json::json!({ "client": { "clientName": "ANDROID", "clientVersion": v, "androidSdkVersion": 34, "hl": "en", "gl": "US" } }),
            version: v,
        }
    }
}

/// What the player tells about a video.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Video {
    pub id: String,
    pub title: String,
    pub author: String,
    pub length_secs: u32,
    pub views: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Track {
    pub base_url: String,
    pub language: String,
    pub automatic: bool,
}

/// The player answer: the video and its caption tracks (`Err` when not playable).
pub fn parse_player(player: &Value) -> Result<(Video, Vec<Track>), FeedError> {
    if let Some(st) = player
        .pointer("/playabilityStatus/status")
        .and_then(Value::as_str)
    {
        if st != "OK" {
            return Err(FeedError::NoData);
        }
    }
    let d = player
        .get("videoDetails")
        .ok_or_else(|| FeedError::Parse("no videoDetails".into()))?;
    let s = |k: &str| {
        d.get(k)
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string()
    };
    let n = |k: &str| {
        d.get(k)
            .and_then(|v| v.as_str().and_then(|x| x.parse().ok()).or(v.as_u64()))
            .unwrap_or(0)
    };
    let video = Video {
        id: s("videoId"),
        title: s("title"),
        author: s("author"),
        length_secs: n("lengthSeconds") as u32,
        views: n("viewCount"),
    };
    let tracks = player
        .pointer("/captions/playerCaptionsTracklistRenderer/captionTracks")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(|t| {
                    Some(Track {
                        base_url: t.get("baseUrl")?.as_str()?.to_string(),
                        language: t
                            .get("languageCode")
                            .and_then(Value::as_str)
                            .unwrap_or_default()
                            .to_string(),
                        automatic: t.get("kind").and_then(Value::as_str) == Some("asr"),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    Ok((video, tracks))
}

/// The track to count: a manual English track first, then the automatic English one.
pub fn pick_track(tracks: &[Track]) -> Option<&Track> {
    let score = |t: &Track| u8::from(!t.automatic) * 2 + u8::from(t.language.starts_with("en"));
    tracks
        .iter()
        .filter(|t| t.language.starts_with("en"))
        .max_by_key(|t| score(t))
}

/// `json3` caption events as cues (one segment per event, no speaker).
pub fn parse_json3(body: &str) -> Result<Vec<Segment>, FeedError> {
    let v: Value =
        serde_json::from_str(body).map_err(|e| FeedError::Parse(format!("json3: {e}")))?;
    let events = v
        .get("events")
        .and_then(Value::as_array)
        .ok_or_else(|| FeedError::Parse("json3 without events".into()))?;
    let cues: Vec<Segment> = events
        .iter()
        .filter_map(|e| {
            let segs = e.get("segs")?.as_array()?;
            let text: String = segs
                .iter()
                .filter_map(|s| s.get("utf8").and_then(Value::as_str))
                .collect();
            let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
            (!text.is_empty()).then(|| Segment {
                speaker: None,
                start_secs: (e.get("tStartMs").and_then(Value::as_u64).unwrap_or(0) / 1_000) as u32,
                text,
            })
        })
        .collect();
    if cues.is_empty() {
        return Err(FeedError::NoData);
    }
    Ok(cues)
}

/// A full speech upload, not a news broadcast with anchor talk (AC-7): the title
/// says it is the full speech and it runs at least the speech's length. The agent
/// confirms the choice; this is the code's own gate.
pub fn looks_speech_only(v: &Video, min_secs: u32) -> bool {
    let t = v.title.to_lowercase();
    (t.contains("full speech") || t.contains("full remarks") || t.contains("full address"))
        && v.length_secs >= min_secs
}

pub struct Captions {
    http: reqwest::Client,
    ios: Client,
    android: Client,
}

impl Captions {
    pub fn new(ios_version: Option<String>, android_version: Option<String>) -> Self {
        Self {
            http: reqwest::Client::builder()
                .timeout(Duration::from_secs(15))
                .build()
                .expect("reqwest client"),
            ios: Client::ios(ios_version),
            android: Client::android(android_version),
        }
    }

    async fn player(&self, id: &str, c: &Client) -> Result<Value, FeedError> {
        let resp = self
            .http
            .post(format!(
                "https://www.youtube.com/youtubei/v1/player?key={INNERTUBE_KEY}"
            ))
            .header("user-agent", &c.user_agent)
            .header("accept-language", "en-US,en")
            .json(&serde_json::json!({ "videoId": id, "context": c.context }))
            .send()
            .await
            .map_err(|e| FeedError::Http(e.to_string()))?;
        if !resp.status().is_success() {
            return Err(FeedError::Http(format!(
                "InnerTube {} answered {}",
                c.name,
                resp.status()
            )));
        }
        resp.json()
            .await
            .map_err(|e| FeedError::Parse(e.to_string()))
    }

    /// A video's details (the view count of `attention` markets).
    pub async fn video(&self, id: &str) -> Result<Video, FeedError> {
        let mut last = FeedError::NoData;
        for c in [&self.ios, &self.android] {
            match self.player(id, c).await.and_then(|p| parse_player(&p)) {
                Ok((video, _)) => return Ok(video),
                Err(e) => last = e,
            }
        }
        Err(last)
    }

    /// The video and its caption cues: the iOS client first, the Android client when
    /// iOS yields no track.
    pub async fn fetch(&self, id: &str) -> Result<(Video, Vec<Segment>, String), FeedError> {
        let mut last = FeedError::NoData;
        for c in [&self.ios, &self.android] {
            let parsed = match self.player(id, c).await.and_then(|p| parse_player(&p)) {
                Ok(p) => p,
                Err(e) => {
                    last = e;
                    continue;
                }
            };
            let (video, tracks) = parsed;
            let Some(track) = pick_track(&tracks) else {
                last = FeedError::NoData;
                continue;
            };
            let body = self
                .http
                .get(format!("{}&fmt=json3", track.base_url))
                .header("user-agent", &c.user_agent)
                .send()
                .await
                .map_err(|e| FeedError::Http(e.to_string()))?
                .text()
                .await
                .map_err(|e| FeedError::Http(e.to_string()))?;
            return Ok((video, parse_json3(&body)?, body));
        }
        Err(last)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sources::transcript::{count_in, UN_2026_COUNTS};

    const JSON3: &str =
        include_str!("../../../../tests/fixtures/youtube_captions/2MjiYpFSCMA.json3");
    const PLAYER: &str =
        include_str!("../../../../tests/fixtures/youtube_captions/2MjiYpFSCMA.player.json");

    #[test]
    fn the_rsbn_upload_is_a_speech_only_video_with_an_english_track() {
        let (video, tracks) = parse_player(&serde_json::from_str(PLAYER).unwrap()).unwrap();
        assert_eq!(video.id, "2MjiYpFSCMA");
        assert_eq!(video.author, "Right Side Broadcasting Network");
        assert_eq!(video.length_secs, 2_262);
        assert!(looks_speech_only(&video, 1_800));
        let t = pick_track(&tracks).unwrap();
        assert_eq!((t.language.as_str(), t.automatic), ("en", true));
        let manual = Track {
            base_url: "m".into(),
            language: "en".into(),
            automatic: false,
        };
        let both = [tracks[0].clone(), manual.clone()];
        assert_eq!(pick_track(&both), Some(&manual));
    }

    #[test]
    fn the_captions_count_exactly_like_factbase() {
        let cues = parse_json3(JSON3).unwrap();
        assert!(cues.len() > 100);
        for (word, n) in UN_2026_COUNTS {
            assert_eq!(count_in(&cues, None, word), n, "{word}");
        }
    }

    #[test]
    fn a_news_broadcast_is_not_speech_only_and_bad_answers_fail() {
        let news = Video {
            id: "x".into(),
            title: "Trump speaks at the UN | NBC News".into(),
            author: "NBC".into(),
            length_secs: 4_000,
            views: 0,
        };
        assert!(!looks_speech_only(&news, 1_800));
        assert!(parse_json3("{\"events\":[]}").is_err());
        assert!(parse_player(
            &serde_json::json!({ "playabilityStatus": { "status": "LOGIN_REQUIRED" } })
        )
        .is_err());
    }
}
