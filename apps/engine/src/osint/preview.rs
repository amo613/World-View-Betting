//! The keyless public preview of a Telegram channel (`https://t.me/s/<handle>`, spec
//! 0021): the channel's title and verified badge, and per post its number, time, text,
//! rounded view count and the linked channel it was forwarded from. Pure and tested
//! against the real markup of 2026-09-27.

/// One preview page.
#[derive(Debug, Clone, PartialEq)]
pub struct Page {
    pub title: Option<String>,
    pub verified: bool,
    pub posts: Vec<Post>,
}

/// One post of the page. `text` is empty for a media only post (its number still moves
/// the cursor).
#[derive(Debug, Clone, PartialEq)]
pub struct Post {
    pub id: i64,
    pub text: String,
    pub posted: i64,
    pub views: Option<i64>,
    /// Handle of the public channel the post was forwarded from, when linked.
    pub forwarded_from: Option<String>,
}

/// HTML to plain text: tags out, line breaks as spaces, the common entities decoded,
/// runs of white space collapsed.
pub fn strip(html: &str) -> String {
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
        .replace("&#036;", "$")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&nbsp;", " ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// A rounded view count (`845`, `9.71K`, `1.2M`) as a number.
pub fn views(s: &str) -> Option<i64> {
    let s = s.trim();
    let (num, mult) = match s.chars().last()? {
        'K' | 'k' => (&s[..s.len() - 1], 1_000.0),
        'M' | 'm' => (&s[..s.len() - 1], 1_000_000.0),
        _ => (s, 1.0),
    };
    let v: f64 = num.parse().ok()?;
    (v.is_finite() && v >= 0.0).then(|| (v * mult).round() as i64)
}

/// The text after `marker` up to the next `end`.
fn between<'a>(s: &'a str, marker: &str, end: &str) -> Option<&'a str> {
    let rest = &s[s.find(marker)? + marker.len()..];
    Some(&rest[..rest.find(end)?])
}

/// The handle of a `https://t.me/<handle>/<post>` link.
fn handle_of(url: &str) -> Option<String> {
    let path = url.split("t.me/").nth(1)?;
    let h = path.split(['/', '?', '"']).next()?.trim();
    (!h.is_empty() && h != "s").then(|| h.to_string())
}

pub fn parse(html: &str) -> Page {
    let title = between(
        html,
        "tgme_channel_info_header_title\"><span dir=\"auto\">",
        "</span>",
    )
    .map(strip)
    .filter(|t| !t.is_empty());
    let verified = html.contains("tgme_channel_info_header_labels\"><i class=\"verified-icon\"");
    let posts = html
        .split("tgme_widget_message_wrap")
        .skip(1)
        .filter_map(|chunk| {
            let post = between(chunk, "data-post=\"", "\"")?;
            let id: i64 = post.rsplit('/').next()?.parse().ok()?;
            let posted =
                chrono::DateTime::parse_from_rfc3339(between(chunk, "<time datetime=\"", "\"")?)
                    .ok()?
                    .timestamp();
            let text = chunk
                .split("js-message_text")
                .nth(1)
                .and_then(|b| b.find('>').map(|i| &b[i + 1..]))
                .and_then(|b| b.split("</div>").next())
                .map(strip)
                .unwrap_or_default();
            let views = between(chunk, "tgme_widget_message_views\">", "<").and_then(views);
            let forwarded_from = between(
                chunk,
                "tgme_widget_message_forwarded_from_name\" href=\"",
                "\"",
            )
            .and_then(handle_of);
            Some(Post {
                id,
                text,
                posted,
                views,
                forwarded_from,
            })
        })
        .collect();
    Page {
        title,
        verified,
        posts,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Trimmed from the real pages of @WatcherGuru and @CIG_telegram (2026-09-27).
    const PAGE: &str = r#"<div class="tgme_channel_info_header"><div class="tgme_channel_info_header_title"><span dir="auto">Watcher Guru</span></div><div class="tgme_channel_info_header_labels"><i class="verified-icon"> ✔</i></div></div>
      <div class="tgme_widget_message_wrap js-widget_message_wrap"><div class="tgme_widget_message text_not_supported_wrap js-widget_message" data-post="WatcherGuru/15241" data-view="x">
      <div class="tgme_widget_message_text js-message_text" dir="auto">JUST IN: 🇺🇸 Fed cuts rates by 25 bps &amp; signals more;<br/>markets rally.</div>
      <div class="tgme_widget_message_footer"><span class="tgme_widget_message_views">82.3K</span><span class="copyonly"> views</span><span class="tgme_widget_message_meta"><a class="tgme_widget_message_date" href="https://t.me/WatcherGuru/15241"><time datetime="2026-09-25T14:57:11+00:00" class="time">14:57</time></a></span></div></div></div>
      <div class="tgme_widget_message_wrap js-widget_message_wrap"><div class="tgme_widget_message js-widget_message" data-post="WatcherGuru/15242">
      <div class="tgme_widget_message_forwarded_from accent_color">Forwarded from&nbsp;<a class="tgme_widget_message_forwarded_from_name" href="https://t.me/tabzlive/105557"><span dir="auto">Tabz - Live News</span></a></div>
      <div class="tgme_widget_message_text js-message_text" dir="auto">Strikes near <b>Kharkiv</b>.</div>
      <span class="tgme_widget_message_views">9.71K</span><time datetime="2026-09-25T15:00:00+00:00"></time></div></div>
      <div class="tgme_widget_message_wrap js-widget_message_wrap"><div class="tgme_widget_message js-widget_message" data-post="WatcherGuru/15243">
      <a class="tgme_widget_message_photo_wrap" href="https://t.me/WatcherGuru/15243"></a>
      <span class="tgme_widget_message_views">1.2M</span><time datetime="2026-09-25T15:05:00+00:00"></time></div></div>"#;

    #[test]
    fn reads_the_channel_and_every_post_of_a_preview_page() {
        let p = parse(PAGE);
        assert_eq!(p.title.as_deref(), Some("Watcher Guru"));
        assert!(p.verified);
        assert_eq!(p.posts.len(), 3);
        assert_eq!(p.posts[0].id, 15241);
        assert_eq!(
            p.posts[0].text,
            "JUST IN: 🇺🇸 Fed cuts rates by 25 bps & signals more; markets rally."
        );
        assert_eq!(p.posts[0].posted, 1_790_348_231);
        assert_eq!(p.posts[0].views, Some(82_300));
        assert_eq!(p.posts[0].forwarded_from, None);
        assert_eq!(p.posts[1].forwarded_from.as_deref(), Some("tabzlive"));
        assert_eq!(p.posts[1].text, "Strikes near Kharkiv.");
        // A media only post keeps its number (the cursor moves past it) with no text.
        assert_eq!(
            (p.posts[2].id, p.posts[2].text.as_str(), p.posts[2].views),
            (15243, "", Some(1_200_000))
        );
    }

    #[test]
    fn a_page_without_posts_or_title_is_empty() {
        let p = parse("<html><body>Telegram: Contact @x</body></html>");
        assert_eq!(
            p,
            Page {
                title: None,
                verified: false,
                posts: vec![]
            }
        );
        assert_eq!(views("845"), Some(845));
        assert_eq!(views("x"), None);
    }
}
