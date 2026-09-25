//! Roll Call Factbase transcripts (`factbase`, spec 0017 AC-7): speaker segmented, the
//! first source of a mention market. Each segment is a speaker in
//! `<h2 class="text-md inline">`, a time range such as `00:00:00-00:00:45`, and its text
//! in the `leading-loose` div. The slug is found with the search, then date checked.
use std::time::Duration;

use super::transcript::Segment;
use crate::feeds::FeedError;

pub const SOURCE: &str = "factbase";
pub const BASE: &str = "https://rollcall.com/factbase/trump/transcript/";
const USER_AGENT: &str =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/127.0 Safari/537.36";

fn after<'a>(s: &'a str, marker: &str) -> Option<&'a str> {
    s.find(marker).map(|i| &s[i + marker.len()..])
}

/// "00:01:30-00:02:05 (35 sec)" gives 90.
fn start_secs(range: &str) -> Option<u32> {
    let hms = range.trim().split('-').next()?;
    let mut parts = hms.split(':').map(|p| p.trim().parse::<u32>().ok());
    let (h, m, s) = (parts.next()??, parts.next()??, parts.next()??);
    Some(h * 3_600 + m * 60 + s)
}

/// Decode the entities a Factbase text carries.
fn unescape(s: &str) -> String {
    let mut out = s
        .replace("&#039;", "'")
        .replace("&#39;", "'")
        .replace("&quot;", "\"")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&nbsp;", " ");
    out = out.replace("&amp;", "&");
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Every segment of a transcript page, in order. A page without segments fails: a
/// changed layout must stop the count, never read as silence.
pub fn parse_transcript(html: &str) -> Result<Vec<Segment>, FeedError> {
    const SPEAKER: &str = "<h2 class=\"text-md inline\">";
    const RANGE: &str = "<span class=\"text-xs text-gray-600 inline ml-2\">";
    const TEXT: &str = "leading-loose\">";
    let mut out = Vec::new();
    let mut rest = html;
    while let Some(head) = after(rest, SPEAKER) {
        let speaker_end = head
            .find("</h2>")
            .ok_or_else(|| FeedError::Parse("an unclosed speaker".into()))?;
        let speaker = unescape(&head[..speaker_end]);
        // The text block of this segment comes before the next speaker heading.
        let next = head[speaker_end..]
            .find(SPEAKER)
            .map(|i| speaker_end + i)
            .unwrap_or(head.len());
        let block = &head[speaker_end..next];
        let start = after(block, RANGE)
            .and_then(|r| r.split('<').next())
            .and_then(start_secs)
            .unwrap_or(0);
        let text = after(block, TEXT)
            .and_then(|t| t.find("</div>").map(|e| &t[..e]))
            .ok_or_else(|| FeedError::Parse(format!("segment {} has no text", out.len() + 1)))?;
        out.push(Segment {
            speaker: Some(speaker),
            start_secs: start,
            text: unescape(text),
        });
        rest = &head[next..];
    }
    if out.is_empty() {
        return Err(FeedError::Parse(
            "no transcript segments on the page".into(),
        ));
    }
    Ok(out)
}

/// The transcript at a Factbase URL (plain HTTP, 200 in the live test).
pub async fn fetch(url: &str) -> Result<(Vec<Segment>, String), FeedError> {
    if !url.starts_with(BASE) {
        return Err(FeedError::Parse(format!(
            "not a Factbase transcript URL: {url}"
        )));
    }
    let client = reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|e| FeedError::Http(e.to_string()))?;
    let resp = client
        .get(url)
        .send()
        .await
        .map_err(|e| FeedError::Http(e.to_string()))?;
    if !resp.status().is_success() {
        return Err(FeedError::Http(format!(
            "Factbase answered {}",
            resp.status()
        )));
    }
    let body = resp
        .text()
        .await
        .map_err(|e| FeedError::Http(e.to_string()))?;
    Ok((parse_transcript(&body)?, body))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sources::transcript::{count_in, UN_2026_COUNTS};

    const UN_2026: &str = include_str!("../../../../tests/fixtures/factbase/un-2026-09-22.html");

    #[test]
    fn parses_the_un_speech_into_speaker_segments_with_times() {
        let segs = parse_transcript(UN_2026).unwrap();
        assert_eq!(segs.len(), 80);
        assert!(segs
            .iter()
            .all(|s| s.speaker.as_deref() == Some("Donald Trump")));
        assert_eq!(segs[0].start_secs, 0);
        assert!(segs[0]
            .text
            .starts_with("Thank you very much. Mr. President"));
        assert!(segs.windows(2).all(|w| w[0].start_secs <= w[1].start_secs));
    }

    #[test]
    fn counts_the_un_speech_words_by_code() {
        let segs = parse_transcript(UN_2026).unwrap();
        for (word, n) in UN_2026_COUNTS {
            assert_eq!(count_in(&segs, Some("Donald Trump"), word), n, "{word}");
        }
    }

    #[test]
    fn a_changed_layout_fails_instead_of_counting_nothing() {
        assert!(parse_transcript("<html><body>moved</body></html>").is_err());
        assert_eq!(start_secs("00:01:30-00:02:05 (35 sec)"), Some(90));
        assert_eq!(start_secs("x"), None);
    }
}
