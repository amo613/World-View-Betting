//! FAA National Airspace System status (keyless, nasstatus.faa.gov; spec 0019
//! AC-18 `ground_stop`): ground stops, ground delay programs and general delays at
//! US airports as the `ground_stops` layer. The FAA lists only what is active now,
//! so every poll logs the airports under a ground stop or delay program by the hour
//! (`ground_stop_log`), and a market "does <airport> get a ground stop in a window"
//! reads that log. Parsers are pure and tested.
use std::sync::Arc;

use async_trait::async_trait;
use serde_json::json;

use crate::db::Db;
use crate::feeds::{FeedAdapter, FeedError, FeedReading};
use crate::layers::{get_text, LayerError, MapEvent};

const URL: &str = "https://nasstatus.faa.gov/api/airport-status-information";

/// Major US airports on the map (IATA, name, latitude, longitude); others are
/// still logged and resolvable, only not drawn.
pub const AIRPORTS: [(&str, &str, f64, f64); 52] = [
    ("ATL", "Atlanta", 33.6407, -84.4277),
    ("LAX", "Los Angeles", 33.9416, -118.4085),
    ("ORD", "Chicago O'Hare", 41.9742, -87.9073),
    ("DFW", "Dallas Fort Worth", 32.8998, -97.0403),
    ("DEN", "Denver", 39.8561, -104.6737),
    ("JFK", "New York JFK", 40.6413, -73.7781),
    ("SFO", "San Francisco", 37.6213, -122.3790),
    ("SEA", "Seattle Tacoma", 47.4502, -122.3088),
    ("LAS", "Las Vegas", 36.0840, -115.1537),
    ("MCO", "Orlando", 28.4312, -81.3081),
    ("EWR", "Newark", 40.6895, -74.1745),
    ("CLT", "Charlotte", 35.2144, -80.9473),
    ("PHX", "Phoenix", 33.4342, -112.0116),
    ("IAH", "Houston Intercontinental", 29.9902, -95.3368),
    ("MIA", "Miami", 25.7959, -80.2870),
    ("BOS", "Boston", 42.3656, -71.0096),
    ("MSP", "Minneapolis", 44.8848, -93.2223),
    ("FLL", "Fort Lauderdale", 26.0742, -80.1506),
    ("DTW", "Detroit", 42.2162, -83.3554),
    ("PHL", "Philadelphia", 39.8744, -75.2424),
    ("LGA", "New York LaGuardia", 40.7769, -73.8740),
    ("BWI", "Baltimore", 39.1754, -76.6683),
    ("SLC", "Salt Lake City", 40.7899, -111.9791),
    ("SAN", "San Diego", 32.7338, -117.1933),
    ("IAD", "Washington Dulles", 38.9531, -77.4565),
    ("DCA", "Washington National", 38.8512, -77.0402),
    ("MDW", "Chicago Midway", 41.7868, -87.7522),
    ("TPA", "Tampa", 27.9755, -82.5332),
    ("PDX", "Portland", 45.5898, -122.5951),
    ("HNL", "Honolulu", 21.3245, -157.9251),
    ("BNA", "Nashville", 36.1263, -86.6774),
    ("AUS", "Austin", 30.1975, -97.6664),
    ("DAL", "Dallas Love Field", 32.8471, -96.8518),
    ("HOU", "Houston Hobby", 29.6454, -95.2789),
    ("STL", "St. Louis", 38.7487, -90.3700),
    ("RDU", "Raleigh Durham", 35.8801, -78.7880),
    ("MCI", "Kansas City", 39.2976, -94.7139),
    ("SJC", "San Jose", 37.3639, -121.9289),
    ("OAK", "Oakland", 37.7126, -122.2197),
    ("SMF", "Sacramento", 38.6951, -121.5908),
    ("SNA", "Santa Ana", 33.6762, -117.8675),
    ("CLE", "Cleveland", 41.4117, -81.8498),
    ("PIT", "Pittsburgh", 40.4915, -80.2329),
    ("IND", "Indianapolis", 39.7169, -86.2956),
    ("CVG", "Cincinnati", 39.0489, -84.6678),
    ("CMH", "Columbus", 39.9980, -82.8919),
    ("MSY", "New Orleans", 29.9934, -90.2580),
    ("SAT", "San Antonio", 29.5337, -98.4698),
    ("JAX", "Jacksonville", 30.4941, -81.6879),
    ("ANC", "Anchorage", 61.1743, -149.9983),
    ("TEB", "Teterboro", 40.8501, -74.0608),
    ("HPN", "White Plains", 41.0670, -73.7076),
];

/// What the FAA reports at an airport.
#[derive(Debug, Clone, PartialEq)]
pub struct Status {
    pub airport: String,
    /// ground_stop, ground_delay or delay.
    pub kind: &'static str,
    pub reason: String,
    /// The end time, average or range the FAA gives, as written.
    pub detail: Option<String>,
}

fn tag<'a>(s: &'a str, name: &str) -> Option<&'a str> {
    let open = format!("<{name}>");
    let i = s.find(&open)? + open.len();
    let j = s[i..].find(&format!("</{name}>"))?;
    Some(s[i..i + j].trim())
}

/// Every ground stop, ground delay program and general delay in the status XML
/// (airport closures are left out: mostly general aviation notices).
pub fn parse(xml: &str) -> Vec<Status> {
    let mut out = Vec::new();
    for block in xml.split("<Delay_type>").skip(1) {
        let name = tag(block, "Name").unwrap_or_default();
        let kind = if name.contains("Ground Stop") {
            "ground_stop"
        } else if name.contains("Ground Delay") {
            "ground_delay"
        } else if name.contains("Arrival/Departure") || name.contains("General") {
            "delay"
        } else {
            continue;
        };
        for item in block.split("<ARPT>").skip(1) {
            let airport = item.split("</ARPT>").next().unwrap_or_default().trim();
            if airport.is_empty() || airport.len() > 4 {
                continue;
            }
            let detail = tag(item, "End_Time")
                .map(|t| format!("until {t}"))
                .or_else(|| tag(item, "Avg").map(|a| format!("average {a}")))
                .or_else(|| Some(format!("{} to {}", tag(item, "Min")?, tag(item, "Max")?)));
            out.push(Status {
                airport: airport.to_string(),
                kind,
                reason: tag(item, "Reason").unwrap_or_default().to_string(),
                detail,
            });
        }
    }
    out
}

fn label(kind: &str) -> &'static str {
    match kind {
        "ground_stop" => "Ground stop",
        "ground_delay" => "Ground delay program",
        _ => "Delays",
    }
}

/// The map rows: one per airport on the list, its most severe status.
pub fn layer_events(statuses: &[Status], now: i64) -> Vec<MapEvent> {
    let rank = |k: &str| match k {
        "ground_stop" => 0,
        "ground_delay" => 1,
        _ => 2,
    };
    let mut out: Vec<MapEvent> = Vec::new();
    let mut sorted: Vec<&Status> = statuses.iter().collect();
    sorted.sort_by_key(|s| rank(s.kind));
    for s in sorted {
        if out.iter().any(|e| e.key == s.airport) {
            continue;
        }
        let Some((code, name, lat, lon)) = AIRPORTS.iter().find(|a| a.0 == s.airport) else {
            continue;
        };
        out.push(MapEvent {
            key: code.to_string(),
            name: format!("{} at {name} ({code})", label(s.kind)),
            lat: *lat,
            lon: *lon,
            observed_at: now,
            country: Some("US".into()),
            props: json!({
                "airport": code,
                "status": label(s.kind),
                "kind": s.kind,
                "reason": s.reason,
                "detail": s.detail,
                "source": "FAA NAS status",
            }),
        });
    }
    out
}

/// Log this poll's ground stops and delay programs by the hour (idempotent).
async fn log(db: &Db, statuses: &[Status], now: i64) -> Result<(), tokio_postgres::Error> {
    let hour = now - now.rem_euclid(3_600);
    for s in statuses.iter().filter(|s| s.kind != "delay") {
        db.client()
            .execute(
                "INSERT INTO ground_stop_log (airport, hour, kind, reason) VALUES ($1, to_timestamp($2::float8), $3, $4) \
                 ON CONFLICT (airport, hour, kind) DO NOTHING",
                &[&s.airport, &(hour as f64), &s.kind, &s.reason],
            )
            .await?;
    }
    Ok(())
}

pub async fn fetch_layer(
    client: reqwest::Client,
    db: Arc<Db>,
) -> Result<Vec<MapEvent>, LayerError> {
    let xml = get_text(&client, URL).await?;
    let now = chrono::Utc::now().timestamp();
    let statuses = parse(&xml);
    log(&db, &statuses, now)
        .await
        .map_err(|e| LayerError::Db(e.to_string()))?;
    Ok(layer_events(&statuses, now))
}

/// Parse `gs:<airport>:<start>..<end>`.
pub fn parse_query(q: &str) -> Option<(String, i64, i64)> {
    let rest = q.trim().strip_prefix("gs:")?;
    let (airport, window) = rest.split_once(':')?;
    let (a, b) = window.split_once("..")?;
    let ok = (3..=4).contains(&airport.len()) && airport.chars().all(|c| c.is_ascii_alphanumeric());
    ok.then(|| (airport.to_uppercase(), a.parse().ok(), b.parse().ok()))
        .and_then(|(ap, a, b)| Some((ap, a?, b?)))
}

/// `ground_stop`, query `gs:<airport>:<start>..<end>`: the logged hours with a
/// ground stop at the airport in the window (read from the engine's own poll log).
pub struct GroundStops {
    db: Arc<Db>,
}

impl GroundStops {
    pub fn new(db: Arc<Db>) -> Self {
        Self { db }
    }
}

#[async_trait]
impl FeedAdapter for GroundStops {
    fn source_id(&self) -> &str {
        "ground_stop"
    }

    async fn fetch(&self, query: &str) -> Result<FeedReading, FeedError> {
        let (airport, start, end) =
            parse_query(query).ok_or_else(|| FeedError::Parse(format!("bad query {query}")))?;
        let row = self
            .db
            .client()
            .query_one(
                "SELECT count(*)::int8 FROM ground_stop_log WHERE airport = $1 AND kind = 'ground_stop' \
                 AND hour > to_timestamp($2::float8) - interval '1 hour' AND hour < to_timestamp($3::float8)",
                &[&airport, &(start as f64), &(end as f64)],
            )
            .await
            .map_err(|e| FeedError::Http(e.to_string()))?;
        Ok(FeedReading {
            value: row.get(0),
            observed_at: crate::feeds::observed_at(Some(end)),
        })
    }

    fn as_of(&self, query: &str) -> Option<i64> {
        parse_query(query).map(|(_, _, end)| end)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const XML: &str = "<AIRPORT_STATUS_INFORMATION><Update_Time>Sat</Update_Time>\
      <Delay_type><Name>Ground Stop Programs</Name><Ground_Stop_List><Program><ARPT>SFO</ARPT><Reason>weather / thunderstorms</Reason><End_Time>6:45 pm EDT</End_Time></Program></Ground_Stop_List></Delay_type>\
      <Delay_type><Name>Ground Delay Programs</Name><Ground_Delay_List><Ground_Delay><ARPT>EWR</ARPT><Reason>volume</Reason><Avg>1 hour and 3 minutes</Avg><Max>2 hours</Max></Ground_Delay><Ground_Delay><ARPT>SFO</ARPT><Reason>wind</Reason><Avg>40 minutes</Avg></Ground_Delay></Ground_Delay_List></Delay_type>\
      <Delay_type><Name>General Arrival/Departure Delay Info</Name><Arrival_Departure_Delay_List><Delay><ARPT>LGA</ARPT><Reason>TM Initiatives:MIT:VOL</Reason><Arrival_Departure Type=\"Departure\"><Min>16 minutes</Min><Max>30 minutes</Max><Trend>Increasing</Trend></Arrival_Departure></Delay></Arrival_Departure_Delay_List></Delay_type>\
      <Delay_type><Name>Airport Closures</Name><Airport_Closure_List><Airport><ARPT>LAX</ARPT><Reason>!LAX CLSD GA</Reason></Airport></Airport_Closure_List></Delay_type>\
      </AIRPORT_STATUS_INFORMATION>";

    #[test]
    fn reads_stops_delay_programs_and_delays_but_not_closures() {
        let s = parse(XML);
        let kinds: Vec<(&str, &str)> = s.iter().map(|x| (x.airport.as_str(), x.kind)).collect();
        assert_eq!(
            kinds,
            [
                ("SFO", "ground_stop"),
                ("EWR", "ground_delay"),
                ("SFO", "ground_delay"),
                ("LGA", "delay")
            ]
        );
        assert_eq!(s[0].detail.as_deref(), Some("until 6:45 pm EDT"));
        assert_eq!(s[1].detail.as_deref(), Some("average 1 hour and 3 minutes"));
        assert_eq!(s[3].detail.as_deref(), Some("16 minutes to 30 minutes"));
    }

    #[test]
    fn one_point_per_airport_with_its_most_severe_status() {
        let out = layer_events(&parse(XML), 100);
        let names: Vec<&str> = out.iter().map(|e| e.name.as_str()).collect();
        assert_eq!(
            names,
            [
                "Ground stop at San Francisco (SFO)",
                "Ground delay program at Newark (EWR)",
                "Delays at New York LaGuardia (LGA)"
            ]
        );
    }

    #[test]
    fn reads_the_query() {
        assert_eq!(parse_query("gs:sfo:1..2"), Some(("SFO".into(), 1, 2)));
        assert_eq!(parse_query("gs:SF'O:1..2"), None);
        assert_eq!(parse_query("gs:SFO"), None);
    }
}
