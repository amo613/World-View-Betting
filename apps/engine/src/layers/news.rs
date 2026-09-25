//! News: the free keyless world news RSS wire (28 feeds across every region), one
//! request at a time every 5 minutes, into `news_items` (by url) and the `news`
//! map layer (event key = `news_items.id`). GDACS items carry real coordinates;
//! every other headline is placed at the centroid of the country it names
//! (spec 0005 AC-8 "country anchor") and tagged with that country's ISO2 through
//! the shared name table. Props are the card fields: headline, source, site,
//! published_at, url, sentiment_label (null until webz, slice 7).
use std::sync::Arc;

use serde_json::json;

use super::store::{upsert_news, NewsRow};
use super::{get_text, LayerError, MapEvent};
use crate::db::Db;

pub struct Feed {
    pub url: &'static str,
    pub name: &'static str,
    pub has_geo: bool,
}

const fn feed(url: &'static str, name: &'static str) -> Feed {
    Feed {
        url,
        name,
        has_geo: false,
    }
}

pub const FEEDS: &[Feed] = &[
    feed("https://feeds.bbci.co.uk/news/world/rss.xml", "BBC World"),
    feed("https://www.aljazeera.com/xml/rss/all.xml", "Al Jazeera"),
    feed("https://rss.dw.com/rdf/rss-en-world", "DW"),
    feed("https://www.france24.com/en/rss", "France 24"),
    feed("https://www.theguardian.com/world/rss", "The Guardian"),
    feed("http://rss.cnn.com/rss/edition_world.rss", "CNN World"),
    feed("https://rss.nytimes.com/services/xml/rss/nyt/World.xml", "NYT World"),
    feed("https://feeds.npr.org/1004/rss.xml", "NPR World"),
    feed("https://www.euronews.com/rss?level=theme&name=news", "Euronews"),
    feed("https://news.google.com/rss/search?q=Reuters%20world%20news&hl=en-US&gl=US&ceid=US:en", "Reuters"),
    feed("https://news.google.com/rss/search?q=Associated%20Press%20world&hl=en-US&gl=US&ceid=US:en", "AP"),
    feed("https://www.timesofisrael.com/feed/", "Times of Israel"),
    feed("https://english.alarabiya.net/tools/rss", "Al Arabiya"),
    feed("https://www.middleeasteye.net/rss", "Middle East Eye"),
    feed("https://www.scmp.com/rss/91/feed", "SCMP"),
    feed("https://timesofindia.indiatimes.com/rssfeeds/296589292.cms", "Times of India"),
    feed("https://www.channelnewsasia.com/api/v1/rss-outbound-feed?_format=xml", "Channel News Asia"),
    feed("https://www.japantimes.co.jp/feed/", "Japan Times"),
    feed("https://kyivindependent.com/feed/", "Kyiv Independent"),
    feed("https://www.politico.eu/feed/", "Politico Europe"),
    feed("https://www.africanews.com/feed/rss", "Africanews"),
    feed("https://allafrica.com/tools/headlines/rdf/latest/headlines.rdf", "AllAfrica"),
    feed("https://en.mercopress.com/rss/", "MercoPress"),
    feed("https://news.google.com/rss/search?q=Latin%20America&hl=en-US&gl=US&ceid=US:en", "Latin America"),
    feed("https://news.google.com/rss/search?q=military%20conflict%20OR%20airstrike%20OR%20offensive&hl=en-US&gl=US&ceid=US:en", "Conflict wire"),
    feed("https://news.google.com/rss/search?q=Sahel%20OR%20Somalia%20OR%20Sudan%20conflict&hl=en-US&gl=US&ceid=US:en", "Africa security"),
    Feed { url: "https://www.gdacs.org/xml/rss.xml", name: "GDACS", has_geo: true },
    feed("https://reliefweb.int/updates/rss.xml", "ReliefWeb"),
];

/// Country names a headline may contain -> (ISO2, centroid lon, lat). Longest
/// names first so "south sudan" wins over "sudan"; the ISO2 side mirrors
/// `COUNTRY_NAME_TO_ISO2` in packages/domain/src/geo/country-key.ts.
pub const COUNTRIES: &[(&str, &str, f64, f64)] = &[
    ("democratic republic of the congo", "CD", 23.6, -2.9),
    ("central african republic", "CF", 20.9, 6.6),
    ("bosnia and herzegovina", "BA", 17.8, 44.2),
    ("united arab emirates", "AE", 54.0, 24.0),
    ("united states", "US", -98.5, 39.8),
    ("united kingdom", "GB", -1.5, 52.6),
    ("czech republic", "CZ", 15.5, 49.8),
    ("saudi arabia", "SA", 45.1, 23.9),
    ("burkina faso", "BF", -1.7, 12.2),
    ("south africa", "ZA", 24.7, -29.0),
    ("south korea", "KR", 127.8, 36.4),
    ("north korea", "KP", 127.5, 40.3),
    ("south sudan", "SS", 31.3, 7.3),
    ("new zealand", "NZ", 172.5, -41.5),
    ("sri lanka", "LK", 80.7, 7.9),
    ("afghanistan", "AF", 66.0, 33.8),
    ("kazakhstan", "KZ", 66.9, 48.0),
    ("netherlands", "NL", 5.3, 52.1),
    ("switzerland", "CH", 8.2, 46.8),
    ("philippines", "PH", 122.9, 11.8),
    ("bangladesh", "BD", 90.3, 23.7),
    ("azerbaijan", "AZ", 47.6, 40.3),
    ("mozambique", "MZ", 35.5, -17.3),
    ("guatemala", "GT", -90.4, 15.7),
    ("venezuela", "VE", -66.6, 6.4),
    ("argentina", "AR", -63.6, -38.4),
    ("australia", "AU", 134.5, -25.7),
    ("indonesia", "ID", 113.9, -0.8),
    ("palestine", "PS", 35.2, 31.9),
    ("pakistan", "PK", 69.3, 30.4),
    ("ethiopia", "ET", 39.6, 8.6),
    ("cameroon", "CM", 12.7, 5.7),
    ("colombia", "CO", -73.1, 4.6),
    ("thailand", "TH", 101.0, 15.1),
    ("malaysia", "MY", 109.7, 3.8),
    ("portugal", "PT", -8.2, 39.6),
    ("ukraine", "UA", 31.2, 49.0),
    ("lebanon", "LB", 35.9, 33.9),
    ("somalia", "SO", 46.2, 5.2),
    ("nigeria", "NG", 8.1, 9.6),
    ("germany", "DE", 10.4, 51.2),
    ("romania", "RO", 24.9, 45.9),
    ("belarus", "BY", 27.9, 53.7),
    ("moldova", "MD", 28.4, 47.2),
    ("georgia", "GE", 43.4, 42.2),
    ("armenia", "AM", 45.0, 40.2),
    ("belgium", "BE", 4.5, 50.6),
    ("finland", "FI", 25.7, 64.5),
    ("denmark", "DK", 9.5, 56.0),
    ("ireland", "IE", -8.2, 53.2),
    ("austria", "AT", 14.1, 47.6),
    ("hungary", "HU", 19.5, 47.2),
    ("ecuador", "EC", -78.2, -1.4),
    ("bolivia", "BO", -64.7, -16.3),
    ("vietnam", "VN", 106.3, 16.2),
    ("myanmar", "MM", 96.7, 21.9),
    ("tunisia", "TN", 9.6, 34.1),
    ("algeria", "DZ", 2.6, 28.2),
    ("morocco", "MA", -6.9, 31.8),
    ("czechia", "CZ", 15.5, 49.8),
    ("russia", "RU", 96.7, 61.5),
    ("taiwan", "TW", 121.0, 23.7),
    ("israel", "IL", 34.9, 31.5),
    ("turkey", "TR", 35.2, 39.1),
    ("france", "FR", 2.5, 46.6),
    ("poland", "PL", 19.4, 52.1),
    ("greece", "GR", 22.0, 39.1),
    ("serbia", "RS", 20.8, 44.0),
    ("sweden", "SE", 15.6, 62.2),
    ("norway", "NO", 8.5, 61.5),
    ("canada", "CA", -106.3, 56.1),
    ("mexico", "MX", -102.5, 23.6),
    ("brazil", "BR", -51.9, -10.8),
    ("jordan", "JO", 36.2, 31.3),
    ("china", "CN", 104.2, 35.9),
    ("japan", "JP", 138.3, 36.2),
    ("india", "IN", 79.6, 22.6),
    ("syria", "SY", 38.5, 35.0),
    ("yemen", "YE", 48.5, 15.6),
    ("egypt", "EG", 30.8, 26.8),
    ("libya", "LY", 17.2, 27.0),
    ("sudan", "SD", 30.2, 16.0),
    ("kenya", "KE", 37.9, 0.2),
    ("niger", "NE", 8.1, 17.6),
    ("congo", "CG", 15.8, -0.7),
    ("italy", "IT", 12.6, 42.8),
    ("spain", "ES", -3.7, 40.2),
    ("haiti", "HT", -72.3, 19.1),
    ("chile", "CL", -71.5, -35.7),
    ("nepal", "NP", 84.1, 28.4),
    ("qatar", "QA", 51.2, 25.3),
    ("iran", "IR", 53.7, 32.4),
    ("iraq", "IQ", 43.7, 33.2),
    ("gaza", "PS", 34.4, 31.4),
    ("mali", "ML", -3.5, 17.6),
    ("chad", "TD", 18.7, 15.5),
    ("cuba", "CU", -79.0, 21.5),
    ("peru", "PE", -75.0, -9.2),
];

fn between<'a>(s: &'a str, a: &str, b: &str) -> Option<&'a str> {
    let i = s.find(a)? + a.len();
    let j = s[i..].find(b)? + i;
    Some(&s[i..j])
}

/// Strip CDATA, tags and the common entities from an RSS text node.
pub fn clean(s: Option<&str>) -> String {
    let mut t = s.unwrap_or("").replace("<![CDATA[", "").replace("]]>", "");
    // drop tags
    let mut out = String::with_capacity(t.len());
    let mut in_tag = false;
    for ch in t.drain(..) {
        match ch {
            '<' => in_tag = true,
            '>' => in_tag = false,
            c if !in_tag => out.push(c),
            _ => {}
        }
    }
    out.replace("&amp;", "&")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
        .replace("&quot;", "\"")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .trim()
        .to_string()
}

/// The first country named in the text (longest names first).
pub fn detect_country(hay: &str) -> Option<(&'static str, f64, f64)> {
    let hay = hay.to_lowercase();
    COUNTRIES
        .iter()
        .find(|(name, _, _, _)| hay.contains(name))
        .map(|(_, iso, lon, lat)| (*iso, *lon, *lat))
}

/// RSS dates are RFC 2822 (often with the obsolete "GMT"/"UT" zone names) or RFC 3339.
fn parse_pub_date(s: &str) -> Option<i64> {
    let s = s.trim();
    let normalized = ["GMT", "UTC", "UT", "Z"]
        .iter()
        .find_map(|z| {
            s.strip_suffix(z)
                .map(|head| format!("{} +0000", head.trim_end()))
        })
        .unwrap_or_else(|| s.to_string());
    // chrono rejects a weekday that does not match the date; sloppy feeds get one
    // wrong, so the last attempt drops the weekday (RFC 2822 allows omitting it).
    let without_weekday = normalized
        .split_once(", ")
        .map(|(_, rest)| rest.to_string())
        .unwrap_or_else(|| normalized.clone());
    chrono::DateTime::parse_from_rfc2822(s)
        .or_else(|_| chrono::DateTime::parse_from_rfc2822(&normalized))
        .or_else(|_| chrono::DateTime::parse_from_rfc2822(&without_weekday))
        .ok()
        .map(|t| t.timestamp())
        .or_else(|| {
            chrono::DateTime::parse_from_rfc3339(s)
                .ok()
                .map(|t| t.timestamp())
        })
}

/// Headlines from one feed's XML, each placed by coordinates or by country.
pub fn parse_items(xml: &str, feed: &Feed, now: i64) -> Vec<NewsRow> {
    let mut out = Vec::new();
    let mut per_country: std::collections::HashMap<&str, u32> = std::collections::HashMap::new();
    let mut rest = xml;
    while let Some(pos) = rest.find("<item") {
        let after = &rest[pos + 5..];
        // `<item>` or `<item ...>` only, not `<itemx`.
        if !after.starts_with('>') && !after.starts_with(' ') {
            rest = after;
            continue;
        }
        let block_end = after.find("</item>").unwrap_or(after.len());
        let block = &after[..block_end];
        rest = &after[block_end..];

        let title = clean(between(block, "<title>", "</title>"));
        if title.is_empty() {
            continue;
        }
        let link = {
            let l = clean(between(block, "<link>", "</link>"));
            if l.is_empty() {
                clean(between(block, "<guid", "</guid>"))
                    .trim_start_matches(|c| c != 'h')
                    .to_string()
            } else {
                l
            }
        };
        if !link.starts_with("http") {
            continue;
        }
        let published_at = between(block, "<pubDate>", "</pubDate>")
            .and_then(|p| parse_pub_date(p.trim()))
            .unwrap_or(now);
        let summary = clean(between(block, "<description>", "</description>"));

        let mut lat = None;
        let mut lon = None;
        let mut country: Option<String> = None;
        if feed.has_geo {
            let glat = clean(between(block, "<geo:lat>", "</geo:lat>"))
                .parse::<f64>()
                .ok();
            let glon = clean(between(block, "<geo:long>", "</geo:long>"))
                .parse::<f64>()
                .ok();
            if let (Some(a), Some(o)) = (glat, glon) {
                if a.is_finite() && o.is_finite() && !(a == 0.0 && o == 0.0) {
                    lat = Some(a);
                    lon = Some(o);
                }
            }
        }
        if lon.is_none() {
            if let Some((iso, clon, clat)) = detect_country(&format!("{title} {summary}")) {
                let n = per_country.entry(iso).or_insert(0);
                let angle = *n as f64 * 2.399963;
                let r = (0.15 * (*n as f64).sqrt()).min(1.4);
                lon = Some(clon + r * angle.cos());
                lat = Some(clat + r * angle.sin());
                *n += 1;
                country = Some(iso.to_string());
            }
        }
        out.push(NewsRow {
            url: link,
            source: feed.name.to_string(),
            headline: title,
            summary: if summary.is_empty() {
                None
            } else {
                Some(summary.chars().take(600).collect())
            },
            published_at,
            lat,
            lon,
            country,
            sentiment_label: None,
            site: None,
        });
    }
    out
}

/// The map layer events for the stored headlines that have a location.
pub fn events_for(rows: &[NewsRow], ids: &[(i64, String)]) -> Vec<MapEvent> {
    let id_of: std::collections::HashMap<&str, i64> =
        ids.iter().map(|(id, url)| (url.as_str(), *id)).collect();
    rows.iter()
        .filter_map(|r| {
            let (Some(lat), Some(lon)) = (r.lat, r.lon) else { return None };
            let id = *id_of.get(r.url.as_str())?;
            Some(MapEvent {
                key: id.to_string(),
                name: r.headline.clone(),
                lat,
                lon,
                observed_at: r.published_at,
                country: r.country.clone(),
                props: json!({
                    "headline": r.headline,
                    "source": r.source,
                    "site": r.site.clone().unwrap_or_else(|| r.source.clone()),
                    "published_at": r.published_at,
                    "url": r.url,
                    "sentiment_label": r.sentiment_label,
                    "location_precision": if r.country.is_some() { "country-anchor" } else { "exact" },
                }),
            })
        })
        .collect()
}

/// Fetch every feed one at a time (a dead feed contributes nothing), store the
/// headlines, and return the news layer events.
pub async fn fetch(client: reqwest::Client, db: Arc<Db>) -> Result<Vec<MapEvent>, LayerError> {
    let now = chrono::Utc::now().timestamp();
    let mut rows: Vec<NewsRow> = Vec::new();
    let mut ok = 0usize;
    for f in FEEDS {
        match get_text(&client, f.url).await {
            Ok(xml) => {
                rows.extend(parse_items(&xml, f, now));
                ok += 1;
            }
            Err(e) => tracing::debug!(feed = f.name, error = %e, "news: feed failed"),
        }
    }
    if ok == 0 {
        return Err(LayerError::Network("every news feed failed".into()));
    }
    // Feed names are the `source` of their rows (feeds.source FK).
    let mut names: Vec<&str> = rows.iter().map(|r| r.source.as_str()).collect();
    names.sort_unstable();
    names.dedup();
    for n in names {
        db.ensure_feed(n)
            .await
            .map_err(|e| LayerError::Db(e.to_string()))?;
    }
    // Only headlines from the last 3 days go in; older items from slow feeds are noise.
    rows.retain(|r| r.published_at > now - 3 * 86_400);
    let ids = upsert_news(&db, &rows).await?;
    tracing::info!(feeds = ok, headlines = rows.len(), "news: stored");
    Ok(events_for(&rows, &ids))
}

#[cfg(test)]
mod tests {
    use super::*;

    const XML: &str = r#"<?xml version="1.0"?><rss><channel><title>Feed</title>
      <item><title><![CDATA[Fighting flares in South Sudan capital]]></title><link>https://x/1</link><pubDate>Tue, 22 Sep 2026 10:00:00 GMT</pubDate><description>Clashes &amp; more</description></item>
      <item><title>Niger junta talks</title><link>https://x/2</link><pubDate>Mon, 22 Sep 2026 09:00:00 GMT</pubDate></item>
      <item><title>No place named here</title><link>https://x/3</link></item>
      <item><title>Missing link</title></item>
    </channel></rss>"#;

    #[test]
    fn parses_items_places_them_by_country_and_keeps_unplaced_headlines() {
        let rows = parse_items(XML, &feed("https://x", "Test"), 1_000);
        assert_eq!(rows.len(), 3, "the item without a link is dropped");
        assert_eq!(rows[0].headline, "Fighting flares in South Sudan capital");
        assert_eq!(
            rows[0].country.as_deref(),
            Some("SS"),
            "south sudan wins over sudan"
        );
        assert_eq!(rows[0].published_at, 1_790_071_200);
        assert_eq!(rows[0].summary.as_deref(), Some("Clashes & more"));
        assert_eq!(rows[1].country.as_deref(), Some("NE"), "niger, not nigeria");
        assert_eq!(
            rows[1].published_at, 1_790_067_600,
            "a wrong weekday (Mon for a Tuesday) still parses"
        );
        assert!(rows[2].country.is_none() && rows[2].lat.is_none());
        assert_eq!(rows[2].published_at, 1_000, "no pubDate falls back to now");
    }

    #[test]
    fn gdacs_geo_items_are_exact_and_events_are_keyed_by_the_row_id() {
        let xml = r#"<rss><item><title>Earthquake near Sumatra</title><link>https://g/1</link><geo:lat>3.1</geo:lat><geo:long>96.2</geo:long></item></rss>"#;
        let rows = parse_items(
            xml,
            &Feed {
                url: "u",
                name: "GDACS",
                has_geo: true,
            },
            5,
        );
        assert_eq!((rows[0].lat, rows[0].lon), (Some(3.1), Some(96.2)));
        let events = events_for(&rows, &[(42, "https://g/1".into())]);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].key, "42");
        assert_eq!(events[0].props["location_precision"], "exact");
        assert_eq!(events[0].props["site"], "GDACS");
    }

    #[test]
    fn country_detection_prefers_the_longest_name_and_clean_strips_markup() {
        assert_eq!(
            detect_country("Talks in the Democratic Republic of the Congo").map(|c| c.0),
            Some("CD")
        );
        assert_eq!(detect_country("Congo river").map(|c| c.0), Some("CG"));
        assert_eq!(detect_country("nothing"), None);
        assert_eq!(clean(Some("<![CDATA[A &amp; <b>B</b>]]>")), "A & B");
    }
}
