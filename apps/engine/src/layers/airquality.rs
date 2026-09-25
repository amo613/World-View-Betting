//! Air quality (keyless): the Open-Meteo air quality API, one bulk call for a
//! curated set of major cities every 30 minutes. Key = city slug; window 2 hours;
//! history 7 days. Props: city, us_aqi, category, pm25.
use serde_json::{json, Value};

use super::{get_text, LayerError, MapEvent};

pub const CITIES: &[(&str, f64, f64)] = &[
    ("New York", 40.71, -74.01),
    ("Los Angeles", 34.05, -118.24),
    ("Mexico City", 19.43, -99.13),
    ("Chicago", 41.88, -87.63),
    ("Toronto", 43.65, -79.38),
    ("Bogotá", 4.71, -74.07),
    ("Lima", -12.05, -77.04),
    ("Santiago", -33.45, -70.67),
    ("São Paulo", -23.55, -46.63),
    ("Buenos Aires", -34.6, -58.38),
    ("Rio de Janeiro", -22.91, -43.17),
    ("London", 51.51, -0.13),
    ("Paris", 48.86, 2.35),
    ("Madrid", 40.42, -3.7),
    ("Berlin", 52.52, 13.4),
    ("Rome", 41.9, 12.5),
    ("Moscow", 55.76, 37.62),
    ("Istanbul", 41.01, 28.98),
    ("Kyiv", 50.45, 30.52),
    ("Warsaw", 52.23, 21.01),
    ("Athens", 37.98, 23.73),
    ("Cairo", 30.04, 31.24),
    ("Lagos", 6.52, 3.38),
    ("Nairobi", -1.29, 36.82),
    ("Johannesburg", -26.2, 28.05),
    ("Kinshasa", -4.32, 15.31),
    ("Addis Ababa", 9.03, 38.74),
    ("Casablanca", 33.57, -7.59),
    ("Khartoum", 15.5, 32.56),
    ("Tehran", 35.69, 51.39),
    ("Riyadh", 24.71, 46.68),
    ("Baghdad", 33.31, 44.36),
    ("Dubai", 25.2, 55.27),
    ("Delhi", 28.61, 77.21),
    ("Mumbai", 19.08, 72.88),
    ("Kolkata", 22.57, 88.36),
    ("Karachi", 24.86, 67.0),
    ("Dhaka", 23.81, 90.41),
    ("Lahore", 31.55, 74.34),
    ("Kathmandu", 27.72, 85.32),
    ("Beijing", 39.9, 116.41),
    ("Shanghai", 31.23, 121.47),
    ("Hong Kong", 22.32, 114.17),
    ("Seoul", 37.57, 126.98),
    ("Tokyo", 35.68, 139.69),
    ("Bangkok", 13.76, 100.5),
    ("Jakarta", -6.21, 106.85),
    ("Manila", 14.6, 120.98),
    ("Singapore", 1.35, 103.82),
    ("Hanoi", 21.03, 105.85),
    ("Sydney", -33.87, 151.21),
    ("Melbourne", -37.81, 144.96),
    ("Auckland", -36.85, 174.76),
];

pub fn category(aqi: f64) -> &'static str {
    match aqi {
        a if a <= 50.0 => "Good",
        a if a <= 100.0 => "Moderate",
        a if a <= 150.0 => "Unhealthy (sensitive)",
        a if a <= 200.0 => "Unhealthy",
        a if a <= 300.0 => "Very unhealthy",
        _ => "Hazardous",
    }
}

pub fn slug(city: &str) -> String {
    city.to_lowercase()
        .chars()
        .map(|c| if c.is_alphanumeric() { c } else { '-' })
        .collect::<String>()
        .trim_matches('-')
        .to_string()
}

/// One event per city with a reading; the response is an array aligned with CITIES.
pub fn parse(body: &str, now: i64) -> Result<Vec<MapEvent>, LayerError> {
    let v: Value = serde_json::from_str(body).map_err(|e| LayerError::Parse(e.to_string()))?;
    let rows: Vec<Value> = match v {
        Value::Array(a) => a,
        other => vec![other],
    };
    let mut out = Vec::new();
    for (i, (city, lat, lon)) in CITIES.iter().enumerate() {
        let Some(cur) = rows.get(i).and_then(|r| r.get("current")) else {
            continue;
        };
        let Some(aqi) = cur.get("us_aqi").and_then(|a| a.as_f64()) else {
            continue;
        };
        let pm = cur
            .get("pm2_5")
            .and_then(|p| p.as_f64())
            .map(|p| (p * 10.0).round() / 10.0);
        out.push(MapEvent {
            key: slug(city),
            name: format!("{city} — AQI {}", aqi.round()),
            lat: *lat,
            lon: *lon,
            observed_at: now,
            country: None,
            props: json!({ "city": city, "us_aqi": aqi.round(), "category": category(aqi), "pm25": pm, "source": "Open-Meteo" }),
        });
    }
    Ok(out)
}

pub async fn fetch(client: reqwest::Client) -> Result<Vec<MapEvent>, LayerError> {
    let lat: Vec<String> = CITIES.iter().map(|c| c.1.to_string()).collect();
    let lon: Vec<String> = CITIES.iter().map(|c| c.2.to_string()).collect();
    let url = format!("https://air-quality-api.open-meteo.com/v1/air-quality?latitude={}&longitude={}&current=us_aqi,pm2_5", lat.join(","), lon.join(","));
    parse(
        &get_text(&client, &url).await?,
        chrono::Utc::now().timestamp(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn categories_slugs_and_aligned_parsing() {
        assert_eq!(category(12.0), "Good");
        assert_eq!(category(151.0), "Unhealthy");
        assert_eq!(category(301.0), "Hazardous");
        assert_eq!(slug("São Paulo"), "são-paulo");
        assert_eq!(slug("New York"), "new-york");
        let body = r#"[{"current":{"us_aqi":42,"pm2_5":9.44}},{"current":{"us_aqi":null}},{"current":{"us_aqi":160,"pm2_5":80.1}}]"#;
        let out = parse(body, 7).unwrap();
        assert_eq!(out.len(), 2);
        assert_eq!(out[0].key, "new-york");
        assert_eq!(out[0].props["pm25"], 9.4);
        assert_eq!(out[1].key, "mexico-city");
        assert_eq!(out[1].props["category"], "Unhealthy");
    }
}
