//! Country instability index (spec 0006 AC-10): our own formula on free data,
//! DISPLAY ONLY (never a resolution source), versioned so a score cites it. cii-v3
//! (2026-09-25) replaced v2's raw counts, which read 100 for every country the news
//! covers much: 88 of 176 countries, Germany and Japan among them. Four parts add up
//! to the score, with no floors:
//! - structural (0..60): UCDP's verified deaths of the last 365 days on a log curve
//!   of deaths / 10 that reaches 60 at 10,000 (100 deaths: 21, 1,000: 40); the war
//!   a country is in;
//! - surge (0..25): today's violent GDELT events (material conflict, Goldstein -9 or
//!   below) against the country's usual: its share of the world's violent events in
//!   the six days before, applied to today's world total (a share, so ingest gaps
//!   and busy newsrooms like the US cancel out). Full at three times the usual; it
//!   needs 10 events today and floors the usual at 5 (one story in a small country
//!   yields several events), and needs 1,000 world events of history;
//! - headlines (0..10): the share of the country's rated headlines of the last 24
//!   hours that Jev rates high or critical, full at 40 %, from 5 rated headlines;
//! - hazards (0..5): M4.5+ quakes of 7 days and the day's fires.

pub const VERSION: &str = "cii-v3";

const STRUCTURAL_MAX: f64 = 60.0;
const DEATHS_FULL: f64 = 10_000.0;
const SURGE_MAX: f64 = 25.0;
/// (today - usual) / usual at which the surge is full: three times the usual.
const SURGE_FULL: f64 = 2.0;
const MIN_VIOLENT_TODAY: f64 = 10.0;
const USUAL_FLOOR: f64 = 5.0;
const MIN_WORLD_BEFORE: f64 = 1_000.0;
const HEADLINES_MAX: f64 = 10.0;
const SEVERE_SHARE_FULL: f64 = 0.4;
const MIN_RATED: i64 = 5;
/// A rated headline at or above this threat (0..4) is severe: nearer high than moderate.
pub const SEVERE_THREAT: f64 = 2.5;
const HAZARDS_MAX: f64 = 5.0;

/// A country's inputs for one pass.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Inputs {
    pub ucdp_deaths_365d: i64,
    /// Violent GDELT events of the last 24 hours and of the six days before, in the
    /// country and in the world.
    pub violent_today: f64,
    pub violent_before: f64,
    pub world_today: f64,
    pub world_before: f64,
    /// Headlines of the last 24 hours rated severe, and rated at all.
    pub severe_24h: i64,
    pub rated_24h: i64,
    pub quakes_45_7d: i64,
    pub fires_24h: i64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Parts {
    pub structural: f64,
    pub surge: f64,
    pub headlines: f64,
    pub hazards: f64,
}

impl Parts {
    pub fn score(&self) -> f64 {
        (self.structural + self.surge + self.headlines + self.hazards).clamp(0.0, 100.0)
    }

    /// The stored sub scores, each 0..100: conflict (structural and surge), unrest
    /// (the headlines), security hazards, and information (unused).
    pub fn subs(&self) -> (f64, f64, f64, f64) {
        (
            (self.structural + self.surge) / (STRUCTURAL_MAX + SURGE_MAX) * 100.0,
            self.headlines / HEADLINES_MAX * 100.0,
            self.hazards / HAZARDS_MAX * 100.0,
            0.0,
        )
    }
}

fn log_share(count: f64, full: f64) -> f64 {
    if count <= 0.0 {
        return 0.0;
    }
    (count.ln_1p() / full.ln_1p()).min(1.0)
}

pub fn parts(i: &Inputs) -> Parts {
    let structural =
        STRUCTURAL_MAX * log_share(i.ucdp_deaths_365d as f64 / 10.0, DEATHS_FULL / 10.0);
    let surge = if i.violent_today < MIN_VIOLENT_TODAY || i.world_before < MIN_WORLD_BEFORE {
        0.0
    } else {
        let usual = i.violent_before / i.world_before * i.world_today;
        let ratio = (i.violent_today - usual) / usual.max(USUAL_FLOOR);
        SURGE_MAX * (ratio / SURGE_FULL).clamp(0.0, 1.0)
    };
    let headlines = if i.rated_24h < MIN_RATED {
        0.0
    } else {
        let share = i.severe_24h as f64 / i.rated_24h as f64;
        HEADLINES_MAX * (share / SEVERE_SHARE_FULL).clamp(0.0, 1.0)
    };
    let hazards = (i.quakes_45_7d as f64 * 2.0 + 2.0 * log_share(i.fires_24h as f64, 1_000.0))
        .min(HAZARDS_MAX);
    Parts {
        structural,
        surge,
        headlines,
        hazards,
    }
}

/// Minimum score delta to call a move "up"/"down" rather than "stable" noise.
const TREND_EPSILON: f64 = 0.5;

pub fn trend_label(previous: Option<f64>, current: f64) -> &'static str {
    match previous {
        Some(p) if current > p + TREND_EPSILON => "up",
        Some(p) if current < p - TREND_EPSILON => "down",
        _ => "stable",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A country with `usual` of a steady 1,000 violent events a day worldwide and
    /// `today` now.
    fn violent(today: f64, usual: f64) -> Inputs {
        Inputs {
            violent_today: today,
            violent_before: usual * 6.0,
            world_today: 1_000.0,
            world_before: 6_000.0,
            ..Default::default()
        }
    }

    #[test]
    fn a_calm_country_with_a_busy_newsroom_reads_low() {
        // Germany on 2026-09-25: no UCDP deaths, its usual 20 violent coded events, 1
        // of 20 rated headlines severe.
        let de = parts(&Inputs {
            severe_24h: 1,
            rated_24h: 20,
            fires_24h: 30,
            ..violent(22.0, 20.0)
        });
        assert!(de.score() < 10.0, "{de:?}");
    }

    #[test]
    fn a_country_at_war_reads_high_on_its_verified_deaths_alone() {
        let sd = parts(&Inputs {
            ucdp_deaths_365d: 12_000,
            severe_24h: 12,
            rated_24h: 20,
            ..violent(30.0, 30.0)
        });
        assert_eq!(sd.structural, 60.0);
        assert_eq!(sd.surge, 0.0, "a steady war is no surge");
        assert_eq!(sd.headlines, 10.0);
        assert_eq!(sd.score(), 70.0);
        // 100 deaths count about a third, a small gang conflict's 37 under a quarter.
        let low = |d| {
            parts(&Inputs {
                ucdp_deaths_365d: d,
                ..Default::default()
            })
            .structural
        };
        assert!((low(100) - 20.8).abs() < 0.1, "{}", low(100));
        assert!((low(1_000) - 40.1).abs() < 0.1, "{}", low(1_000));
        assert!(low(37) < 15.0);
    }

    #[test]
    fn a_surge_is_measured_against_the_country_s_own_share_of_the_world() {
        let surge = |i: Inputs| parts(&i).surge;
        // Three times the usual is the full surge; below 10 events there is none.
        assert_eq!(surge(violent(60.0, 20.0)), 25.0);
        assert_eq!(surge(violent(40.0, 20.0)), 12.5);
        assert_eq!(surge(violent(9.0, 0.0)), 0.0);
        // A quiet country's usual is floored at 5: 15 events is a full surge.
        assert_eq!(surge(violent(15.0, 0.0)), 25.0);
        // Half a day ingested today: half the world total, half the country's count,
        // no surge. A gap in the history only shrinks both sides of the share.
        assert_eq!(
            surge(Inputs {
                world_today: 500.0,
                ..violent(12.0, 24.0)
            }),
            0.0
        );
        assert_eq!(
            surge(Inputs {
                violent_before: 40.0,
                world_before: 2_000.0,
                ..violent(20.0, 20.0)
            }),
            0.0
        );
        // Too little history for a usual: no surge.
        assert_eq!(
            surge(Inputs {
                world_before: 900.0,
                ..violent(60.0, 20.0)
            }),
            0.0
        );
    }

    #[test]
    fn headlines_count_from_five_rated_and_cap_at_forty_percent_severe() {
        let h = |severe, rated| {
            parts(&Inputs {
                severe_24h: severe,
                rated_24h: rated,
                ..Default::default()
            })
            .headlines
        };
        assert_eq!(h(4, 4), 0.0);
        assert_eq!(h(2, 10), 5.0);
        assert_eq!(h(9, 10), 10.0);
    }

    #[test]
    fn hazards_are_capped_and_the_score_is_the_sum() {
        let p = parts(&Inputs {
            quakes_45_7d: 4,
            fires_24h: 5_000,
            ..Default::default()
        });
        assert_eq!(p.hazards, 5.0);
        assert_eq!(p.score(), 5.0);
        let (c, u, s, i) = p.subs();
        assert_eq!((c, u, s, i), (0.0, 0.0, 100.0, 0.0));
    }

    #[test]
    fn trend_labels_up_down_and_stable() {
        assert_eq!(trend_label(None, 40.0), "stable");
        assert_eq!(trend_label(Some(30.0), 40.0), "up");
        assert_eq!(trend_label(Some(50.0), 40.0), "down");
        assert_eq!(trend_label(Some(40.2), 40.0), "stable");
    }
}
