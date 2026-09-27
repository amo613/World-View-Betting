//! Country tagging at ingest (spec 0016 click model child): the bundled Natural
//! Earth 110m polygons (the same file the web serves for the hit layer) compiled
//! into the binary, one point in polygon test per new event, and the one country
//! key rule shared with `packages/domain/src/geo/country-key.ts`: `ISO_A2_EH`,
//! else `ISO_A2`, else `WB_A2`, else the committed override for the "-99" features.
use std::sync::OnceLock;

use serde_json::Value;

static COUNTRIES_GEOJSON: &str = include_str!("../../../web/public/map/countries.geojson");

/// Natural Earth features with no usable ISO2 in any column, keyed by ADM0_A3
/// (mirrors `ISO2_OVERRIDES` in the TypeScript country key module).
const ISO2_OVERRIDES: &[(&str, &str)] = &[("CYN", "XN"), ("SOL", "XS"), ("KOS", "XK")];

type Ring = Vec<[f64; 2]>;

/// The bundled Natural Earth economy facts of a country (the brief's economy
/// section, spec 0016 click model child); `vintage` is the data year.
#[derive(Clone, Debug, PartialEq)]
pub struct CountryFacts {
    pub iso: String,
    pub name: String,
    pub population: Option<i64>,
    pub gdp_md: Option<i64>,
    pub income_group: Option<String>,
    pub economy: Option<String>,
    pub continent: Option<String>,
    pub subregion: Option<String>,
    pub vintage: Option<i64>,
    /// Bounding box centre (lon, lat).
    pub center: (f64, f64),
}

struct Country {
    iso: String,
    name: String,
    /// Lower case names a text may use: common, long and admin names (iso_named).
    names: Vec<String>,
    bbox: [f64; 4],           // min lon, min lat, max lon, max lat
    polygons: Vec<Vec<Ring>>, // polygon = outer ring then holes
    facts: CountryFacts,
    /// Natural Earth's label point (LABEL_X, LABEL_Y): inside the country's main
    /// land, unlike the bounding box middle (Russia's lies in the Norwegian Sea).
    label: Option<(f64, f64)>,
}

fn str_prop(props: &Value, key: &str) -> Option<String> {
    let s = props.get(key)?.as_str()?;
    if s.is_empty() || s == "-99" {
        None
    } else {
        Some(s.to_string())
    }
}

fn int_prop(props: &Value, key: &str) -> Option<i64> {
    let v = props.get(key)?;
    let n = v.as_f64()?;
    if n < 0.0 {
        None
    } else {
        Some(n as i64)
    }
}

pub struct Countries {
    list: Vec<Country>,
}

fn usable(v: Option<&Value>) -> Option<String> {
    let s = v?.as_str()?;
    if s.len() == 2 && s != "-9" && s != "-99" {
        Some(s.to_uppercase())
    } else {
        None
    }
}

/// ISO2 for a Natural Earth feature's properties (the shared key rule).
pub fn iso_of_props(props: &Value) -> Option<String> {
    for key in ["ISO_A2_EH", "ISO_A2", "WB_A2"] {
        if let Some(iso) = usable(props.get(key)) {
            return Some(iso);
        }
    }
    let a3 = props.get("ADM0_A3")?.as_str()?;
    ISO2_OVERRIDES
        .iter()
        .find(|(k, _)| *k == a3)
        .map(|(_, v)| v.to_string())
}

fn ring_of(v: &Value) -> Ring {
    v.as_array()
        .map(|pts| {
            pts.iter()
                .filter_map(|p| {
                    let a = p.as_array()?;
                    Some([a.first()?.as_f64()?, a.get(1)?.as_f64()?])
                })
                .collect()
        })
        .unwrap_or_default()
}

fn polygons_of(geometry: &Value) -> Vec<Vec<Ring>> {
    let coords = geometry.get("coordinates");
    match geometry.get("type").and_then(|t| t.as_str()) {
        Some("Polygon") => coords
            .and_then(|c| c.as_array())
            .map(|rings| vec![rings.iter().map(ring_of).collect()])
            .unwrap_or_default(),
        Some("MultiPolygon") => coords
            .and_then(|c| c.as_array())
            .map(|polys| {
                polys
                    .iter()
                    .map(|p| {
                        p.as_array()
                            .map(|rings| rings.iter().map(ring_of).collect())
                            .unwrap_or_default()
                    })
                    .collect()
            })
            .unwrap_or_default(),
        _ => Vec::new(),
    }
}

fn bbox_of(polygons: &[Vec<Ring>]) -> [f64; 4] {
    let mut b: [f64; 4] = [180.0, 90.0, -180.0, -90.0];
    for poly in polygons {
        for ring in poly {
            for [x, y] in ring {
                b[0] = b[0].min(*x);
                b[1] = b[1].min(*y);
                b[2] = b[2].max(*x);
                b[3] = b[3].max(*y);
            }
        }
    }
    b
}

fn ring_contains(ring: &[[f64; 2]], lon: f64, lat: f64) -> bool {
    let mut inside = false;
    let mut j = ring.len().saturating_sub(1);
    for i in 0..ring.len() {
        let (xi, yi) = (ring[i][0], ring[i][1]);
        let (xj, yj) = (ring[j][0], ring[j][1]);
        if (yi > lat) != (yj > lat) && lon < (xj - xi) * (lat - yi) / (yj - yi) + xi {
            inside = !inside;
        }
        j = i;
    }
    inside
}

impl Countries {
    fn parse(geojson: &str) -> Self {
        let root: Value = serde_json::from_str(geojson).expect("bundled countries.geojson parses");
        let mut list = Vec::new();
        for f in root
            .get("features")
            .and_then(|f| f.as_array())
            .cloned()
            .unwrap_or_default()
        {
            let props = f.get("properties").cloned().unwrap_or(Value::Null);
            let Some(iso) = iso_of_props(&props) else {
                continue;
            };
            let name = props
                .get("NAME")
                .and_then(|n| n.as_str())
                .unwrap_or("")
                .to_string();
            let polygons = f.get("geometry").map(polygons_of).unwrap_or_default();
            if polygons.is_empty() {
                continue;
            }
            let bbox = bbox_of(&polygons);
            let label = match (
                props.get("LABEL_X").and_then(Value::as_f64),
                props.get("LABEL_Y").and_then(Value::as_f64),
            ) {
                (Some(x), Some(y)) => Some((x, y)),
                _ => None,
            };
            let facts = CountryFacts {
                iso: iso.clone(),
                name: name.clone(),
                population: int_prop(&props, "POP_EST"),
                gdp_md: int_prop(&props, "GDP_MD"),
                income_group: str_prop(&props, "INCOME_GRP"),
                economy: str_prop(&props, "ECONOMY"),
                continent: str_prop(&props, "CONTINENT"),
                subregion: str_prop(&props, "SUBREGION"),
                vintage: int_prop(&props, "POP_YEAR").or(int_prop(&props, "GDP_YEAR")),
                center: ((bbox[0] + bbox[2]) / 2.0, (bbox[1] + bbox[3]) / 2.0),
            };
            let mut names: Vec<String> = ["NAME", "NAME_LONG", "ADMIN", "FORMAL_EN"]
                .iter()
                .filter_map(|k| props.get(*k).and_then(Value::as_str))
                .map(str::to_lowercase)
                .chain(
                    ALIASES
                        .iter()
                        .filter(|(_, i)| *i == iso)
                        .map(|(a, _)| a.to_string()),
                )
                .filter(|n| n.chars().count() >= 4)
                .collect();
            names.sort();
            names.dedup();
            list.push(Country {
                iso,
                name,
                names,
                bbox,
                polygons,
                facts,
                label,
            });
        }
        Self { list }
    }

    /// Every bundled country's facts (one brief row each).
    pub fn facts(&self) -> impl Iterator<Item = &CountryFacts> {
        self.list.iter().map(|c| &c.facts)
    }

    /// Whether the point lies inside the country's bounding box grown by `margin`
    /// degrees: the "nearby" test for sea chokepoints that no polygon contains.
    pub fn near_bbox(&self, iso: &str, lon: f64, lat: f64, margin: f64) -> bool {
        self.list
            .iter()
            .find(|c| c.iso == iso)
            .map(|c| {
                lon >= c.bbox[0] - margin
                    && lon <= c.bbox[2] + margin
                    && lat >= c.bbox[1] - margin
                    && lat <= c.bbox[3] + margin
            })
            .unwrap_or(false)
    }

    /// ISO2 of the country containing the point, or None (ocean, disputed gaps);
    /// the territories the 1:110m set leaves out come from GAPS.
    pub fn country_of(&self, lon: f64, lat: f64) -> Option<&str> {
        for c in &self.list {
            let b = c.bbox;
            if lon < b[0] || lon > b[2] || lat < b[1] || lat > b[3] {
                continue;
            }
            for poly in &c.polygons {
                let Some(outer) = poly.first() else { continue };
                if ring_contains(outer, lon, lat)
                    && !poly[1..].iter().any(|hole| ring_contains(hole, lon, lat))
                {
                    return Some(&c.iso);
                }
            }
        }
        GAPS.iter()
            .find(|(_, b)| lon >= b[0] && lon <= b[2] && lat >= b[1] && lat <= b[3])
            .map(|(iso, _)| *iso)
    }

    /// The country a text names, by its common, long or admin name or a known
    /// alias, the longest match first ("South Sudan" before "Sudan"), whole words
    /// only ("Niger" is not found in "Nigeria"). For feeds that give only a name:
    /// WHO outbreak titles, OFAC programs (spec 0019 AC-18).
    pub fn iso_named(&self, text: &str) -> Option<&str> {
        let t = text.to_lowercase();
        self.list
            .iter()
            .flat_map(|c| c.names.iter().map(move |n| (n.as_str(), c.iso.as_str())))
            .filter(|(n, _)| contains_word(&t, n))
            .max_by_key(|(n, _)| n.len())
            .map(|(_, iso)| iso)
    }

    pub fn name_of(&self, iso: &str) -> Option<&str> {
        self.list
            .iter()
            .find(|c| c.iso == iso)
            .map(|c| c.name.as_str())
    }

    /// The bounding box centre (lon, lat) of a country: the anchor for a headline
    /// that only names the country (spec 0005 AC-8).
    pub fn center_of(&self, iso: &str) -> Option<(f64, f64)> {
        self.list
            .iter()
            .find(|c| c.iso == iso)
            .map(|c| ((c.bbox[0] + c.bbox[2]) / 2.0, (c.bbox[1] + c.bbox[3]) / 2.0))
    }

    /// Where a map point for "somewhere in this country" goes (spec 0021 AC-5): the
    /// label point, else the bounding box centre.
    pub fn label_of(&self, iso: &str) -> Option<(f64, f64)> {
        let c = self.list.iter().find(|c| c.iso == iso)?;
        c.label.or_else(|| self.center_of(iso))
    }

    /// Every lower case name a text may use for a country (the words `iso_named` matches).
    pub fn names(&self) -> impl Iterator<Item = &str> {
        self.list
            .iter()
            .flat_map(|c| c.names.iter().map(String::as_str))
    }

    pub fn isos(&self) -> impl Iterator<Item = &str> {
        self.list.iter().map(|c| c.iso.as_str())
    }

    pub fn len(&self) -> usize {
        self.list.len()
    }

    pub fn is_empty(&self) -> bool {
        self.list.is_empty()
    }
}

/// Territories missing from the bundled 1:110m polygons, as bounding boxes
/// (west, south, east, north): the Gaza Strip, where UCDP and GDELT report daily.
const GAPS: &[(&str, [f64; 4])] = &[("PS", [34.2, 31.2, 34.6, 31.6])];

/// Names feeds use that the map data does not carry (lower case, ISO2).
const ALIASES: [(&str, &str); 4] = [
    ("burma", "MM"),
    ("dprk", "KP"),
    ("drc", "CD"),
    ("russia-related", "RU"),
];

/// Whether `word` occurs in `text` with no letter or digit on either side.
fn contains_word(text: &str, word: &str) -> bool {
    let boundary = |c: Option<char>| c.is_none_or(|c| !c.is_alphanumeric());
    text.match_indices(word).any(|(i, w)| {
        boundary(text[..i].chars().next_back()) && boundary(text[i + w.len()..].chars().next())
    })
}

/// The bundled set, parsed once per process.
pub fn countries() -> &'static Countries {
    static CELL: OnceLock<Countries> = OnceLock::new();
    CELL.get_or_init(|| Countries::parse(COUNTRIES_GEOJSON))
}

/// ISO2 of the country containing the point (the ingest country tag).
pub fn country_of(lon: f64, lat: f64) -> Option<String> {
    countries().country_of(lon, lat).map(String::from)
}

#[cfg(test)]
mod tests {
    use super::countries as all_countries;

    #[test]
    fn finds_the_country_a_text_names() {
        let c = all_countries();
        assert_eq!(
            c.iso_named(
                "Ebola disease caused by Bundibugyo virus - Democratic Republic of the Congo"
            ),
            Some("CD")
        );
        assert_eq!(c.iso_named("South Sudan-related Designations"), Some("SS"));
        assert_eq!(c.iso_named("Russia-related Designations"), Some("RU"));
        assert_eq!(c.iso_named("Burma-related Designations"), Some("MM"));
        assert_eq!(c.iso_named("Nigeria floods"), Some("NG"));
        assert_eq!(c.iso_named("Counter Terrorism Designations"), None);
    }

    use super::*;

    #[test]
    fn gaza_is_palestine_although_the_110m_set_leaves_it_out() {
        assert_eq!(country_of(34.45, 31.5).as_deref(), Some("PS"));
        assert_eq!(country_of(35.2, 31.9).as_deref(), Some("PS")); // the West Bank polygon
        assert_eq!(country_of(34.8, 32.08).as_deref(), Some("IL")); // Tel Aviv
    }

    #[test]
    fn the_key_rule_matches_the_typescript_module() {
        let p = |s: &str| serde_json::from_str::<Value>(s).unwrap();
        assert_eq!(
            iso_of_props(&p(r#"{"ISO_A2_EH":"FR","ISO_A2":"-99","WB_A2":"FR"}"#)).as_deref(),
            Some("FR")
        );
        assert_eq!(
            iso_of_props(&p(r#"{"ISO_A2_EH":"NO","ISO_A2":"-99"}"#)).as_deref(),
            Some("NO")
        );
        assert_eq!(
            iso_of_props(&p(r#"{"ISO_A2_EH":"XK","ISO_A2":"-99"}"#)).as_deref(),
            Some("XK")
        );
        assert_eq!(
            iso_of_props(&p(r#"{"ISO_A2_EH":"TW","ISO_A2":"CN-TW"}"#)).as_deref(),
            Some("TW")
        );
        assert_eq!(
            iso_of_props(&p(r#"{"ISO_A2":"de"}"#)).as_deref(),
            Some("DE")
        );
        assert_eq!(iso_of_props(&p(r#"{"WB_A2":"UA"}"#)).as_deref(), Some("UA"));
        assert_eq!(
            iso_of_props(&p(
                r#"{"ISO_A2_EH":"-99","ISO_A2":"-99","WB_A2":"-99","ADM0_A3":"CYN"}"#
            ))
            .as_deref(),
            Some("XN")
        );
        assert_eq!(
            iso_of_props(&p(
                r#"{"ISO_A2_EH":"-99","ISO_A2":"-99","WB_A2":"-99","ADM0_A3":"SOL"}"#
            ))
            .as_deref(),
            Some("XS")
        );
        assert_eq!(
            iso_of_props(&p(r#"{"ISO_A2_EH":"-99","ADM0_A3":"ZZZ"}"#)),
            None
        );
    }

    #[test]
    fn the_bundled_set_tags_points_by_country() {
        let c = countries();
        assert!(
            c.len() >= 170,
            "Natural Earth 110m has ~177 features, got {}",
            c.len()
        );
        assert_eq!(c.country_of(13.405, 52.52), Some("DE")); // Berlin
        assert_eq!(c.country_of(2.35, 48.86), Some("FR")); // Paris: the ISO_A2 = -99 case
        assert_eq!(c.country_of(10.75, 59.91), Some("NO")); // Oslo
        assert_eq!(c.country_of(121.56, 25.03), Some("TW")); // Taipei
        assert_eq!(c.country_of(30.52, 50.45), Some("UA")); // Kyiv
        assert_eq!(c.country_of(-30.0, 40.0), None); // mid Atlantic
        assert_eq!(c.name_of("NE"), Some("Niger"));
        assert_eq!(c.name_of("NG"), Some("Nigeria"));
    }

    #[test]
    fn a_country_point_is_its_label_point_not_the_bounding_box_middle() {
        let c = countries();
        // Russia's box spans the antimeridian: its middle lies in the Norwegian Sea.
        let (bx, _) = c.center_of("RU").unwrap();
        assert!(bx.abs() < 5.0);
        let (lx, ly) = c.label_of("RU").unwrap();
        assert!(
            (30.0..60.0).contains(&lx) && (50.0..65.0).contains(&ly),
            "{lx},{ly}"
        );
        assert!(c.names().any(|n| n == "ukraine"));
    }
}
