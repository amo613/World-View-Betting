//! The Truth Social mirror (`truthsocial_mirror`, spec 0017 AC-8): the RSS feed of
//! trumpstruth.org, about 100 posts covering a week. Own posts, quote posts and
//! reposts count; replies do not. A repost opens with "RT ", a reply with a mention
//! (the Mastodon reply form Truth Social keeps). Each post counts once, by its Truth
//! Social id, when its timestamp lies inside the market window.
use std::collections::HashSet;
use std::time::Duration;

use async_trait::async_trait;

use crate::feeds::{now_secs, FeedAdapter, FeedError, FeedReading};
use crate::layers::news::clean;

pub const SOURCE: &str = "truthsocial_mirror";
pub const FEED_URL: &str = "https://www.trumpstruth.org/feed";
/// The mirror serves browsers; a bare client agent risks a refusal.
const USER_AGENT: &str =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/127.0 Safari/537.36";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PostKind {
    Own,
    Repost,
    Reply,
}

impl PostKind {
    /// Own posts, quote posts and reposts count; replies never (AC-8).
    pub fn counts(self) -> bool {
        self != PostKind::Reply
    }

    pub fn label(self) -> &'static str {
        match self {
            PostKind::Own => "own",
            PostKind::Repost => "repost",
            PostKind::Reply => "reply",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Post {
    /// The Truth Social status id (`truth:originalId`): one post, however often seen.
    pub id: String,
    /// The mirror's status page.
    pub url: String,
    /// The post on truthsocial.com.
    pub original_url: String,
    /// `pubDate`, unix seconds.
    pub published_at: i64,
    pub kind: PostKind,
    /// The post text without markup.
    pub text: String,
    /// The item exactly as served: the evidence copy.
    pub raw: String,
}

fn between<'a>(s: &'a str, a: &str, b: &str) -> Option<&'a str> {
    let i = s.find(a)? + a.len();
    let j = s[i..].find(b)? + i;
    Some(&s[i..j])
}

fn cdata(s: &str) -> &str {
    let t = s.trim();
    t.strip_prefix("<![CDATA[")
        .and_then(|x| x.strip_suffix("]]>"))
        .unwrap_or(t)
}

/// A post's kind from its content: "RT " opens a repost, a mention opens a reply.
pub fn kind_of(description_html: &str) -> PostKind {
    let body = description_html.trim_start();
    let body = body.strip_prefix("<p>").unwrap_or(body).trim_start();
    if body.starts_with("RT ") {
        PostKind::Repost
    } else if body.starts_with("<span class=\"h-card\">") || body.starts_with('@') {
        PostKind::Reply
    } else {
        PostKind::Own
    }
}

/// Every item of the feed. An item without its id or date fails the whole parse: a
/// changed format must stop the count, never undercount it.
pub fn parse_feed(xml: &str) -> Result<Vec<Post>, FeedError> {
    if !xml.contains("<rss") {
        return Err(FeedError::Parse("not an RSS feed".into()));
    }
    let mut out = Vec::new();
    let mut rest = xml;
    while let Some(i) = rest.find("<item>") {
        let after = &rest[i..];
        let end = after
            .find("</item>")
            .ok_or_else(|| FeedError::Parse("an item is not closed".into()))?
            + "</item>".len();
        let item = &after[..end];
        rest = &after[end..];
        let id = between(item, "<truth:originalId>", "</truth:originalId>")
            .map(|s| cdata(s).to_string())
            .filter(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()));
        let published_at = between(item, "<pubDate>", "</pubDate>")
            .and_then(|d| chrono::DateTime::parse_from_rfc2822(d.trim()).ok())
            .map(|d| d.timestamp());
        let (Some(id), Some(published_at)) = (id, published_at) else {
            return Err(FeedError::Parse(format!(
                "item {} has no post id or no date",
                out.len() + 1
            )));
        };
        let description = between(item, "<description>", "</description>")
            .map(cdata)
            .unwrap_or("");
        out.push(Post {
            url: between(item, "<link>", "</link>")
                .map(|s| cdata(s).to_string())
                .unwrap_or_default(),
            original_url: between(item, "<truth:originalUrl>", "</truth:originalUrl>")
                .map(|s| cdata(s).to_string())
                .unwrap_or_default(),
            kind: kind_of(description),
            text: clean(Some(description)),
            raw: item.to_string(),
            id,
            published_at,
        });
    }
    Ok(out)
}

/// The posts that count inside `[start, end)`: each id once, replies never.
pub fn count_in_window<'a>(posts: impl IntoIterator<Item = &'a Post>, start: i64, end: i64) -> i64 {
    posts
        .into_iter()
        .filter(|p| p.kind.counts() && p.published_at >= start && p.published_at < end)
        .map(|p| p.id.as_str())
        .collect::<HashSet<_>>()
        .len() as i64
}

/// A binding's query names its window as `<start>..<end>` (unix seconds).
pub fn window_query(start: i64, end: i64) -> String {
    format!("{start}..{end}")
}

pub fn parse_window(query: &str) -> Option<(i64, i64)> {
    let (a, b) = query.trim().split_once("..")?;
    let (start, end) = (a.parse().ok()?, b.parse().ok()?);
    (start < end).then_some((start, end))
}

/// The feed over HTTP, and the registry adapter the publish probe uses: the count
/// of the window in the feed right now. The keeper's count comes from the stored
/// evidence instead, so a post deleted later still counts (AC-8).
pub struct TruthSocialAdapter {
    client: reqwest::Client,
}

impl Default for TruthSocialAdapter {
    fn default() -> Self {
        Self::new()
    }
}

impl TruthSocialAdapter {
    pub fn new() -> Self {
        Self {
            client: reqwest::Client::builder()
                .user_agent(USER_AGENT)
                .timeout(Duration::from_secs(20))
                .build()
                .expect("reqwest client"),
        }
    }

    pub async fn posts(&self) -> Result<Vec<Post>, FeedError> {
        let resp = self
            .client
            .get(FEED_URL)
            .send()
            .await
            .map_err(|e| FeedError::Http(e.to_string()))?;
        let status = resp.status();
        if !status.is_success() {
            return Err(FeedError::Http(format!("{FEED_URL} answered {status}")));
        }
        let body = resp
            .text()
            .await
            .map_err(|e| FeedError::Http(e.to_string()))?;
        parse_feed(&body)
    }
}

#[async_trait]
impl FeedAdapter for TruthSocialAdapter {
    fn source_id(&self) -> &str {
        SOURCE
    }

    async fn fetch(&self, query: &str) -> Result<FeedReading, FeedError> {
        let (start, end) = parse_window(query)
            .ok_or_else(|| FeedError::Parse(format!("not a window: {query}")))?;
        let posts = self.posts().await?;
        Ok(FeedReading {
            value: count_in_window(&posts, start, end),
            observed_at: now_secs(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const FIXTURE: &str = include_str!("../../../../tests/fixtures/truthsocial_mirror/feed.xml");
    // US Eastern days (EDT, UTC-4) around the fixture's items.
    const SEP23_ET: (i64, i64) = (1_790_136_000, 1_790_222_400); // 2026-09-23T04:00Z .. 09-24T04:00Z
    const SEP24_ET: (i64, i64) = (1_790_222_400, 1_790_308_800);

    #[test]
    fn the_window_constants_are_the_eastern_days() {
        let at = |s: &str| chrono::DateTime::parse_from_rfc3339(s).unwrap().timestamp();
        assert_eq!(
            SEP23_ET,
            (at("2026-09-23T04:00:00Z"), at("2026-09-24T04:00:00Z"))
        );
        assert_eq!(SEP24_ET.1, at("2026-09-25T04:00:00Z"));
    }

    #[test]
    fn parses_every_item_with_id_date_and_kind() {
        let posts = parse_feed(FIXTURE).unwrap();
        assert_eq!(posts.len(), 11);
        let reply = posts.iter().find(|p| p.url.ends_with("/41874")).unwrap();
        assert_eq!(reply.kind, PostKind::Reply);
        assert_eq!(reply.id, "117326300000000001");
        let repost = posts.iter().find(|p| p.url.ends_with("/41866")).unwrap();
        assert_eq!(repost.kind, PostKind::Repost);
        assert!(repost.text.starts_with("RT @realDonaldTrump"));
        let own = posts.iter().find(|p| p.url.ends_with("/41873")).unwrap();
        assert_eq!(own.kind, PostKind::Own);
        assert_eq!(own.id, "117326213046216794");
        assert_eq!(
            own.original_url,
            "https://truthsocial.com/@realDonaldTrump/117326213046216794"
        );
        assert_eq!(
            own.published_at,
            chrono::DateTime::parse_from_rfc3339("2026-09-24T13:18:56Z")
                .unwrap()
                .timestamp()
        );
        assert!(own.raw.starts_with("<item>") && own.raw.ends_with("</item>"));
        // Media only posts carry no text but are the account's own posts.
        let media = posts.iter().find(|p| p.url.ends_with("/41857")).unwrap();
        assert_eq!(media.kind, PostKind::Own);
    }

    #[test]
    fn counts_own_posts_and_reposts_but_never_the_reply_per_eastern_day() {
        let posts = parse_feed(FIXTURE).unwrap();
        // Sep 24 ET: 41873, 41866 (RT), 41867 (RT), 41871, 41864, 41857; the reply 41874 is out.
        assert_eq!(count_in_window(&posts, SEP24_ET.0, SEP24_ET.1), 6);
        // Sep 23 ET: 41856 (01:51Z), 41854 (00:21Z), 41845 (04:04Z); 41844 (03:53Z) is Sep 22 ET.
        assert_eq!(count_in_window(&posts, SEP23_ET.0, SEP23_ET.1), 3);
    }

    #[test]
    fn a_post_seen_twice_counts_once() {
        let mut posts = parse_feed(FIXTURE).unwrap();
        let again = posts[1].clone();
        posts.push(again);
        assert_eq!(count_in_window(&posts, SEP24_ET.0, SEP24_ET.1), 6);
    }

    #[test]
    fn a_changed_format_fails_instead_of_undercounting() {
        let broken = FIXTURE.replacen("<truth:originalId>", "<truth:id>", 1);
        assert!(matches!(parse_feed(&broken), Err(FeedError::Parse(_))));
        assert!(matches!(
            parse_feed("<html>blocked</html>"),
            Err(FeedError::Parse(_))
        ));
    }

    #[test]
    fn kinds_follow_the_content_opening() {
        assert_eq!(
            kind_of("<p>RT <span class=\"h-card\">@x</span>text</p>"),
            PostKind::Repost
        );
        assert_eq!(
            kind_of("<p><span class=\"h-card\"><a>@<span>x</span></a></span> hi</p>"),
            PostKind::Reply
        );
        assert_eq!(kind_of("<p>Make America Great</p>"), PostKind::Own);
        assert_eq!(kind_of(""), PostKind::Own);
    }

    #[test]
    fn windows_round_trip_and_reject_empty_ranges() {
        assert_eq!(parse_window(&window_query(10, 20)), Some((10, 20)));
        assert_eq!(parse_window("20..10"), None);
        assert_eq!(parse_window("x..10"), None);
    }
}
