//! IODA internet outages (keyless, Georgia Tech; spec 0019 AC-20): each country's
//! overall outage score of the last 24 hours, the instability index's information
//! part and a trigger for suggested markets (spec 0019 AC-26).
use std::collections::HashMap;

use serde_json::Value;

const SUMMARY: &str = "https://api.ioda.inetintel.cc.gatech.edu/v2/outages/summary";

/// Country (ISO2) to its overall outage score and event count.
pub fn parse(body: &str) -> HashMap<String, (f64, i64)> {
    let Ok(v) = serde_json::from_str::<Value>(body) else {
        return HashMap::new();
    };
    v.get("data")
        .and_then(Value::as_array)
        .map(|list| {
            list.iter()
                .filter_map(|e| {
                    let code = e.pointer("/entity/code")?.as_str()?;
                    let score = e.pointer("/scores/overall")?.as_f64()?;
                    let n = e.get("event_cnt").and_then(Value::as_i64).unwrap_or(0);
                    (code.len() == 2).then(|| (code.to_uppercase(), (score, n)))
                })
                .collect()
        })
        .unwrap_or_default()
}

/// The last 24 hours' outage scores; empty when IODA does not answer.
pub async fn scores(client: &reqwest::Client, now: i64) -> HashMap<String, (f64, i64)> {
    let url = format!(
        "{SUMMARY}?from={}&until={now}&entityType=country&limit=300",
        now - 86_400
    );
    match super::get_text(client, &url).await {
        Ok(body) => parse(&body),
        Err(e) => {
            tracing::warn!(error = %e, "ioda outages unavailable");
            HashMap::new()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_scores_by_country() {
        let body = r#"{"data":[{"scores":{"overall":904521162.4},"event_cnt":3,"entity":{"code":"IQ","type":"country"}},
          {"scores":{"overall":319403.8},"event_cnt":1,"entity":{"code":"ST"}},{"scores":{},"entity":{"code":"XX"}}]}"#;
        let s = parse(body);
        assert_eq!(s.get("IQ"), Some(&(904_521_162.4, 3)));
        assert_eq!(s.len(), 2);
        assert!(parse("not json").is_empty());
    }
}
