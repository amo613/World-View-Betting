//! Transcripts and the word count of mention markets (spec 0017 AC-7, AC-11): a
//! transcript is a list of speaker segments; counting is deterministic code, never a
//! model. The rule: lower case, Unicode apostrophes normalized, words split on
//! anything that is not a letter or a digit (a hyphen splits); a target word counts
//! with its plural (`s`, `es`) and possessive (`'s`, `s'`), never another form or a
//! closed compound; a phrase matches as consecutive words; only the named speaker's
//! segments count.

/// One stretch of speech: who spoke, from when, and what was said.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct Segment {
    /// None when the source carries no speakers (captions of a speech only upload).
    pub speaker: Option<String>,
    pub start_secs: u32,
    pub text: String,
}

/// The words of a text under the counting rule. An apostrophe splits too, so a
/// possessive leaves its word whole ("iran's" gives "iran" and "s").
pub fn words(text: &str) -> Vec<String> {
    text.to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .map(str::to_string)
        .collect()
}

/// How often `target` (a word or a phrase) occurs in `words`: each word of the phrase
/// exactly, the last one also with its plural (`s`, `es`); a possessive is the word
/// itself because the apostrophe split it off.
pub fn count(words: &[String], target: &str) -> usize {
    let want = self::words(target);
    if want.is_empty() || words.len() < want.len() {
        return 0;
    }
    let last = want.len() - 1;
    (0..=words.len() - want.len())
        .filter(|&i| {
            want.iter().enumerate().all(|(k, w)| {
                let t = &words[i + k];
                t == w || (k == last && (*t == format!("{w}s") || *t == format!("{w}es")))
            })
        })
        .count()
}

/// The count over the named speaker's segments (`speaker` None: every segment, for a
/// speech only source without speakers).
pub fn count_in(segments: &[Segment], speaker: Option<&str>, target: &str) -> usize {
    let text: Vec<&str> = segments
        .iter()
        .filter(|s| match (speaker, &s.speaker) {
            (None, _) => true,
            (Some(want), Some(got)) => got.eq_ignore_ascii_case(want),
            (Some(_), None) => false,
        })
        .map(|s| s.text.as_str())
        .collect();
    count(&words(&text.join(" ")), target)
}

/// The words a transcript holds (stored as `transcripts.word_count`).
pub fn word_count(segments: &[Segment]) -> usize {
    segments.iter().map(|s| words(&s.text).len()).sum()
}

/// Spec 0017 acceptance Part 2: the word counts of the UN speech of 2026-09-22,
/// identical on Factbase, singjupost and the RSBN captions (the probe's word list too).
pub const UN_2026_COUNTS: [(&str, usize); 10] = [
    ("peace", 10),
    ("war", 10),
    ("iran", 15),
    ("russia", 5),
    ("china", 1),
    ("nobel", 0),
    ("biden", 0),
    ("united nations", 5),
    ("energy", 2),
    ("migration", 2),
];

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_word_counts_with_its_plural_and_possessive_but_never_other_forms() {
        let w = words("War, wars and the war's end; wars' toll. Warfare, postwar, war-torn, WAR!");
        // war, wars, war's, wars', war (of war-torn), WAR: 6; warfare and postwar never.
        assert_eq!(count(&w, "war"), 6);
        assert_eq!(count(&words("peaceful peace peaces"), "peace"), 2);
        assert_eq!(count(&words("churches church"), "church"), 2);
    }

    #[test]
    fn unicode_apostrophes_and_hyphens_split_words() {
        assert_eq!(count(&words("Iran\u{2019}s leaders and Iran"), "iran"), 2);
        assert_eq!(count(&words("peace-loving nations"), "peace"), 1);
    }

    #[test]
    fn phrases_match_as_consecutive_words() {
        let w = words("The United Nations, the united nations' charter, United States nations");
        assert_eq!(count(&w, "united nations"), 2);
        assert_eq!(count(&w, ""), 0);
    }

    #[test]
    fn only_the_named_speakers_segments_count() {
        let segs = vec![
            Segment {
                speaker: Some("Donald Trump".into()),
                start_secs: 0,
                text: "Peace through strength.".into(),
            },
            Segment {
                speaker: Some("Moderator".into()),
                start_secs: 9,
                text: "Peace, peace.".into(),
            },
        ];
        assert_eq!(count_in(&segs, Some("donald trump"), "peace"), 1);
        assert_eq!(count_in(&segs, None, "peace"), 3);
        assert_eq!(word_count(&segs), 5);
    }
}
