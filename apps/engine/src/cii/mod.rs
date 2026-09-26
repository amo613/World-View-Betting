//! Country instability index (spec 0006 AC-10): our own formula on free data,
//! DISPLAY ONLY (never a resolution source), versioned so a score cites it. cii-v4
//! (2026-09-26, spec 0019 AC-20) adds a security and an information part to cii-v3,
//! floors from US travel advisories, named bands and the 24 hour change. Six parts
//! add up to the score:
//! - structural (0..50): UCDP's verified deaths of the last 365 days on a log curve
//!   of deaths / 10 that reaches 50 at 10,000; the war a country is in;
//! - surge (0..20): today's violent GDELT events (material conflict, Goldstein -9 or
//!   below) against the country's usual share of the world's violent events in the
//!   six days before (full at three times the usual; 10 events today at least, the
//!   usual floored at 5, 1,000 world events of history);
//! - headlines (0..10): the share of the country's rated headlines of the last 24
//!   hours that Jev rates high or critical, full at 40 %, from 5 rated headlines;
//! - security (0..10): military aircraft over the country per hour today against its
//!   own week before, full at three times the usual, from 3 aircraft an hour;
//! - information (0..5): IODA's internet outage score of the last 24 hours on a log
//!   curve (10^4 is none, 10^9 full);
//! - hazards (0..5): M4.5+ quakes of 7 days and the day's fires.
//!
//! A US travel advisory floors the score: level 4 ("do not travel") at 60, level 3
//! ("reconsider travel") at 40. No editorial baselines: every country with a signal.

pub const VERSION: &str = "cii-v4";

const STRUCTURAL_MAX: f64 = 50.0;
const DEATHS_FULL: f64 = 10_000.0;
const SURGE_MAX: f64 = 20.0;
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
const SECURITY_MAX: f64 = 10.0;
const MIN_MILITARY_PER_HOUR: f64 = 3.0;
const MILITARY_FLOOR: f64 = 1.0;
const INFORMATION_MAX: f64 = 5.0;
const HAZARDS_MAX: f64 = 5.0;
/// Level 4 and level 3 US travel advisories floor the score here.
pub const FLOOR_LEVEL_4: f64 = 60.0;
pub const FLOOR_LEVEL_3: f64 = 40.0;
/// A 24 hour change of at least this much alerts the country's watchers.
pub const ALERT_DELTA: f64 = 15.0;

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
    /// Military aircraft over the country per hour: the last 24 hours, the six days before.
    pub military_today: f64,
    pub military_week: f64,
    /// IODA's overall outage score of the last 24 hours (0 without an outage).
    pub outage_score: f64,
    /// The US travel advisory level, 1 to 4.
    pub advisory: Option<u8>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Parts {
    pub structural: f64,
    pub surge: f64,
    pub headlines: f64,
    pub security: f64,
    pub information: f64,
    pub hazards: f64,
    pub advisory: Option<u8>,
}

impl Parts {
    /// The parts' sum, floored by the travel advisory.
    pub fn score(&self) -> f64 {
        let sum = (self.structural
            + self.surge
            + self.headlines
            + self.security
            + self.information
            + self.hazards)
            .clamp(0.0, 100.0);
        match self.advisory {
            Some(4) => sum.max(FLOOR_LEVEL_4),
            Some(3) => sum.max(FLOOR_LEVEL_3),
            _ => sum,
        }
    }

    /// The stored sub scores, each 0..100: conflict (structural and surge), unrest
    /// (the headlines), security (military flights and hazards), information (outages).
    pub fn subs(&self) -> (f64, f64, f64, f64) {
        (
            (self.structural + self.surge) / (STRUCTURAL_MAX + SURGE_MAX) * 100.0,
            self.headlines / HEADLINES_MAX * 100.0,
            (self.security + self.hazards) / (SECURITY_MAX + HAZARDS_MAX) * 100.0,
            self.information / INFORMATION_MAX * 100.0,
        )
    }
}

/// The named band of a score.
pub fn band(score: f64) -> &'static str {
    match score {
        s if s >= 80.0 => "Severe",
        s if s >= 60.0 => "High",
        s if s >= 40.0 => "Elevated",
        s if s >= 20.0 => "Guarded",
        _ => "Low",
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
    let security = if i.military_today < MIN_MILITARY_PER_HOUR {
        0.0
    } else {
        let ratio = (i.military_today - i.military_week) / i.military_week.max(MILITARY_FLOOR);
        SECURITY_MAX * (ratio / SURGE_FULL).clamp(0.0, 1.0)
    };
    let information = if i.outage_score <= 0.0 {
        0.0
    } else {
        INFORMATION_MAX * ((i.outage_score.log10() - 4.0) / 5.0).clamp(0.0, 1.0)
    };
    let hazards = (i.quakes_45_7d as f64 * 2.0 + 2.0 * log_share(i.fires_24h as f64, 1_000.0))
        .min(HAZARDS_MAX);
    Parts {
        structural,
        surge,
        headlines,
        security,
        information,
        hazards,
        advisory: i.advisory,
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

/// Whether a 24 hour change alerts the country's watchers.
pub fn alerts(day_ago: Option<f64>, current: f64) -> bool {
    day_ago.is_some_and(|d| (current - d).abs() >= ALERT_DELTA)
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
        assert_eq!(sd.structural, 50.0);
        assert_eq!(sd.surge, 0.0, "a steady war is no surge");
        assert_eq!(sd.headlines, 10.0);
        assert_eq!(sd.score(), 60.0);
        assert_eq!(band(sd.score()), "High");
        // 100 deaths count about a third, a small gang conflict's 37 under a quarter.
        let low = |d| {
            parts(&Inputs {
                ucdp_deaths_365d: d,
                ..Default::default()
            })
            .structural
        };
        assert!((low(100) - 17.4).abs() < 0.1, "{}", low(100));
        assert!((low(1_000) - 33.4).abs() < 0.1, "{}", low(1_000));
        assert!(low(37) < 12.5);
    }

    #[test]
    fn a_surge_is_measured_against_the_country_s_own_share_of_the_world() {
        let surge = |i: Inputs| parts(&i).surge;
        // Three times the usual is the full surge; below 10 events there is none.
        assert_eq!(surge(violent(60.0, 20.0)), 20.0);
        assert_eq!(surge(violent(40.0, 20.0)), 10.0);
        assert_eq!(surge(violent(9.0, 0.0)), 0.0);
        // A quiet country's usual is floored at 5: 15 events is a full surge.
        assert_eq!(surge(violent(15.0, 0.0)), 20.0);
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
        assert_eq!(c + u + i, 0.0);
        assert!((s - 100.0 / 3.0).abs() < 1e-9, "{s}");
    }

    #[test]
    fn security_compares_military_flights_with_the_country_s_own_week() {
        let sec = |today, week| {
            parts(&Inputs {
                military_today: today,
                military_week: week,
                ..Default::default()
            })
            .security
        };
        assert_eq!(sec(12.0, 4.0), 10.0); // three times the week
        assert_eq!(sec(8.0, 4.0), 5.0);
        assert_eq!(sec(4.0, 4.0), 0.0);
        assert_eq!(sec(2.0, 0.0), 0.0); // below 3 an hour is noise
        assert_eq!(sec(3.0, 0.0), 10.0); // from nothing, the floor of 1 an hour
    }

    #[test]
    fn outages_score_on_a_log_curve() {
        let info = |o| {
            parts(&Inputs {
                outage_score: o,
                ..Default::default()
            })
            .information
        };
        assert_eq!(info(0.0), 0.0);
        assert_eq!(info(1e4), 0.0);
        assert!((info(904_521_162.4) - 4.9).abs() < 0.1); // Iraq on 2026-09-26
        assert_eq!(info(1e12), 5.0);
    }

    #[test]
    fn travel_advisories_floor_the_score_and_bands_name_it() {
        let calm = |advisory| {
            parts(&Inputs {
                advisory,
                ..Default::default()
            })
            .score()
        };
        assert_eq!(calm(Some(4)), 60.0);
        assert_eq!(calm(Some(3)), 40.0);
        assert_eq!(calm(Some(2)), 0.0);
        assert_eq!(calm(None), 0.0);
        assert_eq!(band(0.0), "Low");
        assert_eq!(band(20.0), "Guarded");
        assert_eq!(band(59.9), "Elevated");
        assert_eq!(band(80.0), "Severe");
    }

    #[test]
    fn a_change_of_fifteen_in_a_day_alerts() {
        assert!(alerts(Some(30.0), 45.0));
        assert!(alerts(Some(60.0), 44.0));
        assert!(!alerts(Some(30.0), 44.0));
        assert!(!alerts(None, 90.0));
    }

    #[test]
    fn trend_labels_up_down_and_stable() {
        assert_eq!(trend_label(None, 40.0), "stable");
        assert_eq!(trend_label(Some(30.0), 40.0), "up");
        assert_eq!(trend_label(Some(50.0), 40.0), "down");
        assert_eq!(trend_label(Some(40.2), 40.0), "stable");
    }
}
