//! OSINT channels (spec 0019 AC-22): the public web previews (t.me/s/<channel>) of a
//! curated list of Telegram channels, each tagged by the bloc it speaks for, as the
//! `osint` layer: the last day's posts at the country a post names, else at the
//! channel's home. The optimistic resolver may cite matching posts as evidence, but
//! a post never decides alone (agent::judge requires a cited item that is not one).
//! Parsers are pure and tested.
use std::sync::Arc;

use serde_json::json;

use crate::db::Db;
use crate::layers::{get_text, LayerError, MapEvent};

/// The domain every post's evidence row carries (the judge's "never alone" test).
pub const DOMAIN: &str = "t.me";

/// The channels: handle, the bloc it speaks for, and its home country (ISO2).
pub const CHANNELS: [(&str, &str, Option<&str>); 11] = [
    ("intelslava", "Russia", Some("RU")),
    ("rybar", "Russia", Some("RU")),
    ("militarysummary", "Russia", Some("RU")),
    ("DeepStateUA", "Ukraine", Some("UA")),
    ("UkraineNow", "Ukraine", Some("UA")),
    ("wartranslated", "Ukraine", Some("UA")),
    ("idfofficial", "Israel", Some("IL")),
    ("QudsNen", "Palestine", Some("PS")),
    ("Middle_East_Spectator", "Axis leaning", None),
    ("CIG_telegram", "Aggregator", None),
    ("insiderpaper", "Western news", Some("US")),
];

/// The layer keeps posts this recent.
const LAYER_SECS: i64 = 24 * 3_600;

/// One public post.
#[derive(Debug, Clone, PartialEq)]
pub struct Post {
    /// "channel/123", the post's address on t.me.
    pub id: String,
    pub text: String,
    pub posted: i64,
}

fn strip(html: &str) -> String {
    let mut out = String::new();
    let mut in_tag = false;
    let html = html.replace("<br/>", " ").replace("<br>", " ");
    for c in html.chars() {
        match c {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => out.push(c),
            _ => {}
        }
    }
    out.replace("&amp;", "&")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&nbsp;", " ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// The posts of a channel preview page.
pub fn parse(html: &str) -> Vec<Post> {
    html.split("tgme_widget_message_wrap")
        .skip(1)
        .filter_map(|chunk| {
            let id = chunk
                .split("data-post=\"")
                .nth(1)?
                .split('"')
                .next()?
                .to_string();
            let body = chunk.split("js-message_text").nth(1)?;
            let body = &body[body.find('>')? + 1..];
            let text = strip(body.split("</div>").next()?);
            let posted = chunk
                .split("<time datetime=\"")
                .nth(1)?
                .split('"')
                .next()
                .and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok())?
                .timestamp();
            (!text.is_empty()).then_some(Post { id, text, posted })
        })
        .collect()
}

/// A post's map row: at the country it names, else at the channel's home.
pub fn post_event(post: &Post, bloc: &str, home: Option<&str>) -> Option<MapEvent> {
    let geo = crate::geo::countries();
    let (iso, placed) = match geo.iso_named(&post.text) {
        Some(iso) => (iso, "named"),
        None => (home?, "home"),
    };
    let (lon, lat) = geo.center_of(iso)?;
    let channel = post.id.split('/').next().unwrap_or_default();
    let text: String = post.text.chars().take(280).collect();
    Some(MapEvent {
        key: post.id.clone(),
        name: format!("{channel}: {}", text.chars().take(80).collect::<String>()),
        lat,
        lon,
        observed_at: post.posted,
        country: Some(iso.to_string()),
        props: json!({
            "channel": channel,
            "bloc": bloc,
            "text": text,
            "posted": post.posted,
            "placed": placed,
            "url": format!("https://t.me/{}", post.id),
            "source": "Telegram public preview",
        }),
    })
}

/// The `osint` layer: every channel's last day of posts, a page each, 2 s apart.
pub async fn fetch_layer(
    client: reqwest::Client,
    _db: Arc<Db>,
) -> Result<Vec<MapEvent>, LayerError> {
    let now = chrono::Utc::now().timestamp();
    let mut out = Vec::new();
    let mut last_err = None;
    for (i, (channel, bloc, home)) in CHANNELS.iter().enumerate() {
        if i > 0 {
            tokio::time::sleep(std::time::Duration::from_secs(2)).await;
        }
        match get_text(&client, &format!("https://t.me/s/{channel}")).await {
            Ok(html) => out.extend(
                parse(&html)
                    .iter()
                    .filter(|p| now - p.posted <= LAYER_SECS)
                    .filter_map(|p| post_event(p, bloc, *home)),
            ),
            Err(e) => last_err = Some(e),
        }
    }
    match (out.is_empty(), last_err) {
        (true, Some(e)) => Err(e),
        _ => Ok(out),
    }
}

/// The significant words of a query (4 letters or more, lower case).
pub fn words(q: &str) -> Vec<String> {
    q.to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| w.chars().count() >= 4)
        .map(str::to_string)
        .collect()
}

/// Whether a post matches a query: two of its words (or its only word).
pub fn matches(text: &str, query_words: &[String]) -> bool {
    let t = text.to_lowercase();
    let hits = query_words
        .iter()
        .filter(|w| t.contains(w.as_str()))
        .count();
    hits >= query_words.len().min(2) && hits > 0
}

#[cfg(test)]
mod tests {
    use super::*;

    const PAGE: &str = r#"<div class="tgme_widget_message_wrap js-widget_message_wrap"><div class="tgme_widget_message text_not_supported_wrap js-widget_message" data-post="rybar/7123" data-view="x">
      <div class="tgme_widget_message_text js-message_text" dir="auto">Strikes reported near <b>Kharkiv</b> overnight;<br/>air defence active in Ukraine &amp; Belgorod.</div>
      <div class="tgme_widget_message_footer"><a class="tgme_widget_message_date" href="https://t.me/rybar/7123"><time datetime="2026-09-26T10:17:00+00:00" class="time">10:17</time></a></div></div></div>
      <div class="tgme_widget_message_wrap js-widget_message_wrap"><div class="tgme_widget_message" data-post="rybar/7124">
      <div class="tgme_widget_message_text js-message_text" dir="auto">Daily summary.</div>
      <time datetime="2026-09-26T11:00:00+00:00"></time></div></div>"#;

    #[test]
    fn reads_posts_of_a_preview_page() {
        let p = parse(PAGE);
        assert_eq!(p.len(), 2);
        assert_eq!(p[0].id, "rybar/7123");
        assert_eq!(
            p[0].text,
            "Strikes reported near Kharkiv overnight; air defence active in Ukraine & Belgorod."
        );
        assert_eq!(p[0].posted, 1_790_417_820);
    }

    #[test]
    fn places_a_post_where_it_points_else_at_home() {
        let p = parse(PAGE);
        let named = post_event(&p[0], "Russia", Some("RU")).unwrap();
        assert_eq!(named.country.as_deref(), Some("UA"));
        assert_eq!(named.props["placed"], "named");
        assert_eq!(named.props["url"], "https://t.me/rybar/7123");
        let home = post_event(&p[1], "Russia", Some("RU")).unwrap();
        assert_eq!(home.country.as_deref(), Some("RU"));
        assert!(post_event(&p[1], "Aggregator", None).is_none());
    }

    #[test]
    fn a_post_matches_two_query_words() {
        let q = words("Will Russia strike Kharkiv power plants?");
        assert!(matches("Strikes reported near Kharkiv; Russia denies", &q));
        assert!(!matches("Kharkiv weather today", &q));
        assert!(matches("Elections called", &words("elections")));
    }
}
