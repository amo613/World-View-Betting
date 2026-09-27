//! The pure rules of the OSINT pipeline (spec 0021): the fetch tier and backoff, the
//! channel filter, the measured posting rate, trust, the event score and aggregates,
//! and the confirmation matching of hazard layers. No I/O; the loops call these.
use serde_json::Value;

/// Posts older than this are never analyzed, and events older than this are closed to
/// new posts (AC-2, AC-6).
pub const WINDOW_SECS: i64 = 86_400;
/// Failures in a row that pause an active channel (AC-2).
pub const PAUSE_AFTER: i32 = 12;
/// The weight of the admin's prior in pseudo observations (AC-8).
pub const PRIOR_WEIGHT: f64 = 10.0;
/// Confirmation window around an event's first post, and the hazard distance (AC-7).
pub const CONFIRM_WINDOW_SECS: i64 = 6 * 3_600;
pub const CONFIRM_RADIUS_KM: f64 = 300.0;
/// A refuter this trusted (or neutral) may contradict (AC-7).
pub const REFUTER_PRIOR: f64 = 0.7;

/// How often a channel is fetched for its measured rate (AC-2).
pub fn tier_secs(posts_per_day: f64) -> i64 {
    if posts_per_day >= 40.0 {
        180
    } else if posts_per_day >= 5.0 {
        600
    } else {
        3_600
    }
}

/// The wait after `failures` failed fetches in a row: 2, 4, 8 … minutes, at most 60.
pub fn backoff_secs(failures: i32) -> i64 {
    let minutes = 2_i64.saturating_pow(failures.clamp(1, 16) as u32);
    (minutes * 60).min(3_600)
}

/// Whether a channel is due: its tier has passed since the last fetch and no backoff holds it.
pub fn due(
    last_fetch: Option<i64>,
    posts_per_day: f64,
    backoff_until: Option<i64>,
    now: i64,
) -> bool {
    if backoff_until.is_some_and(|b| b > now) {
        return false;
    }
    last_fetch.is_none_or(|t| now - t >= tier_secs(posts_per_day))
}

/// Posts per day measured on one page: the posts minus one over the days between the
/// newest and the oldest (0 with fewer than 2 posts), at most 1,000.
pub fn posts_per_day(posted: &[i64]) -> f64 {
    let (Some(min), Some(max)) = (posted.iter().min(), posted.iter().max()) else {
        return 0.0;
    };
    if posted.len() < 2 {
        return 0.0;
    }
    let days = ((max - min) as f64 / 86_400.0).max(1.0 / 24.0);
    ((posted.len() - 1) as f64 / days).min(1_000.0)
}

/// A channel's filter (AC-3): a least magnitude, words one of which must appear, words
/// none of which may appear.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Filter {
    pub min_magnitude: Option<f64>,
    pub keywords_any: Vec<String>,
    pub keywords_none: Vec<String>,
}

impl Filter {
    pub fn from_json(v: Option<&Value>) -> Self {
        let words = |k: &str| -> Vec<String> {
            v.and_then(|v| v.get(k))
                .and_then(Value::as_array)
                .map(|a| {
                    a.iter()
                        .filter_map(Value::as_str)
                        .map(str::to_lowercase)
                        .collect()
                })
                .unwrap_or_default()
        };
        Self {
            min_magnitude: v
                .and_then(|v| v.get("minMagnitude"))
                .and_then(Value::as_f64),
            keywords_any: words("keywordsAny"),
            keywords_none: words("keywordsNone"),
        }
    }

    pub fn passes(&self, text: &str) -> bool {
        let t = text.to_lowercase();
        if let Some(min) = self.min_magnitude {
            if !magnitude(&t).is_some_and(|m| m >= min) {
                return false;
            }
        }
        (self.keywords_any.is_empty() || self.keywords_any.iter().any(|k| t.contains(k.as_str())))
            && !self.keywords_none.iter().any(|k| t.contains(k.as_str()))
    }
}

/// The quake magnitude a bulletin states (`M5.1`, `M 5.1`, `Mw 5.1`, `magnitude 5.1`,
/// `5.1 magnitude`), from lower case text.
pub fn magnitude(t: &str) -> Option<f64> {
    let num = |s: &str| -> Option<f64> {
        let n: String = s
            .chars()
            .take_while(|c| c.is_ascii_digit() || *c == '.')
            .collect();
        n.parse().ok().filter(|m: &f64| (0.0..10.0).contains(m))
    };
    for marker in ["magnitude ", "mw ", "mw", "ml ", "ml", "m ", "m"] {
        for (i, _) in t.match_indices(marker) {
            let before_ok = i == 0 || !t.as_bytes()[i - 1].is_ascii_alphanumeric();
            if before_ok {
                if let Some(m) = num(&t[i + marker.len()..]) {
                    return Some(m);
                }
            }
        }
    }
    let words: Vec<&str> = t.split_whitespace().collect();
    words
        .windows(2)
        .find(|w| w[1].starts_with("magnitude"))
        .and_then(|w| num(w[0]))
}

/// Learned trust (AC-8): the prior counts as `PRIOR_WEIGHT` observations.
pub fn trust(prior: f64, confirmed: i32, contradicted: i32) -> f64 {
    let (c, x) = (confirmed.max(0) as f64, contradicted.max(0) as f64);
    (prior * PRIOR_WEIGHT + c) / (PRIOR_WEIGHT + c + x)
}

/// An event's lifecycle status.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Status {
    Claim,
    Confirmed,
    Contradicted,
}

impl Status {
    pub fn parse(s: &str) -> Self {
        match s {
            "confirmed" => Self::Confirmed,
            "contradicted" => Self::Contradicted,
            _ => Self::Claim,
        }
    }
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Claim => "claim",
            Self::Confirmed => "confirmed",
            Self::Contradicted => "contradicted",
        }
    }
}

/// The event score (spec 0021 *Scoring*), from the highest trust among its channels.
pub fn score(status: Status, disputed: bool, top_trust: f64) -> f64 {
    let base = match status {
        Status::Confirmed => 0.6 + 0.4 * top_trust,
        Status::Claim => 0.6 * top_trust,
        Status::Contradicted => 0.1 * top_trust,
    };
    (base - if disputed { 0.1 } else { 0.0 }).clamp(0.0, 1.0)
}

/// One attached post, as the aggregates see it.
#[derive(Debug, Clone, PartialEq)]
pub struct PostFacts {
    pub channel_id: i64,
    pub camp: String,
    pub trust: f64,
    pub stance: String,
    pub forwarded: bool,
    pub importance: f64,
    pub precision: u8, // 2 place, 1 country, 0 none
    pub lat: Option<f64>,
    pub lon: Option<f64>,
    pub place: Option<String>,
    pub country: Option<String>,
    pub posted: i64,
}

impl PostFacts {
    /// A supporting post: it asserts, from a channel we follow, and is not a forward.
    pub fn supports(&self) -> bool {
        self.stance == "asserts" && !self.forwarded
    }
}

/// Where an event is, taken from one of its posts.
#[derive(Debug, Clone, PartialEq)]
pub struct Location {
    pub place: Option<String>,
    pub country: Option<String>,
    pub lat: Option<f64>,
    pub lon: Option<f64>,
    /// 2 place, 1 country, 0 none.
    pub precision: u8,
}

/// An event's aggregates (spec 0021 *Aggregates*).
#[derive(Debug, Clone, PartialEq)]
pub struct Aggregates {
    pub camps: Vec<String>,
    pub channel_count: i32,
    pub importance: f64,
    pub top_trust: f64,
    pub location: Option<Location>,
    pub first_post: i64,
    pub last_post: i64,
}

pub fn aggregates(posts: &[PostFacts]) -> Option<Aggregates> {
    let first_post = posts.iter().map(|p| p.posted).min()?;
    let last_post = posts.iter().map(|p| p.posted).max()?;
    let support: Vec<&PostFacts> = posts.iter().filter(|p| p.supports()).collect();
    let basis: Vec<&PostFacts> = if support.is_empty() {
        posts.iter().collect()
    } else {
        support.clone()
    };
    let mut camps: Vec<String> = support.iter().map(|p| p.camp.clone()).collect();
    camps.sort();
    camps.dedup();
    let mut channels: Vec<i64> = support.iter().map(|p| p.channel_id).collect();
    channels.sort_unstable();
    channels.dedup();
    let importance = basis
        .iter()
        .map(|p| p.importance * (0.5 + 0.5 * p.trust))
        .fold(0.0, f64::max);
    let top_trust = basis.iter().map(|p| p.trust).fold(0.0, f64::max);
    let location = basis
        .iter()
        .filter(|p| p.precision > 0)
        .max_by(|a, b| {
            a.precision
                .cmp(&b.precision)
                .then(a.trust.total_cmp(&b.trust))
                .then(b.posted.cmp(&a.posted))
        })
        .map(|p| Location {
            place: p.place.clone(),
            country: p.country.clone(),
            lat: p.lat,
            lon: p.lon,
            precision: p.precision,
        });
    Some(Aggregates {
        camps,
        channel_count: channels.len() as i32,
        importance,
        top_trust,
        location,
        first_post,
        last_post,
    })
}

/// The hazard and sanctions layers that may confirm an event of this type (AC-7).
/// `conflict` and `fires` never confirm.
pub fn confirming_layers(event_type: &str) -> &'static [&'static str] {
    match event_type {
        "quake" | "earthquake" => &["quakes"],
        "volcano" | "eruption" => &["volcanoes"],
        "storm" | "cyclone" | "hurricane" | "typhoon" => &["storms", "cyclones"],
        "flood" | "landslide" | "wildfire" | "drought" => &["disasters"],
        "sanction" | "sanctions" => &["sanctions"],
        _ => &[],
    }
}

/// Great circle distance in kilometres.
pub fn distance_km(lat1: f64, lon1: f64, lat2: f64, lon2: f64) -> f64 {
    let (p1, p2) = (lat1.to_radians(), lat2.to_radians());
    let dp = (lat2 - lat1).to_radians();
    let dl = (lon2 - lon1).to_radians();
    let a = (dp / 2.0).sin().powi(2) + p1.cos() * p2.cos() * (dl / 2.0).sin().powi(2);
    6_371.0 * 2.0 * a.sqrt().asin()
}

/// Whether a refuting channel may contradict (a neutral camp or a high prior); else its
/// refutation only marks the event disputed (AC-7).
pub fn qualifies_as_refuter(camp: &str, trust_prior: f64) -> bool {
    camp == "neutral" || trust_prior >= REFUTER_PRIOR
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn busy_channels_are_fetched_often_and_failures_back_off() {
        assert_eq!(
            (tier_secs(74.0), tier_secs(10.0), tier_secs(0.1)),
            (180, 600, 3_600)
        );
        assert_eq!(
            (
                backoff_secs(1),
                backoff_secs(2),
                backoff_secs(3),
                backoff_secs(9)
            ),
            (120, 240, 480, 3_600)
        );
        assert!(due(None, 0.0, None, 1_000));
        assert!(!due(Some(900), 74.0, None, 1_000));
        assert!(due(Some(800), 74.0, None, 1_000));
        assert!(!due(Some(0), 74.0, Some(2_000), 1_000));
    }

    #[test]
    fn the_rate_is_measured_on_the_page() {
        assert_eq!(posts_per_day(&[]), 0.0);
        assert_eq!(posts_per_day(&[5]), 0.0);
        // 21 posts over 2 days: 10 a day.
        let p: Vec<i64> = (0..21).map(|i| i * 8_640).collect();
        assert!((posts_per_day(&p) - 10.0).abs() < 1e-9);
    }

    #[test]
    fn the_filter_drops_small_quakes_and_unwanted_words() {
        let f = Filter::from_json(Some(&json!({ "minMagnitude": 5 })));
        assert!(f.passes("M5.4 earthquake strikes 20 km W of Tonga"));
        assert!(f.passes("Magnitude 6.1 quake near Sumatra"));
        assert!(!f.passes("M4.6 earthquake strikes near Crete"));
        assert!(!f.passes("Aftershock felt, no data yet"));
        let k = Filter::from_json(Some(
            &json!({ "keywordsAny": ["Hormuz"], "keywordsNone": ["advert"] }),
        ));
        assert!(k.passes("Tanker seized in the Strait of Hormuz"));
        assert!(!k.passes("Hormuz advert"));
        assert!(Filter::from_json(None).passes("anything"));
        assert_eq!(magnitude("a 5.8 magnitude quake"), Some(5.8));
    }

    #[test]
    fn trust_starts_at_the_prior_and_learns_from_the_record() {
        assert!((trust(0.3, 0, 0) - 0.3).abs() < 1e-12);
        assert!((trust(0.3, 10, 0) - 0.65).abs() < 1e-12);
        assert!((trust(0.8, 0, 10) - 0.4).abs() < 1e-12);
    }

    #[test]
    fn the_score_follows_status_dispute_and_trust() {
        assert!((score(Status::Confirmed, false, 0.5) - 0.8).abs() < 1e-12);
        assert!((score(Status::Claim, false, 0.5) - 0.3).abs() < 1e-12);
        assert!((score(Status::Claim, true, 0.5) - 0.2).abs() < 1e-12);
        assert!((score(Status::Contradicted, true, 0.5)).abs() < 1e-12);
    }

    fn post(
        channel: i64,
        camp: &str,
        stance: &str,
        forwarded: bool,
        trust: f64,
        precision: u8,
    ) -> PostFacts {
        PostFacts {
            channel_id: channel,
            camp: camp.into(),
            trust,
            stance: stance.into(),
            forwarded,
            importance: 0.8,
            precision,
            lat: (precision > 0).then_some(50.0 + channel as f64),
            lon: (precision > 0).then_some(30.0),
            place: (precision == 2).then(|| format!("P{channel}")),
            country: (precision > 0).then(|| "UA".into()),
            posted: 1_000 + channel,
        }
    }

    #[test]
    fn only_asserting_own_posts_count_toward_camps_and_location() {
        let a = aggregates(&[
            post(1, "russia", "asserts", false, 0.3, 1),
            post(2, "ukraine", "attributes", false, 0.5, 2), // reports the claim: no camp
            post(3, "ukraine", "refutes", false, 0.9, 2),    // a denial: no support
            post(4, "neutral", "asserts", true, 0.9, 2),     // a forward: no camp
        ])
        .unwrap();
        assert_eq!(a.camps, vec!["russia"]);
        assert_eq!(a.channel_count, 1);
        assert_eq!(a.location.as_ref().unwrap().precision, 1); // the one supporting post's country
        assert!((a.importance - 0.8 * 0.65).abs() < 1e-12);
        assert_eq!((a.first_post, a.last_post), (1_001, 1_004));
        let b = aggregates(&[
            post(1, "russia", "asserts", false, 0.3, 1),
            post(5, "neutral", "asserts", false, 0.9, 2),
        ])
        .unwrap();
        assert_eq!(b.camps, vec!["neutral", "russia"]);
        assert_eq!(b.location.unwrap().place.as_deref(), Some("P5")); // the place beats the country
    }

    #[test]
    fn hazard_layers_confirm_only_matching_types_and_refuters_must_qualify() {
        assert_eq!(confirming_layers("quake"), &["quakes"]);
        assert!(confirming_layers("strike").is_empty());
        assert!(confirming_layers("wildfire") == ["disasters"]);
        assert!((distance_km(50.45, 30.52, 49.98, 36.25) - 410.0).abs() < 10.0);
        assert!(qualifies_as_refuter("neutral", 0.3));
        assert!(qualifies_as_refuter("russia", 0.8));
        assert!(!qualifies_as_refuter("ukraine", 0.55));
    }
}
