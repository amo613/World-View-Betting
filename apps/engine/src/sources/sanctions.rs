//! Sanctions list additions (keyless; spec 0019 AC-18 `sanctions`): OFAC's Recent
//! Actions (designations by program, from its public list pages) and the UN
//! Security Council consolidated list (entries by their listing date). The source
//! for "does OFAC announce new <program> designations in a window" and "how many
//! entries does the UN list add", and the `sanctions` layer: OFAC designations of
//! the last 45 days at the country their program names. Pure parsers.
use async_trait::async_trait;
use chrono::NaiveDate;
use serde_json::json;

use crate::feeds::{FeedAdapter, FeedError, FeedReading};
use crate::layers::{get_text, LayerError, MapEvent};

const OFAC: &str = "https://ofac.treasury.gov/recent-actions";
const UN: &str = "https://scsanctions.un.org/resources/xml/en/consolidated.xml";
/// OFAC list pages read at most (10 actions each).
const MAX_PAGES: usize = 6;
const LAYER_DAYS: i64 = 45;

/// One OFAC action: its day (00:00 UTC), title and page.
#[derive(Debug, Clone, PartialEq)]
pub struct Action {
    pub day: i64,
    pub title: String,
    pub url: String,
}

fn day_ts(d: NaiveDate) -> i64 {
    d.and_hms_opt(0, 0, 0)
        .expect("midnight")
        .and_utc()
        .timestamp()
}

/// The actions on one Recent Actions page: a link to `/recent-actions/<date…>`
/// followed by its "Month D, YYYY" line.
pub fn parse_ofac(html: &str) -> Vec<Action> {
    let mut out = Vec::new();
    let mut rest = html;
    while let Some(i) = rest.find("<a href=\"/recent-actions/2") {
        rest = &rest[i + 9..];
        let Some(end) = rest.find('"') else { break };
        let path = &rest[..end];
        let Some(gt) = rest.find('>') else { break };
        let Some(close) = rest[gt..].find("</a>") else {
            break;
        };
        let title = html_text(&rest[gt + 1..gt + close]);
        let tail = &rest[gt + close..];
        let day = tail
            .find("line-height-sans-3")
            .and_then(|j| {
                let s = &tail[j..];
                let text = &s[s.find('>')? + 1..];
                // "September 24, 2026 -" then the category link; a date has no dash.
                let date = text.split('-').next()?.trim();
                NaiveDate::parse_from_str(date, "%B %d, %Y").ok()
            })
            .map(day_ts);
        if let Some(day) = day {
            out.push(Action {
                day,
                title,
                url: format!("https://ofac.treasury.gov{path}"),
            });
        }
    }
    out
}

fn html_text(s: &str) -> String {
    s.replace("&amp;", "&")
        .replace("&#039;", "'")
        .replace("&quot;", "\"")
        .trim()
        .to_string()
}

/// The designation parts of a title ("Russia-related Designations; Counter
/// Terrorism Designations Removals" has one): a part names designations and no removal.
pub fn designation_parts(title: &str) -> Vec<&str> {
    title
        .split(';')
        .map(str::trim)
        .filter(|p| p.contains("Designation") && !p.contains("Removal"))
        .collect()
}

/// OFAC designation announcements in `[start, end)` whose part names `keyword`.
pub fn count_ofac(actions: &[Action], keyword: &str, start: i64, end: i64) -> i64 {
    let k = keyword.trim().to_lowercase();
    actions
        .iter()
        .filter(|a| a.day >= start && a.day < end)
        .filter(|a| {
            designation_parts(&a.title)
                .iter()
                .any(|p| k.is_empty() || p.to_lowercase().contains(&k))
        })
        .count() as i64
}

/// UN list entries whose LISTED_ON day falls in `[start, end)`.
pub fn count_un(xml: &str, start: i64, end: i64) -> i64 {
    xml.match_indices("<LISTED_ON>")
        .filter_map(|(i, t)| {
            let s = &xml[i + t.len()..];
            NaiveDate::parse_from_str(s.get(..10)?, "%Y-%m-%d").ok()
        })
        .map(day_ts)
        .filter(|d| *d >= start && *d < end)
        .count() as i64
}

/// The layer rows: recent designations at the country their program names.
pub fn layer_events(actions: &[Action], now: i64) -> Vec<MapEvent> {
    let geo = crate::geo::countries();
    let mut out: Vec<MapEvent> = Vec::new();
    for a in actions
        .iter()
        .filter(|a| now - a.day <= LAYER_DAYS * 86_400)
    {
        for part in designation_parts(&a.title) {
            let Some(iso) = geo.iso_named(part) else {
                continue;
            };
            let Some((lon, lat)) = geo.center_of(iso) else {
                continue;
            };
            let key = format!("{}:{iso}", a.url.rsplit('/').next().unwrap_or_default());
            if out.iter().any(|e| e.key == key) {
                continue;
            }
            out.push(MapEvent {
                key,
                name: part.to_string(),
                lat,
                lon,
                observed_at: a.day,
                country: Some(iso.to_string()),
                props: json!({
                    "action": part,
                    "title": a.title,
                    "day": a.day,
                    "url": a.url,
                    "source": "OFAC Recent Actions",
                }),
            });
        }
    }
    out
}

async fn ofac_actions(client: &reqwest::Client, since: i64) -> Result<Vec<Action>, LayerError> {
    let mut all = Vec::new();
    for page in 0..MAX_PAGES {
        let url = if page == 0 {
            OFAC.to_string()
        } else {
            format!("{OFAC}?page={page}")
        };
        let batch = parse_ofac(&get_text(client, &url).await?);
        let oldest = batch.iter().map(|a| a.day).min();
        all.extend(batch);
        if oldest.is_none_or(|d| d < since) {
            break;
        }
    }
    Ok(all)
}

pub async fn fetch_layer(client: reqwest::Client) -> Result<Vec<MapEvent>, LayerError> {
    let now = chrono::Utc::now().timestamp();
    let actions = ofac_actions(&client, now - LAYER_DAYS * 86_400).await?;
    Ok(layer_events(&actions, now))
}

/// A sanctions query: OFAC designations of a program, or UN list entries.
#[derive(Debug, Clone, PartialEq)]
pub enum Query {
    Ofac {
        keyword: String,
        start: i64,
        end: i64,
    },
    Un {
        start: i64,
        end: i64,
    },
}

/// Parse `ofac:<keyword>:<start>..<end>` or `un:<start>..<end>`.
pub fn parse_query(q: &str) -> Option<Query> {
    let window = |w: &str| -> Option<(i64, i64)> {
        let (a, b) = w.split_once("..")?;
        Some((a.parse().ok()?, b.parse().ok()?))
    };
    let q = q.trim();
    if let Some(rest) = q.strip_prefix("ofac:") {
        let (keyword, w) = rest.rsplit_once(':')?;
        let (start, end) = window(w)?;
        return Some(Query::Ofac {
            keyword: keyword.to_string(),
            start,
            end,
        });
    }
    let (start, end) = window(q.strip_prefix("un:")?)?;
    Some(Query::Un { start, end })
}

/// `sanctions`, query `ofac:<keyword>:<start>..<end>` or `un:<start>..<end>`.
pub struct Sanctions {
    client: reqwest::Client,
}

impl Sanctions {
    pub fn new() -> Self {
        Self {
            client: reqwest::Client::builder()
                .user_agent(crate::layers::USER_AGENT)
                .timeout(std::time::Duration::from_secs(90))
                .build()
                .expect("reqwest client"),
        }
    }
}

impl Default for Sanctions {
    fn default() -> Self {
        Self::new()
    }
}

#[async_trait]
impl FeedAdapter for Sanctions {
    fn source_id(&self) -> &str {
        "sanctions"
    }

    async fn fetch(&self, query: &str) -> Result<FeedReading, FeedError> {
        let q = parse_query(query).ok_or_else(|| FeedError::Parse(format!("bad query {query}")))?;
        let http = |e: LayerError| FeedError::Http(e.to_string());
        let (value, end) = match q {
            Query::Ofac {
                keyword,
                start,
                end,
            } => {
                let actions = ofac_actions(&self.client, start).await.map_err(http)?;
                (count_ofac(&actions, &keyword, start, end), end)
            }
            Query::Un { start, end } => {
                let xml = get_text(&self.client, UN).await.map_err(http)?;
                (count_un(&xml, start, end), end)
            }
        };
        Ok(FeedReading {
            value,
            observed_at: crate::feeds::observed_at(Some(end)),
        })
    }

    fn as_of(&self, query: &str) -> Option<i64> {
        match parse_query(query)? {
            Query::Ofac { end, .. } | Query::Un { end, .. } => Some(end),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const PAGE: &str = r#"<div class="view-content">
      <div class="search-result views-row"><div><div class="font-sans-lg"><a href="/recent-actions/20260924" hreflang="en">Russia-related Designations; Counter Terrorism Designations Removals</a></div></div><div><div class="margin-top-1 font-sans-2xs line-height-sans-3 margin-bottom-1">September 24, 2026 -
      <a href="/recent-actions/sanctions-list-updates">Sanctions List Updates</a></div></div></div>
      <div class="search-result views-row"><div><div class="font-sans-lg"><a href="/recent-actions/20260923" hreflang="en">Democratic Republic of the Congo-related Designations Removals</a></div></div><div><div class="margin-top-1 font-sans-2xs line-height-sans-3 margin-bottom-1">September 23, 2026 -
      <a href="/recent-actions/sanctions-list-updates">Sanctions List Updates</a></div></div></div>
      <div class="search-result views-row"><div><div class="font-sans-lg"><a href="/recent-actions/20260910_33" hreflang="en">Iran-related Designations &amp; Identifications</a></div></div><div><div class="margin-top-1 font-sans-2xs line-height-sans-3 margin-bottom-1">September 10, 2026 -
      <a href="/recent-actions/sanctions-list-updates">Sanctions List Updates</a></div></div></div>
    </div>"#;

    #[test]
    fn reads_ofac_actions_and_counts_designations_only() {
        let a = parse_ofac(PAGE);
        assert_eq!(a.len(), 3);
        assert_eq!(a[0].day, 1_790_208_000);
        assert_eq!(a[2].title, "Iran-related Designations & Identifications");
        assert_eq!(
            a[2].url,
            "https://ofac.treasury.gov/recent-actions/20260910_33"
        );
        let (start, end) = (1_788_900_000, 1_791_000_000);
        assert_eq!(count_ofac(&a, "russia", start, end), 1);
        assert_eq!(count_ofac(&a, "congo", start, end), 0); // a removal
        assert_eq!(count_ofac(&a, "counter terrorism", start, end), 0);
        assert_eq!(count_ofac(&a, "", start, end), 2);
    }

    #[test]
    fn counts_un_entries_by_listing_day() {
        let xml = "<LISTED_ON>2026-09-20</LISTED_ON><LISTED_ON>2012-12-31</LISTED_ON><LISTED_ON>2026-09-25</LISTED_ON>";
        assert_eq!(count_un(xml, 1_789_800_000, 1_790_400_000), 2);
        assert_eq!(parse_query("un:1..2"), Some(Query::Un { start: 1, end: 2 }));
        assert_eq!(
            parse_query("ofac:Russia-related:1..2"),
            Some(Query::Ofac {
                keyword: "Russia-related".into(),
                start: 1,
                end: 2
            })
        );
        assert_eq!(parse_query("eu:1..2"), None);
    }

    #[test]
    fn maps_designations_to_their_country() {
        let a = parse_ofac(PAGE);
        let out = layer_events(&a, 1_790_420_000);
        let isos: Vec<&str> = out.iter().filter_map(|e| e.country.as_deref()).collect();
        assert_eq!(isos, ["RU", "IR"]);
    }
}
