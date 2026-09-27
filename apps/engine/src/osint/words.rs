//! The significant words (spec 0021, one shared function for news matching, alerts and
//! evidence): the analysis words (lower case, 4 letters or more, no stop word, no
//! number) minus market words and minus country names and demonyms, which match far too
//! many headlines to tell two events apart.
use std::collections::BTreeSet;
use std::sync::OnceLock;

/// Words every market question carries.
const MARKET: [&str; 10] = [
    "will", "before", "after", "above", "below", "than", "more", "less", "least", "most",
];

/// Demonyms of the countries the channels report on most (country names come from the
/// bundled country list).
const DEMONYMS: [&str; 36] = [
    "russian",
    "russians",
    "ukrainian",
    "ukrainians",
    "israeli",
    "israelis",
    "iranian",
    "iranians",
    "palestinian",
    "palestinians",
    "american",
    "americans",
    "chinese",
    "german",
    "germans",
    "french",
    "british",
    "turkish",
    "syrian",
    "lebanese",
    "yemeni",
    "sudanese",
    "saudi",
    "saudis",
    "egyptian",
    "iraqi",
    "indian",
    "pakistani",
    "afghan",
    "taiwanese",
    "korean",
    "japanese",
    "polish",
    "belarusian",
    "european",
    "houthi",
];

fn country_words() -> &'static BTreeSet<String> {
    static WORDS: OnceLock<BTreeSet<String>> = OnceLock::new();
    WORDS.get_or_init(|| {
        crate::geo::countries()
            .names()
            .flat_map(|n| n.split(|c: char| !c.is_alphanumeric()))
            .filter(|w| w.chars().count() >= 4)
            .map(str::to_string)
            .chain(DEMONYMS.iter().map(|d| d.to_string()))
            .collect()
    })
}

pub fn words(text: &str) -> BTreeSet<String> {
    let countries = country_words();
    crate::analysis::words(text)
        .into_iter()
        .filter(|w| !MARKET.contains(&w.as_str()) && !countries.contains(w))
        .collect()
}

/// How many significant words two texts share.
pub fn shared(a: &BTreeSet<String>, b: &BTreeSet<String>) -> usize {
    a.intersection(b).count()
}

/// Whether a text matches a query: at least `min` shared significant words, or all of
/// the query's when it has fewer.
pub fn matches(text: &str, query: &BTreeSet<String>, min: usize) -> bool {
    let hits = shared(&words(text), query);
    hits > 0 && hits >= query.len().min(min)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn market_words_countries_and_demonyms_are_not_significant() {
        let w = words("Will Russian forces strike the Kharkiv power plant before Ukraine answers?");
        assert_eq!(
            w.into_iter().collect::<Vec<_>>(),
            vec!["answers", "forces", "kharkiv", "plant", "power", "strike"]
        );
    }

    #[test]
    fn a_match_needs_two_shared_words_or_all_of_a_short_query() {
        let q = words("Russia strikes Kharkiv power plant");
        assert!(matches(
            "Missile strikes hit a Kharkiv power station",
            &q,
            2
        ));
        assert!(!matches("Kharkiv weather today", &q, 2));
        assert!(matches("Elections called", &words("elections"), 2));
        assert!(!matches("anything", &BTreeSet::new(), 2));
    }
}
