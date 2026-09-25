//! singjupost transcripts: a third, independent transcript site. Its article splits
//! into blocks that general readability extraction keeps only in part, so it has a
//! site parser like Factbase (spec 0017: "counts use only the extracted main text or a
//! site parser"): the paragraphs after the TRANSCRIPT marker, each speaker label
//! (`**DONALD TRUMP:**`) opening that speaker's segment, section headings skipped.
use super::transcript::Segment;
use crate::feeds::FeedError;

/// Plain text of an HTML fragment: tags dropped, the common entities decoded.
pub fn html_text(fragment: &str) -> String {
    let mut out = String::with_capacity(fragment.len());
    let mut in_tag = false;
    for c in fragment.chars() {
        match c {
            '<' => in_tag = true,
            '>' => in_tag = false,
            c if !in_tag => out.push(c),
            _ => {}
        }
    }
    let mut s = out;
    for (from, to) in [
        ("&#8217;", "\u{2019}"),
        ("&#8216;", "\u{2018}"),
        ("&#8220;", "\u{201c}"),
        ("&#8221;", "\u{201d}"),
        ("&#8211;", "\u{2013}"),
        ("&#8212;", "\u{2014}"),
        ("&#8230;", "\u{2026}"),
        ("&#039;", "'"),
        ("&#39;", "'"),
        ("&quot;", "\""),
        ("&nbsp;", " "),
        ("&lt;", "<"),
        ("&gt;", ">"),
        ("&amp;", "&"),
    ] {
        s = s.replace(from, to);
    }
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// The transcript's speaker segments, in order.
pub fn parse_transcript(html: &str) -> Result<Vec<Segment>, FeedError> {
    let body = html
        .find("nv-content-wrap entry-content")
        .or_else(|| html.find("entry-content"))
        .map(|i| &html[i..])
        .ok_or_else(|| FeedError::Parse("no article body".into()))?;
    let mut out: Vec<Segment> = Vec::new();
    let mut started = false;
    let mut speaker: Option<String> = None;
    let mut rest = body;
    // A paragraph (`<p>` or `<p class=...>`, never `<picture>`) or a section heading.
    while let Some(open) = ["<p>", "<p ", "<h2"]
        .iter()
        .filter_map(|t| rest.find(t))
        .min()
    {
        let heading = rest[open..].starts_with("<h2");
        let close_tag = if heading { "</h2>" } else { "</p>" };
        let Some(close) = rest[open..].find(close_tag).map(|c| open + c) else {
            break;
        };
        let inner_start = rest[open..close]
            .find('>')
            .map(|g| open + g + 1)
            .unwrap_or(close);
        let text = html_text(&rest[inner_start..close]);
        rest = &rest[close + close_tag.len()..];
        if text.starts_with("Related Posts") || text.starts_with("Want a summary") {
            break;
        }
        if !started {
            started = text.contains("TRANSCRIPT");
            continue;
        }
        if heading || text.is_empty() {
            continue;
        }
        let spoken = match text.strip_prefix("**").and_then(|t| t.split_once(":**")) {
            Some((label, said)) => {
                speaker = Some(label.trim().to_string());
                said.trim().to_string()
            }
            None => text,
        };
        if speaker.is_some() && !spoken.is_empty() {
            out.push(Segment {
                speaker: speaker.clone(),
                start_secs: 0,
                text: spoken,
            });
        }
    }
    if out.is_empty() {
        return Err(FeedError::Parse("no transcript paragraphs".into()));
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sources::transcript::{count, count_in, words, UN_2026_COUNTS};

    const UN_2026: &str = include_str!("../../../../tests/fixtures/singjupost/un-2026-09-22.html");

    #[test]
    fn the_speaker_paragraphs_count_exactly_like_factbase_and_the_captions() {
        let segs = parse_transcript(UN_2026).unwrap();
        assert!(segs
            .iter()
            .all(|s| s.speaker.as_deref() == Some("DONALD TRUMP")));
        for (word, n) in UN_2026_COUNTS {
            assert_eq!(count_in(&segs, Some("Donald Trump"), word), n, "{word}");
        }
    }

    #[test]
    fn counting_the_whole_page_differs_from_the_transcript() {
        // The editor's note, headings, titles and menus inflate the raw page (acceptance Part 2).
        let raw = words(&html_text(UN_2026));
        let differs = UN_2026_COUNTS.iter().any(|(w, n)| count(&raw, w) != *n);
        assert!(differs);
        assert!(count(&raw, "iran") > 15);
    }
}
