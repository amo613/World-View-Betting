//! Analysis (spec 0019 AC-28), every 30 minutes into `analysis_snapshots`:
//! - keyword spikes: headline words of the last 24 hours against their own week,
//!   counted by distinct publishers so one source repeating itself is no spike;
//! - anomalies: a country's count of a layer today against its own week (z score);
//! - convergence: 2 degree cells where several different signals meet in a day.
//!
//! The market pages' "moved before the news" is computed on the web from the
//! market's trades and related headlines. The math here is pure and tested.
use std::collections::{BTreeSet, HashMap, HashSet};
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};

use crate::db::Db;

/// Words that never make a spike.
const STOP: [&str; 40] = [
    "with", "from", "that", "this", "have", "after", "over", "will", "their", "about", "into",
    "says", "said", "more", "than", "when", "what", "news", "year", "years", "new", "live",
    "update", "updates", "today", "week", "first", "last", "could", "would", "amid", "they",
    "been", "were", "some", "most", "while", "also", "just", "report",
];

/// Fullwidth Latin letters and digits (U+FF01 to U+FF5E) folded to ASCII.
fn fold_fullwidth(s: &str) -> String {
    s.chars()
        .map(|c| match c as u32 {
            0xFF01..=0xFF5E => char::from_u32(c as u32 - 0xFEE0).unwrap_or(c),
            _ => c,
        })
        .collect()
}

/// A headline's title and publisher: aggregators end it with " - Publisher", else
/// the link's host stands for the publisher.
pub fn publisher(headline: &str, url: &str) -> (String, String) {
    let headline = fold_fullwidth(headline);
    if let Some((title, publ)) = headline.rsplit_once(" - ") {
        if !publ.trim().is_empty() && publ.len() <= 60 {
            return (title.to_string(), publ.trim().to_lowercase());
        }
    }
    let host = url
        .split("://")
        .nth(1)
        .and_then(|r| r.split('/').next())
        .unwrap_or(url)
        .trim_start_matches("www.")
        .to_lowercase();
    (headline, host)
}

/// The significant words of a headline (lower case, 4 letters or more, no stop word).
pub fn words(headline: &str) -> BTreeSet<String> {
    fold_fullwidth(headline)
        .to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| w.chars().count() >= 4 && !w.chars().all(|c| c.is_ascii_digit()))
        .filter(|w| !STOP.contains(w))
        .map(str::to_string)
        .collect()
}

/// A word's spike: its headlines today against the daily mean of the week before.
#[derive(Debug, Clone, PartialEq)]
pub struct Spike {
    pub word: String,
    pub today: i64,
    pub usual: f64,
    pub ratio: f64,
}

/// The top spikes: at least `min_today` headlines today and three times the usual
/// (both plus one, so a new word is not infinite), strongest first.
pub fn spikes(
    today: &HashMap<String, i64>,
    week: &HashMap<String, i64>,
    min_today: i64,
    top: usize,
) -> Vec<Spike> {
    let mut out: Vec<Spike> = today
        .iter()
        .filter(|(_, n)| **n >= min_today)
        .map(|(w, n)| {
            let usual = *week.get(w).unwrap_or(&0) as f64 / 7.0;
            Spike {
                word: w.clone(),
                today: *n,
                usual,
                ratio: (*n as f64 + 1.0) / (usual + 1.0),
            }
        })
        .filter(|s| s.ratio >= 3.0)
        .collect();
    out.sort_by(|a, b| {
        (b.ratio * (b.today as f64).ln())
            .total_cmp(&(a.ratio * (a.today as f64).ln()))
            .then_with(|| a.word.cmp(&b.word))
    });
    out.truncate(top);
    out
}

/// The z score of today against the days before (their sample standard deviation,
/// floored at 1 so a flat week does not make every event an anomaly).
pub fn zscore(history: &[i64], today: i64) -> Option<f64> {
    if history.len() < 3 {
        return None;
    }
    let n = history.len() as f64;
    let mean = history.iter().sum::<i64>() as f64 / n;
    let var = history
        .iter()
        .map(|x| (*x as f64 - mean).powi(2))
        .sum::<f64>()
        / (n - 1.0);
    Some((today as f64 - mean) / var.sqrt().max(1.0))
}

/// The layers a convergence cell counts, one signal each.
pub const SIGNALS: [&str; 9] = [
    "conflict",
    "quakes",
    "fires",
    "disasters",
    "gps_jam",
    "outbreaks",
    "ground_stops",
    "osint",
    "cyclones",
];

/// Cells (2 degrees) where at least `min` different signals had events: the cell's
/// center, its layers and counts, the most signals first.
pub fn convergence(rows: &[(i32, i32, String, i64)], min: usize) -> Vec<Value> {
    let mut cells: HashMap<(i32, i32), Vec<(String, i64)>> = HashMap::new();
    for (lat, lon, layer, n) in rows {
        cells
            .entry((*lat, *lon))
            .or_default()
            .push((layer.clone(), *n));
    }
    let mut out: Vec<(usize, i64, Value)> = cells
        .into_iter()
        .filter(|(_, l)| l.len() >= min)
        .map(|((lat, lon), mut l)| {
            l.sort();
            let total: i64 = l.iter().map(|(_, n)| n).sum();
            (
                l.len(),
                total,
                json!({
                    "latitude": lat as f64 * 2.0 + 1.0,
                    "longitude": lon as f64 * 2.0 + 1.0,
                    "signals": l.iter().map(|(layer, n)| json!({ "layer": layer, "count": n })).collect::<Vec<_>>(),
                }),
            )
        })
        .collect();
    out.sort_by(|a, b| b.0.cmp(&a.0).then(b.1.cmp(&a.1)));
    out.into_iter().take(30).map(|(_, _, v)| v).collect()
}

/// Per word: the distinct publishers using it today, and the distinct publisher
/// days of the week before. Rows are (headline, url, is today, day).
pub fn publisher_counts(
    rows: &[(String, String, bool, String)],
) -> (HashMap<String, i64>, HashMap<String, i64>) {
    let mut today: HashMap<String, HashSet<String>> = HashMap::new();
    let mut week: HashMap<String, HashSet<(String, String)>> = HashMap::new();
    for (headline, url, is_today, day) in rows {
        let (title, publ) = publisher(headline, url);
        for w in words(&title) {
            if *is_today {
                today.entry(w).or_default().insert(publ.clone());
            } else {
                week.entry(w)
                    .or_default()
                    .insert((publ.clone(), day.clone()));
            }
        }
    }
    (
        today
            .into_iter()
            .map(|(k, v)| (k, v.len() as i64))
            .collect(),
        week.into_iter().map(|(k, v)| (k, v.len() as i64)).collect(),
    )
}

/// An OSINT event title as a headline whose publisher is its camp (spec 0021 AC-13), so
/// one camp repeating itself counts once like one site does.
pub fn osint_headline(title: &str, camp: &str) -> String {
    format!("{title} - osint:{camp}")
}

async fn keyword_spikes(db: &Db) -> anyhow::Result<Value> {
    let mut rows: Vec<(String, String, bool, String)> = db
        .client()
        .query(
            "SELECT headline, url, published_at > now() - interval '24 hours', \
                    ((published_at AT TIME ZONE 'UTC')::date)::text FROM news_items \
             WHERE published_at > now() - interval '8 days' LIMIT 60000",
            &[],
        )
        .await?
        .into_iter()
        .map(|r| (r.get(0), r.get(1), r.get(2), r.get(3)))
        .collect();
    rows.extend(
        db.client()
            .query(
                "SELECT e.title_en, c::text, e.first_post_at > now() - interval '24 hours', \
                        ((e.first_post_at AT TIME ZONE 'UTC')::date)::text \
                 FROM osint_events e CROSS JOIN LATERAL unnest(e.camps) c \
                 WHERE e.first_post_at > now() - interval '8 days' LIMIT 60000",
                &[],
            )
            .await?
            .into_iter()
            .map(|r| {
                let (title, camp): (String, String) = (r.get(0), r.get(1));
                (
                    osint_headline(&title, &camp),
                    String::new(),
                    r.get(2),
                    r.get(3),
                )
            }),
    );
    let (today, week) = publisher_counts(&rows);
    Ok(json!(spikes(&today, &week, 8, 15)
        .into_iter()
        .map(|s| json!({ "word": s.word, "today": s.today, "usual": (s.usual * 10.0).round() / 10.0, "ratio": (s.ratio * 10.0).round() / 10.0 }))
        .collect::<Vec<_>>()))
}

async fn anomalies(db: &Db) -> anyhow::Result<Value> {
    // Daily counts per country: GDELT conflict days from the day log, quakes and
    // headlines from their tables. Day 0 is today (UTC).
    let rows = db
        .client()
        .query(
            "SELECT 'conflict', country, (now() AT TIME ZONE 'UTC')::date - day, events::int8 FROM conflict_day_log \
               WHERE source = 'gdelt' AND day > (now() AT TIME ZONE 'UTC')::date - 8 \
             UNION ALL \
             SELECT 'quakes', country, (now() AT TIME ZONE 'UTC')::date - (observed_at AT TIME ZONE 'UTC')::date, count(*)::int8 \
               FROM map_events_latest WHERE layer = 'quakes' AND country IS NOT NULL AND observed_at > now() - interval '8 days' GROUP BY 2, 3 \
             UNION ALL \
             SELECT 'news', country, (now() AT TIME ZONE 'UTC')::date - (published_at AT TIME ZONE 'UTC')::date, count(*)::int8 \
               FROM news_items WHERE country IS NOT NULL AND published_at > now() - interval '8 days' GROUP BY 2, 3",
            &[],
        )
        .await?;
    let mut series: HashMap<(String, String), [i64; 8]> = HashMap::new();
    for r in rows {
        let (layer, country, ago, n): (String, String, i32, i64) =
            (r.get(0), r.get(1), r.get(2), r.get(3));
        if (0..8).contains(&ago) {
            series.entry((layer, country)).or_insert([0; 8])[ago as usize] += n;
        }
    }
    let mut out: Vec<(f64, Value)> = series
        .into_iter()
        .filter_map(|((layer, country), days)| {
            let today = days[0];
            let z = zscore(&days[1..], today)?;
            (z >= 3.0 && today >= 5).then(|| {
                let usual = days[1..].iter().sum::<i64>() as f64 / 7.0;
                (
                    z,
                    json!({ "layer": layer, "country": country, "today": today, "usual": (usual * 10.0).round() / 10.0, "z": (z * 10.0).round() / 10.0 }),
                )
            })
        })
        .collect();
    out.sort_by(|a, b| b.0.total_cmp(&a.0));
    Ok(json!(out
        .into_iter()
        .take(25)
        .map(|(_, v)| v)
        .collect::<Vec<_>>()))
}

async fn converging(db: &Db) -> anyhow::Result<Value> {
    let layers: Vec<String> = SIGNALS.iter().map(|s| s.to_string()).collect();
    let rows = db
        .client()
        .query(
            "SELECT floor(latitude / 2)::int, floor(longitude / 2)::int, layer, count(*)::int8 FROM map_events_latest \
             WHERE layer = ANY($1) AND observed_at > now() - interval '24 hours' GROUP BY 1, 2, 3",
            &[&layers],
        )
        .await?;
    let cells: Vec<(i32, i32, String, i64)> = rows
        .into_iter()
        .map(|r| (r.get(0), r.get(1), r.get(2), r.get(3)))
        .collect();
    Ok(json!(convergence(&cells, 3)))
}

async fn store(db: &Db, kind: &str, body: &Value) -> anyhow::Result<()> {
    db.client()
        .execute(
            "INSERT INTO analysis_snapshots (kind, body, computed_at) VALUES ($1, $2, now()) \
             ON CONFLICT (kind) DO UPDATE SET body = EXCLUDED.body, computed_at = now()",
            &[&kind, body],
        )
        .await?;
    Ok(())
}

pub async fn run(db: Arc<Db>) {
    tokio::time::sleep(Duration::from_secs(120)).await;
    loop {
        for (kind, r) in [
            ("keyword_spikes", keyword_spikes(&db).await),
            ("anomalies", anomalies(&db).await),
            ("convergence", converging(&db).await),
        ] {
            match r {
                Ok(v) => {
                    if let Err(e) = store(&db, kind, &v).await {
                        tracing::warn!(kind, error = %e, "analysis store failed");
                    }
                }
                Err(e) => tracing::warn!(kind, error = %e, "analysis failed"),
            }
        }
        tokio::time::sleep(Duration::from_secs(1_800)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_word_spikes_against_its_own_week() {
        let today: HashMap<String, i64> = [
            ("ceasefire".into(), 40),
            ("trump".into(), 60),
            ("rare".into(), 3),
        ]
        .into();
        let week: HashMap<String, i64> = [("trump".into(), 400), ("ceasefire".into(), 14)].into();
        let s = spikes(&today, &week, 8, 10);
        assert_eq!(s.len(), 1, "{s:?}"); // trump is its usual, rare is too rare
        assert_eq!(s[0].word, "ceasefire");
        assert_eq!(s[0].usual, 2.0);
        assert!((s[0].ratio - 41.0 / 3.0).abs() < 1e-9);
        assert!(words("The 2026 ceasefire talks, says Reuters").contains("ceasefire"));
        assert!(!words("The 2026 ceasefire talks, says Reuters").contains("2026"));
        assert!(!words("says with").contains("says"));
    }

    #[test]
    fn counts_publishers_not_repeats() {
        let row = |h: &str, url: &str, today: bool, day: &str| {
            (h.to_string(), url.to_string(), today, day.to_string())
        };
        let rows = vec![
            row(
                "Iran has suggested a deal - Newsday",
                "https://news.google.com/a",
                true,
                "d0",
            ),
            row(
                "Iran has suggested a deal - thestar.com",
                "https://news.google.com/b",
                true,
                "d0",
            ),
            row(
                "Big ｍａｔｃｈ ｃｏｖｅｒａｇｅ",
                "https://spam.example/1",
                true,
                "d0",
            ),
            row(
                "Big ｍａｔｃｈ ｃｏｖｅｒａｇｅ again",
                "https://www.spam.example/2",
                true,
                "d0",
            ),
            row(
                "Iran talks - Newsday",
                "https://news.google.com/c",
                false,
                "d3",
            ),
            row(
                "Iran talks - Newsday",
                "https://news.google.com/d",
                false,
                "d3",
            ),
        ];
        let (today, week) = publisher_counts(&rows);
        assert_eq!(today["suggested"], 2);
        assert_eq!(today["match"], 1, "one site repeating itself counts once");
        assert!(
            !today.contains_key("newsday"),
            "the publisher is not a word"
        );
        assert_eq!(week["iran"], 1, "one publisher on one day");
        assert_eq!(
            publisher("Headline", "https://www.dw.com/en/x").1,
            "dw.com".to_string()
        );
    }

    #[test]
    fn one_osint_camp_repeating_a_word_is_one_publisher() {
        let row = |title: &str, camp: &str, today: bool, day: &str| {
            (
                osint_headline(title, camp),
                String::new(),
                today,
                day.to_string(),
            )
        };
        let mut rows: Vec<_> = (0..20)
            .map(|_| row("Blackout hits Kharkiv", "russia", true, "d0"))
            .collect();
        rows.push(row("Kharkiv blackout - day two", "ukraine", true, "d0"));
        rows.extend((1..8).map(|d| row("Blackout again", "neutral", false, &format!("d{d}"))));
        let (today, week) = publisher_counts(&rows);
        assert_eq!(
            today["blackout"], 2,
            "twenty russia posts and one ukraine post"
        );
        assert!(
            !today.contains_key("osint"),
            "the camp publisher is not a word"
        );
        assert_eq!(week["blackout"], 7, "a steady week");
        assert!(
            spikes(&today, &week, 8, 15).is_empty(),
            "no spike from one camp or a steady word"
        );
    }

    #[test]
    fn a_z_score_needs_a_history_and_floors_the_spread() {
        assert_eq!(zscore(&[5, 5], 9), None);
        // A flat week of 5: the spread floors at 1, so 9 is 4 above.
        assert_eq!(zscore(&[5, 5, 5, 5, 5, 5, 5], 9), Some(4.0));
        let z = zscore(&[2, 4, 3, 5, 3, 4, 2], 12).unwrap();
        assert!(z > 7.0 && z < 9.0, "{z}");
    }

    #[test]
    fn cells_with_three_signals_converge() {
        let rows = vec![
            (16, 17, "conflict".to_string(), 12),
            (16, 17, "gps_jam".to_string(), 2),
            (16, 17, "osint".to_string(), 5),
            (10, 10, "quakes".to_string(), 30),
            (10, 10, "fires".to_string(), 3),
        ];
        let c = convergence(&rows, 3);
        assert_eq!(c.len(), 1);
        assert_eq!(c[0]["latitude"], 33.0);
        assert_eq!(c[0]["longitude"], 35.0);
        assert_eq!(c[0]["signals"].as_array().unwrap().len(), 3);
    }
}
