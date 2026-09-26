//! Country instability index (spec 0006 AC-10, spec 0016 slice 5): every 15
//! minutes, per country, from the ingested rows only, on the cii-v3 formula
//! (cii/mod.rs): UCDP deaths of 365 days, the surge of violent GDELT events against
//! the country's usual share of the world's, the severe share of its Jev rated headlines (threat.rs),
//! and quakes and fires. Every country with a signal or an earlier row is written,
//! so a country that went quiet falls instead of keeping its old score. Display
//! only; never a resolver.
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::Duration;

use crate::cii::{band, parts, trend_label, Inputs};
use crate::db::Db;

use super::store;

/// One pass: returns the countries written.
pub async fn compute_once(db: &Db) -> Result<usize, super::LayerError> {
    let ucdp = store::ucdp_deaths_by_country(db, 365).await?;
    let violent = store::violent_counts(db).await?;
    let (world_today, world_before) = violent
        .values()
        .fold((0.0, 0.0), |(t, b), (vt, vb)| (t + vt, b + vb));
    let threats = store::headline_threats(db).await?;
    let quakes = store::counts_by_country(db, "quakes", 7.0 * 24.0, Some(("mag", 4.5))).await?;
    let fires = store::counts_by_country(db, "fires", 24.0, None).await?;
    // cii-v4 (spec 0019 AC-20): military flights, outages and travel advisories.
    store::log_military(db).await?;
    let military = store::military_rates(db).await?;
    let outages = super::ioda::scores(&super::http(), chrono::Utc::now().timestamp()).await;
    let advisories = super::advisories::levels(db)
        .await
        .map_err(|e| super::LayerError::Db(e.to_string()))?;
    let previous: HashMap<String, f64> = store::ranked_countries(db).await?.into_iter().collect();
    let mut isos: HashSet<&String> = previous.keys().collect();
    isos.extend(ucdp.keys());
    isos.extend(violent.keys());
    isos.extend(threats.keys());
    isos.extend(quakes.keys());
    isos.extend(fires.keys());
    isos.extend(military.keys());
    isos.extend(outages.keys());
    isos.extend(advisories.keys());
    let get = |m: &HashMap<String, i64>, k: &String| m.get(k).copied().unwrap_or(0);
    let mut written = 0usize;
    for iso in isos {
        let (severe_24h, rated_24h) = threats.get(iso).copied().unwrap_or((0, 0));
        let p = parts(&Inputs {
            ucdp_deaths_365d: get(&ucdp, iso),
            violent_today: violent.get(iso).map_or(0.0, |v| v.0),
            violent_before: violent.get(iso).map_or(0.0, |v| v.1),
            world_today,
            world_before,
            severe_24h,
            rated_24h,
            quakes_45_7d: get(&quakes, iso),
            fires_24h: get(&fires, iso),
            military_today: military.get(iso).map_or(0.0, |m| m.0),
            military_week: military.get(iso).map_or(0.0, |m| m.1),
            outage_score: outages.get(iso).map_or(0.0, |o| o.0),
            advisory: advisories.get(iso).copied(),
        });
        let score = p.score().round();
        let (sub_c, sub_u, sub_s, sub_i) = p.subs();
        let trend = trend_label(previous.get(iso).copied(), score);
        db.write_country_instability(&crate::db::Instability {
            country: iso,
            score,
            trend,
            band: band(score),
            advisory: p.advisory,
            subs: (sub_u, sub_c, sub_s, sub_i),
        })
        .await
        .map_err(|e| super::LayerError::Db(e.to_string()))?;
        written += 1;
    }
    Ok(written)
}

const SPEC: super::LayerSpec = super::LayerSpec {
    job: "instability",
    layer: "instability",
    source: "gdelt",
    interval_secs: 900,
    window_secs: 0,
    retention_secs: 0,
    replace_set: false,
};

pub async fn run(db: Arc<Db>, every: Duration) {
    // Let the first layer runs land before the first score.
    tokio::time::sleep(Duration::from_secs(45)).await;
    loop {
        match compute_once(&db).await {
            Ok(n) => {
                tracing::info!(
                    countries = n,
                    version = crate::cii::VERSION,
                    "instability index"
                );
                let _ =
                    store::job_result(&db, &SPEC, Some(n as i32), super::empty_result_error(n, 0))
                        .await;
            }
            Err(e) => {
                tracing::warn!(error = %e, "instability index failed");
                let _ = store::job_result(&db, &SPEC, None, Some(&e.to_string())).await;
            }
        }
        tokio::time::sleep(every).await;
    }
}
