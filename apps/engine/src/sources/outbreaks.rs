//! WHO Disease Outbreak News (keyless, the WHO OData API; spec 0019 AC-18
//! `outbreak`): the reports of the last 120 days at the country they name as the
//! `outbreaks` layer, and the source for "does WHO publish a Disease Outbreak News
//! item about X in a window". Titles read "<disease> - <country>". Pure parsers.
use async_trait::async_trait;
use chrono::DateTime;
use serde_json::{json, Value};

use crate::feeds::{FeedAdapter, FeedError, FeedReading};
use crate::layers::{get_text, LayerError, MapEvent};

const LIST: &str = "https://www.who.int/api/news/diseaseoutbreaknews?$top=60&$orderby=PublicationDate%20desc&$select=Title,PublicationDate,UrlName";
const ITEM: &str = "https://www.who.int/emergencies/disease-outbreak-news/item/";
/// The layer shows reports this recent.
const LAYER_DAYS: i64 = 120;

/// One report: its title, publication time and page.
#[derive(Debug, Clone, PartialEq)]
pub struct Report {
    pub title: String,
    pub published: i64,
    pub url: String,
}

pub fn parse(body: &str) -> Result<Vec<Report>, String> {
    let v: Value = serde_json::from_str(body).map_err(|e| e.to_string())?;
    let list = v.get("value").and_then(Value::as_array).ok_or("no value")?;
    Ok(list
        .iter()
        .filter_map(|r| {
            let title = r.get("Title")?.as_str()?.trim().to_string();
            let published = DateTime::parse_from_rfc3339(r.get("PublicationDate")?.as_str()?)
                .ok()?
                .timestamp();
            let slug = r.get("UrlName").and_then(Value::as_str).unwrap_or_default();
            Some(Report {
                title,
                published,
                url: format!("{ITEM}{slug}"),
            })
        })
        .collect())
}

/// The disease and the country part of a title ("Ebola disease - Uganda").
pub fn split_title(title: &str) -> (String, Option<String>) {
    match title
        .rsplit_once(" - ")
        .or_else(|| title.rsplit_once(" – "))
    {
        Some((d, c)) => (d.trim().to_string(), Some(c.trim().to_string())),
        None => (title.trim().to_string(), None),
    }
}

/// Reports published in `[start, end)` whose title contains `keyword` (any case).
pub fn count(reports: &[Report], keyword: &str, start: i64, end: i64) -> i64 {
    let k = keyword.trim().to_lowercase();
    reports
        .iter()
        .filter(|r| r.published >= start && r.published < end)
        .filter(|r| k.is_empty() || r.title.to_lowercase().contains(&k))
        .count() as i64
}

/// The layer rows: recent reports placed at the country their title names.
pub fn layer_events(reports: &[Report], now: i64) -> Vec<MapEvent> {
    let geo = crate::geo::countries();
    reports
        .iter()
        .filter(|r| now - r.published <= LAYER_DAYS * 86_400)
        .filter_map(|r| {
            let (disease, place) = split_title(&r.title);
            let iso = geo.iso_named(place.as_deref().unwrap_or(&r.title))?;
            let (lon, lat) = geo.center_of(iso)?;
            Some(MapEvent {
                key: r.url.rsplit('/').next().unwrap_or(&r.url).to_string(),
                name: r.title.clone(),
                lat,
                lon,
                observed_at: r.published,
                country: Some(iso.to_string()),
                props: json!({
                    "disease": disease,
                    "place": place,
                    "published": r.published,
                    "url": r.url,
                    "source": "WHO Disease Outbreak News",
                }),
            })
        })
        .collect()
}

pub async fn fetch_layer(client: reqwest::Client) -> Result<Vec<MapEvent>, LayerError> {
    let body = get_text(&client, LIST).await?;
    let reports = parse(&body).map_err(LayerError::Parse)?;
    Ok(layer_events(&reports, chrono::Utc::now().timestamp()))
}

/// Parse `who:<keyword>:<start>..<end>`.
pub fn parse_query(q: &str) -> Option<(String, i64, i64)> {
    let rest = q.trim().strip_prefix("who:")?;
    let (keyword, window) = rest.rsplit_once(':')?;
    let (a, b) = window.split_once("..")?;
    Some((keyword.to_string(), a.parse().ok()?, b.parse().ok()?))
}

/// `outbreak`, query `who:<keyword>:<start>..<end>`: reports in the window naming it.
pub struct Outbreaks {
    client: reqwest::Client,
}

impl Outbreaks {
    pub fn new() -> Self {
        Self {
            client: crate::layers::http(),
        }
    }
}

impl Default for Outbreaks {
    fn default() -> Self {
        Self::new()
    }
}

#[async_trait]
impl FeedAdapter for Outbreaks {
    fn source_id(&self) -> &str {
        "outbreak"
    }

    async fn fetch(&self, query: &str) -> Result<FeedReading, FeedError> {
        let (keyword, start, end) =
            parse_query(query).ok_or_else(|| FeedError::Parse(format!("bad query {query}")))?;
        let body = get_text(&self.client, LIST)
            .await
            .map_err(|e| FeedError::Http(e.to_string()))?;
        let reports = parse(&body).map_err(FeedError::Parse)?;
        Ok(FeedReading {
            value: count(&reports, &keyword, start, end),
            observed_at: crate::feeds::observed_at(Some(end)),
        })
    }

    fn as_of(&self, query: &str) -> Option<i64> {
        parse_query(query).map(|(_, _, end)| end)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const BODY: &str = r#"{"value":[
      {"Title":"Ebola disease caused by Bundibugyo virus - Democratic Republic of the Congo","PublicationDate":"2026-09-25T15:30:18Z","UrlName":"2026-DON618"},
      {"Title":"Avian Influenza A(H5N1) - Cambodia","PublicationDate":"2026-09-10T08:52:02Z","UrlName":"2026-DON617"},
      {"Title":"Mpox – multi-country","PublicationDate":"2026-05-01T00:00:00Z","UrlName":"2026-DON600"}
    ]}"#;

    #[test]
    fn counts_reports_in_the_window_naming_the_keyword() {
        let r = parse(BODY).unwrap();
        assert_eq!(r.len(), 3);
        let (start, end) = (1_788_900_000, 1_790_500_000);
        assert_eq!(count(&r, "ebola", start, end), 1);
        assert_eq!(count(&r, "H5N1", start, end), 1);
        assert_eq!(count(&r, "", start, end), 2);
        assert_eq!(count(&r, "cholera", start, end), 0);
        assert_eq!(
            parse_query("who:ebola:1790000000..1790500000"),
            Some(("ebola".into(), 1_790_000_000, 1_790_500_000))
        );
    }

    #[test]
    fn places_recent_reports_at_their_country() {
        let r = parse(BODY).unwrap();
        let out = layer_events(&r, 1_790_420_000);
        let isos: Vec<&str> = out.iter().filter_map(|e| e.country.as_deref()).collect();
        // The multi country report names no country and the May one is too old.
        assert_eq!(isos, ["CD", "KH"]);
        assert_eq!(
            out[0].props["disease"],
            "Ebola disease caused by Bundibugyo virus"
        );
        assert_eq!(out[0].key, "2026-DON618");
    }
}
