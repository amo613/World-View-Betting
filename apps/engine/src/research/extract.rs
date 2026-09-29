//! The main text of an evidence page and its event date (spec 0017 evidence child):
//! the text comes from readability (picked over dom_smoothie by the fixture test: on
//! the singjupost page, whose article splits into two blocks, it kept the larger one,
//! 4,374 words against 1,047, and both kept the UCSB page whole; counts never use it,
//! they use site parsers), whitespace normalized; its sha256 is the evidence
//! row's `content_sha256`. The event date comes from JSON-LD `datePublished`, then
//! `article:published_time`, `time` tags, a date in the URL path, then the title and
//! the text. Evidence dated outside the market window is rejected (AC-10): a search
//! for the 2026 speech returned the 2025 one on UCSB in the live test.
use chrono::NaiveDate;
use url::Url;

/// The extracted page: its title, its main text and when the event it reports happened.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Extracted {
    pub title: String,
    pub text: String,
    pub event_date: Option<NaiveDate>,
}

fn normalize(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// The main text and title of a page.
pub fn main_text(html: &str, url: &Url) -> (String, String) {
    match readability::extractor::extract(&mut html.as_bytes(), url) {
        Ok(p) => (normalize(&p.title), normalize(&p.text)),
        Err(_) => (String::new(), String::new()),
    }
}

const MONTHS: [&str; 12] = [
    "january",
    "february",
    "march",
    "april",
    "may",
    "june",
    "july",
    "august",
    "september",
    "october",
    "november",
    "december",
];

/// A date at the start of `s`: ISO (`2026-09-22`, with or without a time) or a
/// written one (`September 22, 2026`, `Sept. 22, 2026`, `22 September 2026`).
fn date_in(s: &str) -> Option<NaiveDate> {
    let t = s.trim();
    // `get`, not `&t[..10]`: page text is any language, and byte 10 can sit inside a
    // character ("23 сентября 2026"), where slicing panics and ends the agent loop.
    if let Some(head) = t.get(..10) {
        if let Ok(d) = NaiveDate::parse_from_str(head, "%Y-%m-%d") {
            return Some(d);
        }
    }
    written_date(t)
}

fn month_of(word: &str) -> Option<u32> {
    let w = word.trim_end_matches('.').to_lowercase();
    if w.len() < 3 {
        return None;
    }
    MONTHS
        .iter()
        .position(|m| m.starts_with(&w) || (w == "sept" && *m == "september"))
        .map(|i| i as u32 + 1)
}

/// The first written date in a text ("September 22, 2026" or "22 September 2026").
fn written_date(s: &str) -> Option<NaiveDate> {
    let words: Vec<&str> = s
        .split(|c: char| c.is_whitespace() || c == ',')
        .filter(|w| !w.is_empty())
        .collect();
    for w in words.windows(3) {
        let num = |x: &str| {
            x.trim_end_matches(|c: char| !c.is_ascii_digit())
                .parse::<u32>()
                .ok()
        };
        if let (Some(m), Some(d), Some(y)) = (month_of(w[0]), num(w[1]), num(w[2])) {
            if (1900..2200).contains(&y) {
                if let Some(date) = NaiveDate::from_ymd_opt(y as i32, m, d) {
                    return Some(date);
                }
            }
        }
        if let (Some(d), Some(m), Some(y)) = (num(w[0]), month_of(w[1]), num(w[2])) {
            if (1900..2200).contains(&y) {
                if let Some(date) = NaiveDate::from_ymd_opt(y as i32, m, d) {
                    return Some(date);
                }
            }
        }
    }
    None
}

fn after<'a>(s: &'a str, marker: &str) -> Option<&'a str> {
    s.find(marker).map(|i| &s[i + marker.len()..])
}

/// A date in the URL path: `/2025/09/23/` or `/2026-09-22-` style.
fn url_date(url: &Url) -> Option<NaiveDate> {
    let parts: Vec<&str> = url
        .path()
        .split(['/', '-', '_'])
        .filter(|p| !p.is_empty())
        .collect();
    parts.windows(3).find_map(|w| {
        let y = w[0]
            .parse::<i32>()
            .ok()
            .filter(|y| (1990..2200).contains(y))?;
        let m = w[1].parse::<u32>().ok()?;
        let d = w[2].parse::<u32>().ok()?;
        (w[1].len() <= 2 && w[2].len() <= 2)
            .then(|| NaiveDate::from_ymd_opt(y, m, d))
            .flatten()
    })
}

/// The event date of a page, by the order of the spec.
pub fn event_date(html: &str, url: &Url, title: &str, text: &str) -> Option<NaiveDate> {
    let json_ld = after(html, "\"datePublished\"")
        .and_then(|r| after(r, "\""))
        .and_then(date_in);
    let meta = [
        "property=\"article:published_time\"",
        "name=\"article:published_time\"",
        "itemprop=\"datePublished\"",
        "property=\"dc:date\"",
        "name=\"pubdate\"",
        "name=\"date\"",
    ]
    .iter()
    .find_map(|m| {
        let i = html.find(m)?;
        // The content attribute sits in the same tag, before or after the marker.
        let start = html[..i].rfind('<')?;
        let end = i + html[i..].find('>')?;
        after(&html[start..end], "content=\"").and_then(date_in)
    });
    let time_tag = after(html, "<time")
        .and_then(|r| after(r, "datetime=\""))
        .and_then(date_in);
    json_ld
        .or(meta)
        .or(time_tag)
        .or_else(|| url_date(url))
        .or_else(|| written_date(title))
        .or_else(|| written_date(&text.chars().take(4_000).collect::<String>()))
}

/// Extract a page: its main text, title and event date.
pub fn extract(html: &str, url: &Url) -> Extracted {
    let (title, text) = main_text(html, url);
    let event_date = event_date(html, url, &title, &text);
    Extracted {
        title,
        text,
        event_date,
    }
}

/// Whether an event date lies inside the market window (start and end in unix
/// seconds). A date carries no time zone, so a day of slack on each side keeps a
/// report dated in another zone; a year off (the 2025 speech for a 2026 market) never passes.
pub fn in_window(date: NaiveDate, start: i64, end: i64) -> bool {
    let day = |t: i64| chrono::DateTime::from_timestamp(t, 0).map(|d| d.date_naive());
    match (day(start), day(end)) {
        (Some(a), Some(b)) => date >= a - chrono::Days::new(1) && date <= b + chrono::Days::new(1),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const UCSB_2025: &str =
        include_str!("../../../../tests/fixtures/evidence/ucsb-un-2025-09-23.html");
    const SINGJUPOST_2026: &str =
        include_str!("../../../../tests/fixtures/singjupost/un-2026-09-22.html");

    fn url(s: &str) -> Url {
        Url::parse(s).unwrap()
    }

    #[test]
    fn the_2025_speech_on_ucsb_is_dated_2025_and_rejected_for_a_2026_market() {
        let e = extract(UCSB_2025, &url("https://www.presidency.ucsb.edu/documents/remarks-the-united-nations-general-assembly-new-york-city-20"));
        assert_eq!(e.event_date, NaiveDate::from_ymd_opt(2025, 9, 23));
        assert!(e.title.contains("United Nations General Assembly"));
        // A market on the 2026 speech: Sep 21 to Sep 23, 2026 (UTC midnights).
        let (start, end) = (1_789_948_800, 1_790_121_600);
        assert!(!in_window(e.event_date.unwrap(), start, end));
        assert!(in_window(
            NaiveDate::from_ymd_opt(2026, 9, 22).unwrap(),
            start,
            end
        ));
    }

    #[test]
    fn the_extracted_text_is_the_article_not_the_page_chrome() {
        let e = extract(SINGJUPOST_2026, &url("https://singjupost.com/transcript-president-trump-addresses-the-81st-session-un-general-assembly/"));
        // Published the day after the speech: inside a window on the speech with its day of slack.
        assert_eq!(e.event_date, NaiveDate::from_ymd_opt(2026, 9, 23));
        assert!(e.text.contains("God bless the nations of the world"));
        // The page chrome (menus, related posts, footers) stays out: fewer words than the raw page.
        let raw = crate::sources::transcript::words(SINGJUPOST_2026).len();
        let main = crate::sources::transcript::words(&e.text).len();
        assert!(main > 4_000 && main < raw, "main {main}, raw {raw}");
    }

    #[test]
    fn dates_come_from_the_url_the_title_and_written_forms() {
        assert_eq!(
            url_date(&url("https://example.com/2025/09/23/story")),
            NaiveDate::from_ymd_opt(2025, 9, 23)
        );
        assert_eq!(
            url_date(&url("https://example.com/news/2026-09-22-un-speech")),
            NaiveDate::from_ymd_opt(2026, 9, 22)
        );
        assert_eq!(url_date(&url("https://example.com/2026/about")), None);
        assert_eq!(
            written_date("Remarks on September 22, 2026 in New York"),
            NaiveDate::from_ymd_opt(2026, 9, 22)
        );
        assert_eq!(
            written_date("On 22 Sept. 2026 the leaders met"),
            NaiveDate::from_ymd_opt(2026, 9, 22)
        );
        assert_eq!(written_date("no date here"), None);
        let html = r#"<script type="application/ld+json">{"@type":"NewsArticle","datePublished":"2026-09-23T10:00:00Z"}</script>"#;
        assert_eq!(
            event_date(html, &url("https://x.com/a"), "", ""),
            NaiveDate::from_ymd_opt(2026, 9, 23)
        );
        let meta =
            r#"<meta content="2026-09-21T08:00:00+00:00" property="article:published_time">"#;
        assert_eq!(
            event_date(meta, &url("https://x.com/a"), "", ""),
            NaiveDate::from_ymd_opt(2026, 9, 21)
        );
    }

    #[test]
    fn a_date_in_another_script_is_no_date_and_never_a_panic() {
        // Byte 10 of each falls inside a multi byte character.
        for s in [
            "23 сентября 2026",
            "2026年9月22日 星期二",
            "٢٠٢٦-٠٩-٢٢ مساء",
        ] {
            assert_eq!(date_in(s), None, "{s}");
        }
        let meta = r#"<meta property="article:published_time" content="23 сентября 2026">"#;
        assert_eq!(
            event_date(meta, &url("https://x.com/2026/09/22/a"), "", ""),
            NaiveDate::from_ymd_opt(2026, 9, 22),
            "falls through to the URL date"
        );
        assert_eq!(
            date_in("2026-09-22T10:00:00Z"),
            NaiveDate::from_ymd_opt(2026, 9, 22)
        );
    }
}
