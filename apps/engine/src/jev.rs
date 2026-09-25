//! Jev, TypeSafe's decision model on OpenRouter: a typed answer with probabilities
//! instead of text, about 300 ms and $0.000015 a question (tested 2026-09-25). The
//! instability index rates headlines with it. Headlines are untrusted text; the
//! answer is only a number for a display only index.
use std::time::Duration;

use serde::Deserialize;

const URL: &str = "https://openrouter.ai/api/v1/systemone";
pub const MODEL: &str = "typesafe/jev-1.13";

/// The threat levels a headline is rated on; the answer is the expected level, 0..4.
pub const THREAT_LEVELS: [&str; 5] = [
    "Not a security or stability event (culture, sports, business, celebrity)",
    "Minor: political dispute, verbal criticism, small peaceful protest",
    "Moderate: large protests, clashes, arrests, a violent crime",
    "High: deadly attack, riots with deaths, armed clashes",
    "Critical: war, mass casualty event, coup",
];

#[derive(Debug, thiserror::Error)]
pub enum JevError {
    #[error("jev request failed: {0}")]
    Http(String),
    #[error("jev answer unreadable: {0}")]
    Answer(String),
}

pub struct Jev {
    http: reqwest::Client,
    key: String,
}

/// The score question's answer and the call's cost in USD.
pub fn parse_score(body: &str, question: &str) -> Result<(f64, f64), JevError> {
    #[derive(Deserialize)]
    struct Answer {
        score: f64,
    }
    #[derive(Deserialize, Default)]
    struct Usage {
        #[serde(default)]
        cost: f64,
    }
    #[derive(Deserialize)]
    struct Reply {
        answers: std::collections::HashMap<String, Answer>,
        #[serde(default)]
        usage: Usage,
    }
    let r: Reply = serde_json::from_str(body).map_err(|e| JevError::Answer(e.to_string()))?;
    let a = r
        .answers
        .get(question)
        .ok_or_else(|| JevError::Answer(format!("no answer to {question}")))?;
    Ok((a.score, r.usage.cost))
}

impl Jev {
    pub fn new(key: &str) -> Self {
        Self {
            http: reqwest::Client::builder()
                .timeout(Duration::from_secs(30))
                .build()
                .expect("reqwest client"),
            key: key.to_string(),
        }
    }

    /// How severe a headline is as a security or stability signal for its country,
    /// 0..4 (THREAT_LEVELS), and the cost.
    pub async fn threat(&self, headline: &str) -> Result<(f64, f64), JevError> {
        let body = serde_json::json!({
            "model": MODEL,
            "state": { "headline": headline },
            "questions": { "threat": {
                "type": "score",
                "instructions": "How severe is this headline as a security or stability signal for its country?",
                "criteria": THREAT_LEVELS,
            }},
        });
        let res = self
            .http
            .post(URL)
            .bearer_auth(&self.key)
            .json(&body)
            .send()
            .await
            .map_err(|e| JevError::Http(e.without_url().to_string()))?;
        let status = res.status();
        let text = res
            .text()
            .await
            .map_err(|e| JevError::Http(e.to_string()))?;
        if !status.is_success() {
            return Err(JevError::Http(format!("status {status}")));
        }
        parse_score(&text, "threat")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_score_and_the_cost() {
        // The live answer of 2026-09-25 for "RSF drone strikes kill 40 civilians".
        let body = r#"{"model":"typesafe/jev-1.13-20260917","answers":{"threat":{"type":"score","score":3.98,"legend":{"0":"a"},"probabilities":{"3":0.02,"4":0.98},"confidence":0.98}},"usage":{"input_tokens":365,"output_tokens":18,"cost":1.533e-05},"provider":"TypeSafe"}"#;
        assert_eq!(parse_score(body, "threat").unwrap(), (3.98, 1.533e-05));
        assert!(parse_score(body, "other").is_err());
        assert!(parse_score("{}", "threat").is_err());
    }
}
