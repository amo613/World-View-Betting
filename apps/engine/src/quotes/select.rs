//! Observed price selection (spec 0016 AC-16a): over the sources with a sample
//! inside the window, three or more -> the middle value, two -> the anchor's
//! value if present else the lower, one -> that value. Never an average. The
//! agreeing count is the number of sources within half a percent of the stored
//! price. Previous close comes from the anchor, else Yahoo, else any source.
use super::sources::YAHOO;
use super::Sample;

pub const AGREE_TOLERANCE: f64 = 0.005;

#[derive(Clone, Debug, PartialEq)]
pub struct Selection {
    pub price: f64,
    pub source: &'static str,
    pub agreeing: i16,
    pub prev_close: Option<f64>,
}

pub fn select(samples: &[Sample], anchor: &'static str) -> Option<Selection> {
    if samples.is_empty() {
        return None;
    }
    let mut sorted: Vec<&Sample> = samples.iter().collect();
    sorted.sort_by(|a, b| a.price.total_cmp(&b.price));
    let chosen: &Sample = match sorted.len() {
        1 => sorted[0],
        2 => samples
            .iter()
            .find(|s| s.source == anchor)
            .unwrap_or(sorted[0]),
        n => sorted[(n - 1) / 2],
    };
    let agreeing = samples
        .iter()
        .filter(|s| (s.price - chosen.price).abs() / chosen.price <= AGREE_TOLERANCE)
        .count() as i16;
    let prev_close = samples
        .iter()
        .find(|s| s.source == anchor)
        .and_then(|s| s.prev_close)
        .or_else(|| {
            samples
                .iter()
                .find(|s| s.source == YAHOO)
                .and_then(|s| s.prev_close)
        })
        .or_else(|| samples.iter().find_map(|s| s.prev_close));
    Some(Selection {
        price: chosen.price,
        source: chosen.source,
        agreeing,
        prev_close,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::quotes::sources::{FINNHUB, GOOGLE, YAHOO};

    fn s(source: &'static str, price: f64, prev: Option<f64>) -> Sample {
        Sample {
            source,
            price,
            prev_close: prev,
            at: 0,
        }
    }

    #[test]
    fn three_sources_take_the_middle_value_and_count_the_agreeing_ones() {
        // The spec scenario: 227.38, 227.40, 240.00 -> stored 227.40, agreeing 2.
        let sel = select(
            &[
                s(FINNHUB, 227.38, Some(227.0)),
                s(YAHOO, 227.40, Some(226.9)),
                s(GOOGLE, 240.00, None),
            ],
            FINNHUB,
        )
        .unwrap();
        assert_eq!(sel.price, 227.40);
        assert_eq!(sel.source, YAHOO);
        assert_eq!(sel.agreeing, 2);
        assert_eq!(sel.prev_close, Some(227.0), "the anchor's previous close");
    }

    #[test]
    fn two_sources_prefer_the_anchor_and_one_source_stands_alone() {
        let sel = select(
            &[s(YAHOO, 100.5, None), s(FINNHUB, 100.0, Some(99.0))],
            FINNHUB,
        )
        .unwrap();
        assert_eq!((sel.price, sel.source, sel.agreeing), (100.0, FINNHUB, 2));
        let sel = select(
            &[s(YAHOO, 100.5, Some(98.0)), s(GOOGLE, 100.0, None)],
            FINNHUB,
        )
        .unwrap();
        assert_eq!(
            (sel.price, sel.source),
            (100.0, GOOGLE),
            "no anchor: the lower of the two"
        );
        assert_eq!(sel.prev_close, Some(98.0), "then Yahoo's previous close");
        let sel = select(&[s(GOOGLE, 42.0, None)], FINNHUB).unwrap();
        assert_eq!((sel.price, sel.agreeing, sel.prev_close), (42.0, 1, None));
        assert_eq!(select(&[], FINNHUB), None);
    }

    #[test]
    fn a_far_off_source_never_becomes_the_price_and_does_not_agree() {
        let sel = select(
            &[
                s(FINNHUB, 100.0, None),
                s(YAHOO, 100.2, None),
                s(GOOGLE, 1_000.0, None),
                s("x", 99.9, None),
            ],
            FINNHUB,
        )
        .unwrap();
        assert_eq!(sel.price, 100.0); // lower middle of four
        assert_eq!(sel.agreeing, 3);
    }
}
