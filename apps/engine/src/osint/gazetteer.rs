//! Where a post happened (spec 0021 AC-5): the analyst names a place and a country, the
//! bundled GeoNames directory (`data/places.tsv.gz`, built by
//! `scripts/build-gazetteer.ts`, CC BY 4.0) gives the coordinates, a short list covers
//! seas and straits (no country), and otherwise the country's label point stands in.
use std::collections::HashMap;
use std::io::Read;
use std::sync::OnceLock;

static PLACES_GZ: &[u8] = include_bytes!("../../data/places.tsv.gz");

/// Seas and straits the channels name for shipping and naval events (no country).
const SEAS: [(&str, f64, f64); 14] = [
    ("red sea", 20.0, 38.5),
    ("gulf of aden", 12.5, 47.5),
    ("bab el mandeb", 12.58, 43.33),
    ("bab al-mandab", 12.58, 43.33),
    ("strait of hormuz", 26.57, 56.25),
    ("hormuz", 26.57, 56.25),
    ("persian gulf", 27.0, 51.5),
    ("black sea", 43.4, 34.0),
    ("sea of azov", 46.0, 36.5),
    ("eastern mediterranean", 34.0, 33.0),
    ("taiwan strait", 24.3, 119.6),
    ("south china sea", 13.0, 114.0),
    ("baltic sea", 57.0, 19.0),
    ("arabian sea", 16.0, 64.0),
];

/// How exactly a point is known.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Precision {
    Place,
    Country,
    None,
}

impl Precision {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Place => "place",
            Self::Country => "country",
            Self::None => "none",
        }
    }
    /// The rank the aggregates compare (place beats country).
    pub fn rank(self) -> u8 {
        match self {
            Self::Place => 2,
            Self::Country => 1,
            Self::None => 0,
        }
    }
}

/// A resolved location: coordinates (lat, lon) and their precision.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Located {
    pub lat: Option<f64>,
    pub lon: Option<f64>,
    pub precision: Precision,
}

fn places() -> &'static HashMap<(String, String), (f64, f64)> {
    static MAP: OnceLock<HashMap<(String, String), (f64, f64)>> = OnceLock::new();
    MAP.get_or_init(|| {
        let mut text = String::new();
        flate2::read::GzDecoder::new(PLACES_GZ)
            .read_to_string(&mut text)
            .expect("the bundled gazetteer decodes");
        text.lines()
            .filter_map(|l| {
                let mut f = l.split('\t');
                let (name, cc, lat, lon) = (f.next()?, f.next()?, f.next()?, f.next()?);
                Some((
                    (name.to_string(), cc.to_string()),
                    (lat.parse().ok()?, lon.parse().ok()?),
                ))
            })
            .collect()
    })
}

/// A place name as the directory keys it: lower case ASCII, trimmed.
fn key(place: &str) -> String {
    place.trim().to_lowercase()
}

/// Resolve the analyst's place and country (ISO alpha 2) to a point.
pub fn locate(place: Option<&str>, country: Option<&str>) -> Located {
    let country = country
        .map(|c| c.trim().to_uppercase())
        .filter(|c| c.len() == 2);
    if let Some(p) = place.map(key).filter(|p| !p.is_empty()) {
        if let Some(cc) = &country {
            if let Some((lat, lon)) = places().get(&(p.clone(), cc.clone())) {
                return Located {
                    lat: Some(*lat),
                    lon: Some(*lon),
                    precision: Precision::Place,
                };
            }
        }
        if let Some((_, lat, lon)) = SEAS.iter().find(|(n, _, _)| *n == p) {
            return Located {
                lat: Some(*lat),
                lon: Some(*lon),
                precision: Precision::Place,
            };
        }
    }
    match country
        .as_deref()
        .and_then(|c| crate::geo::countries().label_of(c))
    {
        Some((lon, lat)) => Located {
            lat: Some(lat),
            lon: Some(lon),
            precision: Precision::Country,
        },
        None => Located {
            lat: None,
            lon: None,
            precision: Precision::None,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn places_resolve_by_name_and_country_including_old_spellings() {
        let k = locate(Some("Kyiv"), Some("UA"));
        assert_eq!(k.precision, Precision::Place);
        assert!((k.lat.unwrap() - 50.45).abs() < 0.1 && (k.lon.unwrap() - 30.52).abs() < 0.1);
        assert_eq!(locate(Some("Kiev"), Some("ua")).lat, k.lat);
        // The same name in two countries: the country decides.
        let ua = locate(Some("Pokrovsk"), Some("UA"));
        let ru = locate(Some("Pokrovsk"), Some("RU"));
        assert!(ua.lon.unwrap() > 37.0 && ru.lon.unwrap() < 47.0 && ua.lat != ru.lat);
    }

    #[test]
    fn seas_have_no_country_and_unknown_places_fall_back_to_the_country() {
        let s = locate(Some("Red Sea"), None);
        assert_eq!((s.precision, s.lat), (Precision::Place, Some(20.0)));
        let c = locate(Some("Nowhere Village"), Some("RU"));
        assert_eq!(c.precision, Precision::Country);
        assert!(c.lon.unwrap() > 30.0); // Russia's label point, not the Norwegian Sea
        let none = locate(Some("Nowhere"), None);
        assert_eq!((none.precision, none.lat), (Precision::None, None));
        assert_eq!(locate(None, Some("XX")).precision, Precision::None);
    }
}
