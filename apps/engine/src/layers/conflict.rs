//! Conflict events: the GDELT 2.0 Events 15 minute export (keyless file download,
//! never the rate limited DOC API). Manifest -> one zip with one deflated CSV;
//! material and verbal conflict events (QuadClass 3 and 4) with coordinates. Event
//! key = GlobalEventID; observed_at = the export window. A window the manifest
//! advertises can briefly 404, so earlier windows are tried (Osiris' fallback).
use std::io::Read;

use serde_json::json;

use super::{get_bytes, get_text, LayerError, MapEvent};

const LASTUPDATE: &str = "http://data.gdeltproject.org/gdeltv2/lastupdate.txt";

// 0-indexed columns of the GDELT 2.0 Events CSV (tab separated, 61 columns).
const COL_ID: usize = 0;
const COL_ACTOR1: usize = 6;
const COL_ACTOR2: usize = 16;
const COL_QUAD: usize = 29;
const COL_GOLDSTEIN: usize = 30;
const COL_ARTICLES: usize = 33;
const COL_GEO_NAME: usize = 52;
const COL_LAT: usize = 56;
const COL_LON: usize = 57;
const COL_URL: usize = 60;

fn quad_label(q: &str) -> Option<&'static str> {
    match q {
        "3" => Some("Verbal conflict"),
        "4" => Some("Material conflict"),
        _ => None,
    }
}

/// The export url named by the manifest (the line ending in `.export.CSV.zip`).
pub fn export_url(manifest: &str) -> Result<String, LayerError> {
    manifest
        .lines()
        .find(|l| l.contains(".export.CSV.zip"))
        .and_then(|l| l.split_whitespace().last())
        .map(String::from)
        .ok_or_else(|| LayerError::Parse("gdelt manifest names no export".into()))
}

/// The 14 digit window stamp of an export url as unix seconds.
pub fn window_ts(url: &str) -> Option<i64> {
    let stamp = url.rsplit('/').next()?.strip_suffix(".export.CSV.zip")?;
    chrono::NaiveDateTime::parse_from_str(stamp, "%Y%m%d%H%M%S")
        .ok()
        .map(|t| t.and_utc().timestamp())
}

/// The manifest url plus the `back` earlier 15 minute windows.
pub fn window_urls(from_url: &str, back: usize) -> Vec<String> {
    let Some(ts) = window_ts(from_url) else {
        return vec![from_url.to_string()];
    };
    (0..=back)
        .filter_map(|i| {
            let t = chrono::DateTime::from_timestamp(ts - (i as i64) * 900, 0)?;
            let stamp = t.format("%Y%m%d%H%M%S").to_string();
            let pos = from_url.rfind('/')? + 1;
            Some(format!("{}{}.export.CSV.zip", &from_url[..pos], stamp))
        })
        .collect()
}

/// Inflate the single deflate entry of a zip (GDELT zips hold one CSV).
pub fn unzip_single(buf: &[u8]) -> Result<String, LayerError> {
    let u32le = |i: usize| -> Result<u32, LayerError> {
        buf.get(i..i + 4)
            .map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
            .ok_or_else(|| LayerError::Parse("zip truncated".into()))
    };
    let u16le = |i: usize| -> Result<u16, LayerError> {
        buf.get(i..i + 2)
            .map(|b| u16::from_le_bytes([b[0], b[1]]))
            .ok_or_else(|| LayerError::Parse("zip truncated".into()))
    };
    if u32le(0)? != 0x0403_4b50 {
        return Err(LayerError::Parse("not a zip".into()));
    }
    let method = u16le(8)?;
    let comp_size = u32le(18)? as usize;
    let name_len = u16le(26)? as usize;
    let extra_len = u16le(28)? as usize;
    let start = 30 + name_len + extra_len;
    let end = if comp_size == 0 {
        // Streamed entry: the size sits in a trailing descriptor; stop at the central directory.
        buf[start..]
            .windows(4)
            .position(|w| w == [0x50, 0x4b, 0x01, 0x02])
            .map(|p| start + p)
            .unwrap_or(buf.len())
    } else {
        (start + comp_size).min(buf.len())
    };
    let entry = buf
        .get(start..end)
        .ok_or_else(|| LayerError::Parse("zip entry out of range".into()))?;
    let mut out = String::new();
    match method {
        0 => out = String::from_utf8_lossy(entry).into_owned(),
        8 => {
            flate2::read::DeflateDecoder::new(entry)
                .read_to_string(&mut out)
                .map_err(|e| LayerError::Parse(format!("inflate: {e}")))?;
        }
        m => return Err(LayerError::Parse(format!("unsupported zip method {m}"))),
    }
    Ok(out)
}

/// Conflict events from the export CSV, deduplicated by GlobalEventID.
pub fn parse_csv(csv: &str, observed_at: i64) -> Vec<MapEvent> {
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();
    for line in csv.lines() {
        let c: Vec<&str> = line.split('\t').collect();
        if c.len() <= COL_URL {
            continue;
        }
        let Some(label) = quad_label(c[COL_QUAD]) else {
            continue;
        };
        let (Ok(lat), Ok(lon)) = (c[COL_LAT].parse::<f64>(), c[COL_LON].parse::<f64>()) else {
            continue;
        };
        if !lat.is_finite() || !lon.is_finite() || (lat == 0.0 && lon == 0.0) {
            continue;
        }
        let id = c[COL_ID].trim();
        if id.is_empty() || !seen.insert(id.to_string()) {
            continue;
        }
        let place = {
            let p = c[COL_GEO_NAME].trim();
            if p.is_empty() {
                "Unknown location"
            } else {
                p
            }
        };
        let actors: Vec<&str> = [c[COL_ACTOR1], c[COL_ACTOR2]]
            .into_iter()
            .map(str::trim)
            .filter(|a| !a.is_empty())
            .collect();
        let goldstein = c[COL_GOLDSTEIN].parse::<f64>().ok();
        let articles = c[COL_ARTICLES].parse::<i64>().ok();
        let url = c[COL_URL].trim();
        out.push(MapEvent {
            key: id.to_string(),
            name: format!("{label} — {place}"),
            lat,
            lon,
            observed_at,
            country: None,
            props: json!({
                "event_type": label,
                "actors": if actors.is_empty() { serde_json::Value::Null } else { json!(actors.join(" / ")) },
                "goldstein": goldstein,
                "articles": articles,
                "place": place,
                "url": if url.is_empty() { serde_json::Value::Null } else { json!(url) },
                "source": "GDELT Events",
            }),
        });
    }
    out
}

pub async fn fetch(client: reqwest::Client) -> Result<Vec<MapEvent>, LayerError> {
    let manifest = get_text(&client, LASTUPDATE).await?;
    let first = export_url(&manifest)?;
    let mut last_err: Option<LayerError> = None;
    for url in window_urls(&first, 6) {
        match get_bytes(&client, &url).await {
            Ok(bytes) => match unzip_single(&bytes) {
                Ok(csv) => {
                    let events = parse_csv(
                        &csv,
                        window_ts(&url).unwrap_or_else(|| chrono::Utc::now().timestamp()),
                    );
                    if !events.is_empty() {
                        return Ok(events);
                    }
                }
                Err(e) => last_err = Some(e),
            },
            Err(e) => last_err = Some(e),
        }
    }
    Err(last_err.unwrap_or_else(|| LayerError::Parse("gdelt: no window returned events".into())))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn row(id: &str, quad: &str, lat: &str, lon: &str, place: &str, url: &str) -> String {
        let mut c = vec![""; 61];
        c[COL_ID] = id;
        c[COL_ACTOR1] = "RUSSIA";
        c[COL_ACTOR2] = "UKRAINE";
        c[COL_QUAD] = quad;
        c[COL_GOLDSTEIN] = "-7.5";
        c[COL_ARTICLES] = "12";
        c[COL_GEO_NAME] = place;
        c[COL_LAT] = lat;
        c[COL_LON] = lon;
        c[COL_URL] = url;
        c.join("\t")
    }

    #[test]
    fn keeps_conflict_quad_classes_with_coordinates_and_dedupes_ids() {
        let csv = [
            row("1", "4", "48.5", "35.0", "Donetsk, Ukraine", "https://a"),
            row("2", "1", "48.5", "35.0", "Kyiv, Ukraine", "https://b"), // cooperation: skipped
            row("3", "3", "0", "0", "Unknown", ""),                      // no coordinates: skipped
            row("1", "4", "48.5", "35.0", "Donetsk, Ukraine", "https://a"), // duplicate id
        ]
        .join("\n");
        let out = parse_csv(&csv, 1_758_470_000);
        assert_eq!(out.len(), 1);
        let e = &out[0];
        assert_eq!(e.key, "1");
        assert_eq!(e.name, "Material conflict — Donetsk, Ukraine");
        assert_eq!(e.props["actors"], "RUSSIA / UKRAINE");
        assert_eq!(e.props["goldstein"], -7.5);
        assert_eq!(e.props["articles"], 12);
        assert_eq!(e.observed_at, 1_758_470_000);
    }

    #[test]
    fn manifest_and_window_math() {
        let manifest = "123 abc http://data.gdeltproject.org/gdeltv2/20260922124500.export.CSV.zip\n456 def http://data.gdeltproject.org/gdeltv2/20260922124500.mentions.CSV.zip\n";
        let url = export_url(manifest).unwrap();
        assert!(url.ends_with("20260922124500.export.CSV.zip"));
        assert_eq!(window_ts(&url), Some(1_790_081_100));
        let urls = window_urls(&url, 2);
        assert_eq!(urls.len(), 3);
        assert!(urls[1].ends_with("20260922123000.export.CSV.zip"));
        assert!(urls[2].ends_with("20260922121500.export.CSV.zip"));
        assert!(export_url("nothing here").is_err());
    }

    #[test]
    fn inflates_a_single_entry_zip() {
        let csv = row("9", "3", "1.5", "2.5", "Somewhere", "https://x");
        let mut enc =
            flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::default());
        enc.write_all(csv.as_bytes()).unwrap();
        let deflated = enc.finish().unwrap();
        let name = b"x.export.CSV";
        let mut zip = Vec::new();
        zip.extend_from_slice(&0x0403_4b50u32.to_le_bytes()); // local file header
        zip.extend_from_slice(&[0u8; 4]); // version, flags
        zip.extend_from_slice(&8u16.to_le_bytes()); // method: deflate
        zip.extend_from_slice(&[0u8; 8]); // time, date, crc
        zip.extend_from_slice(&(deflated.len() as u32).to_le_bytes());
        zip.extend_from_slice(&(csv.len() as u32).to_le_bytes());
        zip.extend_from_slice(&(name.len() as u16).to_le_bytes());
        zip.extend_from_slice(&0u16.to_le_bytes());
        zip.extend_from_slice(name);
        zip.extend_from_slice(&deflated);
        let text = unzip_single(&zip).unwrap();
        assert_eq!(parse_csv(&text, 1).len(), 1);
        assert!(unzip_single(b"nope").is_err());
    }
}
