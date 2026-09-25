//! Radio stations module (spec 0014): the catalog filter, near-here geo search,
//! and the host guard. Pure so the selection logic is unit tested; the Radio
//! Browser proxy (mirror rotation, User-Agent) and the Redis GEO set are IO wired
//! at deploy. Audio plays client-direct; stations are never a resolution input.
const EARTH_RADIUS_KM: f64 = 6_371.0;

fn haversine_km(lat1: f64, lon1: f64, lat2: f64, lon2: f64) -> f64 {
    let to_rad = |d: f64| d * std::f64::consts::PI / 180.0;
    let d_lat = to_rad(lat2 - lat1);
    let d_lon = to_rad(lon2 - lon1);
    let a = (d_lat / 2.0).sin().powi(2)
        + to_rad(lat1).cos() * to_rad(lat2).cos() * (d_lon / 2.0).sin().powi(2);
    2.0 * EARTH_RADIUS_KM * a.sqrt().min(1.0).asin()
}

#[derive(Debug, Clone)]
pub struct Station {
    pub uuid: String,
    pub name: String,
    pub url: String,
    pub lat: f64,
    pub lon: f64,
    pub has_geo: bool,
    pub https: bool,
}

/// Only geolocated, HTTPS, non-empty stream URLs enter the map catalog (spec 0014):
/// a mixed-content HTTP stream will not play from an HTTPS page.
pub fn playable(s: &Station) -> bool {
    s.https && s.has_geo && !s.url.is_empty()
}

/// The nearest playable stations to a point within a radius, closest first.
pub fn near_here(
    stations: &[Station],
    lat: f64,
    lon: f64,
    radius_km: f64,
    limit: usize,
) -> Vec<String> {
    let mut within: Vec<(f64, &Station)> = stations
        .iter()
        .filter(|s| playable(s))
        .map(|s| (haversine_km(lat, lon, s.lat, s.lon), s))
        .filter(|(d, _)| *d <= radius_km)
        .collect();
    within.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
    within
        .into_iter()
        .take(limit)
        .map(|(_, s)| s.uuid.clone())
        .collect()
}

/// The host of a URL (between "//" and the next "/" or ":"), lowercased.
pub fn host_of(url: &str) -> Option<String> {
    let after = url.split("://").nth(1)?;
    let host = after.split(['/', ':']).next()?;
    if host.is_empty() {
        None
    } else {
        Some(host.to_lowercase())
    }
}

/// A stream URL is allowed unless its host is on the deny list (spec 0014 host guard).
pub fn host_allowed(url: &str, deny_hosts: &[&str]) -> bool {
    match host_of(url) {
        Some(host) => !deny_hosts.iter().any(|d| host == d.to_lowercase()),
        None => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn station(uuid: &str, url: &str, lat: f64, lon: f64, has_geo: bool, https: bool) -> Station {
        Station {
            uuid: uuid.into(),
            name: uuid.into(),
            url: url.into(),
            lat,
            lon,
            has_geo,
            https,
        }
    }

    #[test]
    fn playable_requires_https_and_geo() {
        assert!(playable(&station(
            "a",
            "https://s/stream",
            0.0,
            0.0,
            true,
            true
        )));
        assert!(!playable(&station(
            "b",
            "http://s/stream",
            0.0,
            0.0,
            true,
            false
        ))); // http
        assert!(!playable(&station(
            "c",
            "https://s/stream",
            0.0,
            0.0,
            false,
            true
        ))); // no geo
        assert!(!playable(&station("d", "", 0.0, 0.0, true, true))); // empty url
    }

    #[test]
    fn near_here_returns_closest_playable_within_radius() {
        let stations = [
            station("berlin", "https://s/b", 52.52, 13.40, true, true),
            station("munich", "https://s/m", 48.14, 11.58, true, true),
            station("nyc", "https://s/n", 40.71, -74.0, true, true),
            station("http_local", "http://s/x", 52.5, 13.4, true, false), // not playable
        ];
        // near Berlin, 600km radius: Berlin then Munich, NYC excluded
        let near = near_here(&stations, 52.52, 13.40, 600.0, 10);
        assert_eq!(near, vec!["berlin".to_string(), "munich".to_string()]);
    }

    #[test]
    fn host_guard() {
        assert_eq!(
            host_of("https://stream.example.com:8000/x"),
            Some("stream.example.com".into())
        );
        assert!(host_allowed("https://good.fm/stream", &["bad.fm"]));
        assert!(!host_allowed("https://bad.fm/stream", &["bad.fm"]));
        assert!(!host_allowed("notaurl", &[]));
    }
}
