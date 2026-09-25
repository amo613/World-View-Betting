//! Public camera catalog (spec 0006 AC-11, spec 0016): the keyless open data
//! camera lists (Transport for London JamCams, Vegagerðin Iceland, NZTA New
//! Zealand, the IBI-511 state DOT stack) plus the bundled city CCTV catalog,
//! refreshed daily into the `cameras` layer. Only the catalog is ingested; the
//! images load client direct from each source's own URL (never re hosted) and a
//! camera is never a resolution input. Key = camera id; the fetched set is the
//! whole catalog, so a camera missing from a run is pruned.
use serde_json::{json, Value};

use super::{LayerError, MapEvent};

static STATIC_CAMERAS: &str = include_str!("../../../web/features/map/cameras.data.json");
const BROWSER_UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

pub struct Cam {
    pub id: String,
    pub name: String,
    pub city: String,
    pub country: String,
    pub lat: f64,
    pub lon: f64,
    pub url: String,
    pub kind: &'static str,
    pub provider: String,
}

impl Cam {
    fn event(self, now: i64) -> MapEvent {
        MapEvent {
            key: self.id.clone(),
            name: self.name.clone(),
            lat: self.lat,
            lon: self.lon,
            observed_at: now,
            country: Some(self.country.clone()),
            props: json!({
                "id": self.id,
                "name": self.name,
                "city": self.city,
                "country": self.country,
                "provider": self.provider,
                "kind": self.kind,
                "url": self.url,
                "terms": format!("{} — public feed, display only", self.provider),
                "source": self.provider,
            }),
        }
    }
}

/// The bundled catalog (https only).
pub fn bundled() -> Vec<Cam> {
    let v: Value = serde_json::from_str(STATIC_CAMERAS).unwrap_or(Value::Null);
    v.as_array()
        .map(|list| {
            list.iter()
                .filter_map(|c| {
                    let url = c.get("url")?.as_str()?;
                    if !url.starts_with("https://") {
                        return None;
                    }
                    let kind = match c.get("kind").and_then(|k| k.as_str()) {
                        Some("hls") => "hls",
                        Some("mjpeg") => "mjpeg",
                        Some("page") => "page",
                        _ => "snapshot",
                    };
                    Some(Cam {
                        id: c.get("id")?.as_str()?.to_string(),
                        name: c.get("name")?.as_str()?.to_string(),
                        city: c
                            .get("city")
                            .and_then(|x| x.as_str())
                            .unwrap_or("")
                            .to_string(),
                        country: c
                            .get("country")
                            .and_then(|x| x.as_str())
                            .unwrap_or("")
                            .to_string(),
                        lat: c.get("lat")?.as_f64()?,
                        lon: c.get("lon")?.as_f64()?,
                        url: url.to_string(),
                        kind,
                        provider: c
                            .get("provider")
                            .and_then(|x| x.as_str())
                            .unwrap_or("Public feed")
                            .to_string(),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

pub fn parse_tfl(body: &str) -> Vec<Cam> {
    let v: Value = serde_json::from_str(body).unwrap_or(Value::Null);
    v.as_array()
        .map(|list| {
            list.iter()
                .filter_map(|c| {
                    let lat = c.get("lat")?.as_f64()?;
                    let lon = c.get("lon")?.as_f64()?;
                    let img = c
                        .get("additionalProperties")?
                        .as_array()?
                        .iter()
                        .find(|p| p.get("key").and_then(|k| k.as_str()) == Some("imageUrl"))?
                        .get("value")?
                        .as_str()?;
                    if !img.starts_with("https://") {
                        return None;
                    }
                    let id = c
                        .get("id")
                        .and_then(|i| i.as_str())
                        .unwrap_or("")
                        .to_string();
                    Some(Cam {
                        id: format!("tfl-{id}"),
                        name: c
                            .get("commonName")
                            .and_then(|n| n.as_str())
                            .filter(|n| !n.is_empty())
                            .unwrap_or("London JamCam")
                            .to_string(),
                        city: "London".into(),
                        country: "GB".into(),
                        lat,
                        lon,
                        url: img.to_string(),
                        kind: "snapshot",
                        provider: "Transport for London".into(),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

pub fn parse_iceland(body: &str) -> Vec<Cam> {
    let v: Value = serde_json::from_str(body).unwrap_or(Value::Null);
    v.as_array()
        .map(|list| {
            list.iter()
                .filter_map(|c| {
                    let lat = c.get("Breidd")?.as_f64()?;
                    let lon = c.get("Lengd")?.as_f64()?;
                    let slod = c.get("Slod")?.as_str()?;
                    if slod.is_empty() || lat == 0.0 || lon == 0.0 {
                        return None;
                    }
                    let url = if slod.starts_with('/') {
                        format!("https://www.vegagerdin.is{slod}")
                    } else {
                        slod.to_string()
                    };
                    if !url.starts_with("https://") {
                        return None;
                    }
                    let nr = c.get("Maelist_nr").and_then(|n| n.as_i64()).unwrap_or(0);
                    let cam = c
                        .get("Myndavel")
                        .and_then(|n| n.as_str())
                        .unwrap_or("")
                        .to_string();
                    let desc = c
                        .get("Skyring")
                        .and_then(|n| n.as_str())
                        .unwrap_or("")
                        .to_string();
                    Some(Cam {
                        id: format!("is-{nr}-{}", (lat * 1e4).round() as i64),
                        name: format!("{cam} — {desc}")
                            .trim_matches([' ', '—'])
                            .to_string(),
                        city: if cam.is_empty() {
                            "Iceland".into()
                        } else {
                            cam
                        },
                        country: "IS".into(),
                        lat,
                        lon,
                        url,
                        kind: "snapshot",
                        provider: "Vegagerðin".into(),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

fn xml_tag(block: &str, name: &str) -> String {
    let open = format!("<{name}>");
    let close = format!("</{name}>");
    let Some(i) = block.find(&open) else {
        return String::new();
    };
    let rest = &block[i + open.len()..];
    let Some(j) = rest.find(&close) else {
        return String::new();
    };
    rest[..j]
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&amp;", "&")
        .trim()
        .to_string()
}

/// Strip the nested blocks whose tags repeat the camera's own (journey, region, ...).
fn strip_nested(block: &str) -> String {
    let mut out = block.to_string();
    for tag in ["journey", "journeyLeg", "region", "way"] {
        let open = format!("<{tag}>");
        let close = format!("</{tag}>");
        while let (Some(i), Some(j)) = (out.find(&open), out.find(&close)) {
            if j < i {
                break;
            }
            out.replace_range(i..j + close.len(), "");
        }
    }
    out
}

pub fn parse_nz(xml: &str) -> Vec<Cam> {
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for raw in xml.split("<camera>").skip(1) {
        let block = raw.split("</camera>").next().unwrap_or("");
        let region = block
            .find("<region>")
            .and_then(|i| {
                block[i..]
                    .find("</region>")
                    .map(|j| xml_tag(&block[i..i + j + 9], "name"))
            })
            .unwrap_or_default();
        let flat = strip_nested(block);
        let id = xml_tag(&flat, "id");
        let image = xml_tag(&flat, "imageUrl");
        let lat = xml_tag(&flat, "latitude").parse::<f64>().ok();
        let lon = xml_tag(&flat, "longitude").parse::<f64>().ok();
        let (Some(lat), Some(lon)) = (lat, lon) else {
            continue;
        };
        if id.is_empty() || image.is_empty() || !seen.insert(id.clone()) {
            continue;
        }
        if xml_tag(&flat, "offline") == "true" || xml_tag(&flat, "underMaintenance") == "true" {
            continue;
        }
        if !(-47.5..=-34.0).contains(&lat) || !(166.0..=179.0).contains(&lon) {
            continue;
        }
        let url = if image.starts_with("http") {
            image
        } else {
            format!("https://trafficnz.info{image}")
        };
        if !url.starts_with("https://") {
            continue;
        }
        let mut name = xml_tag(&flat, "name");
        if name.is_empty() {
            name = xml_tag(&flat, "description");
        }
        if name.is_empty() {
            name = format!("NZTA Camera {id}");
        }
        let direction = xml_tag(&flat, "direction");
        let name = if !direction.is_empty() && direction != "NA" {
            format!("{name} ({direction})")
        } else {
            name
        };
        out.push(Cam {
            id: format!("nz-{id}"),
            name,
            city: if region.is_empty() {
                "New Zealand".into()
            } else {
                region
            },
            country: "NZ".into(),
            lat,
            lon,
            url,
            kind: "snapshot",
            provider: "NZTA".into(),
        });
    }
    out
}

pub struct Ibi {
    pub base: &'static str,
    pub lang: &'static str,
    pub prefix: &'static str,
    pub source: &'static str,
    pub state: &'static str,
    pub bounds: (f64, f64, f64, f64), // min lat, max lat, min lon, max lon
}

pub const IBI_STATES: &[Ibi] = &[
    Ibi {
        base: "https://fl511.com",
        lang: "en",
        prefix: "fdot",
        source: "FDOT",
        state: "Florida",
        bounds: (24.0, 31.2, -87.7, -79.8),
    },
    Ibi {
        base: "https://511ga.org",
        lang: "en",
        prefix: "gdot",
        source: "GDOT",
        state: "Georgia",
        bounds: (30.3, 35.1, -85.7, -80.7),
    },
    Ibi {
        base: "https://www.nvroads.com",
        lang: "en-US",
        prefix: "ndot",
        source: "NDOT",
        state: "Nevada",
        bounds: (35.0, 42.1, -120.1, -114.0),
    },
    Ibi {
        base: "https://511la.org",
        lang: "en",
        prefix: "ladotd",
        source: "LADOTD",
        state: "Louisiana",
        bounds: (28.9, 33.1, -94.1, -88.8),
    },
    Ibi {
        base: "https://drivenc.gov",
        lang: "en",
        prefix: "ncdot",
        source: "NCDOT",
        state: "North Carolina",
        bounds: (33.8, 36.6, -84.4, -75.4),
    },
    Ibi {
        base: "https://az511.gov",
        lang: "en",
        prefix: "adot",
        source: "ADOT",
        state: "Arizona",
        bounds: (31.3, 37.1, -114.9, -109.0),
    },
];
const IBI_PAGE: usize = 100;
const IBI_MAX_PAGES: usize = 6;

pub fn parse_wkt(wkt: &str) -> Option<(f64, f64)> {
    let inner = wkt
        .trim()
        .strip_prefix("POINT")?
        .trim()
        .trim_start_matches('(')
        .trim_end_matches(')');
    let mut parts = inner.split_whitespace();
    let lon = parts.next()?.parse::<f64>().ok()?;
    let lat = parts.next()?.parse::<f64>().ok()?;
    Some((lat, lon))
}

fn ibi_label(rec: &Value) -> Option<String> {
    let s = |k: &str| {
        rec.get(k)
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|v| !v.is_empty() && *v != "N/A" && *v != "NA")
            .map(String::from)
    };
    let loc = s("location").map(|l| {
        // strip a leading code like "FDOT-12: "
        match l.find(": ") {
            Some(i)
                if l[..i]
                    .chars()
                    .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '-') =>
            {
                l[i + 2..].to_string()
            }
            _ => l,
        }
    });
    if let Some(l) = &loc {
        if l.contains(' ') {
            return Some(l.clone());
        }
    }
    let road = s("roadway")?;
    Some(match s("direction") {
        Some(d) => format!("{road} {d}"),
        None => road,
    })
}

/// Cameras from one IBI-511 DataTables page.
pub fn parse_ibi_page(body: &str, cfg: &Ibi) -> (Vec<Cam>, usize) {
    let v: Value = serde_json::from_str(body).unwrap_or(Value::Null);
    let total = v.get("recordsTotal").and_then(|t| t.as_u64()).unwrap_or(0) as usize;
    let cams = v
        .get("data")
        .and_then(|d| d.as_array())
        .map(|rows| {
            rows.iter()
                .filter_map(|rec| {
                    let img = rec
                        .get("images")?
                        .as_array()?
                        .first()?
                        .get("imageUrl")?
                        .as_str()?;
                    let (lat, lon) = parse_wkt(
                        rec.get("latLng")?
                            .get("geography")?
                            .get("wellKnownText")?
                            .as_str()?,
                    )?;
                    let (min_lat, max_lat, min_lon, max_lon) = cfg.bounds;
                    if lat < min_lat || lat > max_lat || lon < min_lon || lon > max_lon {
                        return None;
                    }
                    let url = if img.starts_with("http") {
                        img.to_string()
                    } else {
                        format!("{}{img}", cfg.base)
                    };
                    if !url.starts_with("https://") {
                        return None;
                    }
                    let id = rec.get("id")?.as_i64()?;
                    let city = ["city", "county"]
                        .iter()
                        .find_map(|k| {
                            rec.get(k)
                                .and_then(|c| c.as_str())
                                .map(str::trim)
                                .filter(|c| !c.is_empty())
                        })
                        .unwrap_or(cfg.state);
                    Some(Cam {
                        id: format!("{}-{id}", cfg.prefix),
                        name: ibi_label(rec).unwrap_or_else(|| format!("{} camera", cfg.source)),
                        city: city.to_string(),
                        country: "US".into(),
                        lat,
                        lon,
                        url,
                        kind: "snapshot",
                        provider: cfg.source.into(),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    (cams, total)
}

fn ibi_query(start: usize) -> String {
    let q = json!({
        "columns": [{"data": null, "name": ""}, {"name": "sortOrder", "s": true}, {"name": "roadway", "s": true}, {"data": 3, "name": ""}],
        "order": [{"column": 1, "dir": "asc"}],
        "start": start,
        "length": IBI_PAGE,
        "search": {"value": ""}
    });
    url_encode(&q.to_string())
}

fn url_encode(s: &str) -> String {
    let mut out = String::with_capacity(s.len() * 2);
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char)
            }
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

async fn get(client: &reqwest::Client, url: &str, accept: &str) -> Result<String, LayerError> {
    let resp = client
        .get(url)
        .header("user-agent", BROWSER_UA)
        .header("accept", accept)
        .header("x-requested-with", "XMLHttpRequest")
        .timeout(std::time::Duration::from_secs(20))
        .send()
        .await
        .map_err(|e| LayerError::Network(e.without_url().to_string()))?;
    let status = resp.status().as_u16();
    if !(200..300).contains(&status) {
        return Err(LayerError::Http {
            status,
            url: url.to_string(),
        });
    }
    resp.text()
        .await
        .map_err(|e| LayerError::Network(e.without_url().to_string()))
}

async fn load_ibi(client: &reqwest::Client, cfg: &Ibi) -> Vec<Cam> {
    let mut out = Vec::new();
    let first = match get(
        client,
        &format!(
            "{}/List/GetData/Cameras?query={}&lang={}",
            cfg.base,
            ibi_query(0),
            cfg.lang
        ),
        "application/json",
    )
    .await
    {
        Ok(b) => b,
        Err(e) => {
            tracing::debug!(source = cfg.source, error = %e, "cameras: ibi first page failed");
            return out;
        }
    };
    let (cams, total) = parse_ibi_page(&first, cfg);
    out.extend(cams);
    let mut start = IBI_PAGE;
    while start < total && start < IBI_PAGE * IBI_MAX_PAGES {
        if let Ok(b) = get(
            client,
            &format!(
                "{}/List/GetData/Cameras?query={}&lang={}",
                cfg.base,
                ibi_query(start),
                cfg.lang
            ),
            "application/json",
        )
        .await
        {
            out.extend(parse_ibi_page(&b, cfg).0);
        }
        start += IBI_PAGE;
    }
    out
}

/// Every source one at a time (a failed source contributes nothing) plus the bundled set.
pub async fn fetch(client: reqwest::Client) -> Result<Vec<MapEvent>, LayerError> {
    let now = chrono::Utc::now().timestamp();
    let mut cams: Vec<Cam> = bundled();
    match get(
        &client,
        "https://api.tfl.gov.uk/Place/Type/JamCam",
        "application/json",
    )
    .await
    {
        Ok(b) => cams.extend(parse_tfl(&b)),
        Err(e) => tracing::debug!(error = %e, "cameras: tfl failed"),
    }
    match get(
        &client,
        "https://gagnaveita.vegagerdin.is/api/vefmyndavelar2014_1",
        "application/json",
    )
    .await
    {
        Ok(b) => cams.extend(parse_iceland(&b)),
        Err(e) => tracing::debug!(error = %e, "cameras: iceland failed"),
    }
    match get(
        &client,
        "https://trafficnz.info/service/traffic/rest/4/cameras/all",
        "application/xml,text/xml",
    )
    .await
    {
        Ok(b) => cams.extend(parse_nz(&b)),
        Err(e) => tracing::debug!(error = %e, "cameras: nz failed"),
    }
    for cfg in IBI_STATES {
        cams.extend(load_ibi(&client, cfg).await);
    }
    let mut seen = std::collections::HashSet::new();
    let events: Vec<MapEvent> = cams
        .into_iter()
        .filter(|c| seen.insert(c.id.clone()))
        .map(|c| c.event(now))
        .collect();
    tracing::info!(cameras = events.len(), "cameras: catalog assembled");
    Ok(events)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_bundled_catalog_loads_https_cameras_only() {
        let b = bundled();
        assert!(b.len() > 200, "got {}", b.len());
        assert!(b.iter().all(|c| c.url.starts_with("https://")));
        assert!(b.iter().any(|c| c.country == "EE"));
    }

    #[test]
    fn parses_nz_xml_and_skips_offline_and_out_of_bounds() {
        let xml = r#"<cameras>
          <camera><id>1</id><name>SH1 Bombay</name><direction>North</direction><imageUrl>/cameras/1.jpg</imageUrl><latitude>-37.2</latitude><longitude>175.0</longitude><region><name>Auckland</name></region><offline>false</offline></camera>
          <camera><id>2</id><name>Down</name><imageUrl>/x.jpg</imageUrl><latitude>-37.2</latitude><longitude>175.0</longitude><offline>true</offline></camera>
          <camera><id>3</id><name>Far</name><imageUrl>/y.jpg</imageUrl><latitude>10</latitude><longitude>10</longitude></camera>
        </cameras>"#;
        let out = parse_nz(xml);
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].id, "nz-1");
        assert_eq!(out[0].name, "SH1 Bombay (North)");
        assert_eq!(out[0].city, "Auckland");
        assert_eq!(out[0].url, "https://trafficnz.info/cameras/1.jpg");
    }

    #[test]
    fn parses_tfl_iceland_and_ibi_records() {
        let tfl = r#"[{"id":"JamCams_1","lat":51.5,"lon":-0.1,"commonName":"A1 Holloway","additionalProperties":[{"key":"imageUrl","value":"https://s3.eu.amazonaws.com/jamcams/1.jpg"}]},{"id":"nolatlon"}]"#;
        let t = parse_tfl(tfl);
        assert_eq!(t.len(), 1);
        assert_eq!(t[0].id, "tfl-JamCams_1");
        let ice = r#"[{"Maelist_nr":7,"Myndavel":"Hellisheiði","Skyring":"Austur","Slod":"/vefmyndavelar/hellisheidi.jpg","Breidd":64.03,"Lengd":-21.37}]"#;
        let i = parse_iceland(ice);
        assert_eq!(i.len(), 1);
        assert_eq!(
            i[0].url,
            "https://www.vegagerdin.is/vefmyndavelar/hellisheidi.jpg"
        );
        assert_eq!(i[0].country, "IS");
        let ibi = r#"{"recordsTotal":250,"data":[{"id":9,"roadway":"I-95","direction":"NB","location":"FDOT-12: I-95 at Exit 10","city":"Miami","latLng":{"geography":{"wellKnownText":"POINT (-80.2 25.8)"}},"images":[{"imageUrl":"https://fl511.com/cam/9.jpg"}]},{"id":10,"images":[]}]}"#;
        let (cams, total) = parse_ibi_page(ibi, &IBI_STATES[0]);
        assert_eq!(total, 250);
        assert_eq!(cams.len(), 1);
        assert_eq!(cams[0].id, "fdot-9");
        assert_eq!(cams[0].name, "I-95 at Exit 10");
        assert_eq!(cams[0].city, "Miami");
        assert_eq!(parse_wkt("POINT (-80.2 25.8)"), Some((25.8, -80.2)));
        assert_eq!(parse_wkt("nope"), None);
    }
}
