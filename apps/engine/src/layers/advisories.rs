//! US travel advisories (keyless, travel.state.gov; spec 0019 AC-20): each country's
//! advisory level, read every 6 hours into `travel_advisories`. Level 4 ("do not
//! travel") and level 3 ("reconsider travel") floor the instability index. A title
//! reads "<country> - Level <n>: <words>"; the highest level per country counts.
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use crate::db::Db;

const RSS: &str = "https://travel.state.gov/_res/rss/TAsTWs.xml";

/// Country (ISO2) to its highest advisory level, from the RSS titles.
pub fn parse(xml: &str) -> HashMap<String, (u8, String)> {
    let geo = crate::geo::countries();
    let mut out: HashMap<String, (u8, String)> = HashMap::new();
    for item in xml.split("<item>").skip(1) {
        let Some(title) = item
            .split("<title>")
            .nth(1)
            .and_then(|t| t.split("</title>").next())
        else {
            continue;
        };
        let title = title.replace("&amp;", "&");
        let Some(level) = title
            .split("Level ")
            .nth(1)
            .and_then(|l| l.chars().next())
            .and_then(|c| c.to_digit(10))
            .filter(|l| (1..=4).contains(l))
        else {
            continue;
        };
        let place = title.split(" - ").next().unwrap_or(&title);
        let Some(iso) = geo.iso_named(place) else {
            continue;
        };
        let entry = out.entry(iso.to_string()).or_insert((0, String::new()));
        if level as u8 > entry.0 {
            *entry = (level as u8, title.clone());
        }
    }
    out
}

async fn refresh(db: &Db, client: &reqwest::Client) -> anyhow::Result<usize> {
    let xml = super::get_text(client, RSS).await?;
    let levels = parse(&xml);
    for (iso, (level, title)) in &levels {
        db.client()
            .execute(
                "INSERT INTO travel_advisories (country, level, title, updated_at) VALUES ($1, $2, $3, now()) \
                 ON CONFLICT (country) DO UPDATE SET level = EXCLUDED.level, title = EXCLUDED.title, updated_at = now()",
                &[iso, &(*level as i16), title],
            )
            .await?;
    }
    Ok(levels.len())
}

/// Read the advisories every 6 hours.
pub async fn run(db: Arc<Db>) {
    let client = super::http();
    loop {
        match refresh(&db, &client).await {
            Ok(n) => tracing::info!(countries = n, "travel advisories"),
            Err(e) => tracing::warn!(error = %e, "travel advisories failed"),
        }
        tokio::time::sleep(Duration::from_secs(6 * 3_600)).await;
    }
}

/// The stored advisory levels (the index floors).
pub async fn levels(db: &Db) -> Result<HashMap<String, u8>, tokio_postgres::Error> {
    let rows = db
        .client()
        .query("SELECT country, level FROM travel_advisories", &[])
        .await?;
    Ok(rows
        .into_iter()
        .map(|r| (r.get::<_, String>(0), r.get::<_, i16>(1) as u8))
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_each_country_s_highest_level() {
        let xml = "<rss><channel>\
          <item><title>Curaçao - Level 1: Exercise Normal Precautions</title></item>\
          <item><title>Ukraine - Level 4: Do Not Travel</title></item>\
          <item><title>Mainland China, Hong Kong &amp; Macau - See Summaries - Level 3: Reconsider Travel</title></item>\
          <item><title>Mexico - Level 2: Exercise Increased Caution</title></item>\
          <item><title>Mexico - Level 3: Reconsider Travel</title></item>\
          <item><title>Worldwide Caution</title></item>\
        </channel></rss>";
        let l = parse(xml);
        assert_eq!(l.get("UA").map(|x| x.0), Some(4));
        assert_eq!(l.get("CN").map(|x| x.0), Some(3));
        assert_eq!(l.get("MX").map(|x| x.0), Some(3));
        assert_eq!(l.len(), 3, "{l:?}"); // Curaçao is not on the map; the caution has no level
    }
}
