//! OpenRouter call for the market factory (spec 0008). A cheap model proposes a
//! threshold (and words a question, kept for the audit trail); every money and
//! resolvability critical field is decided in code (factory::mod, factory::job),
//! including the published question, which code words from the binding so the text
//! and the settlement can never disagree. The model output is untrusted data:
//! `parse_authored` extracts strict JSON and nothing else.
use serde_json::Value;

use super::DraftError;

const ENDPOINT: &str = "https://openrouter.ai/api/v1/chat/completions";
const TEMPERATURE: f64 = 0.4;

/// What the model is allowed to author (untrusted).
#[derive(Debug, Clone, PartialEq)]
pub struct Authored {
    pub question: String,
    pub threshold: f64,
    /// The model's chance that it trades above the threshold (spec 0019 AC-14), bps.
    pub prior_bps: Option<i32>,
}

/// The price factory's system prompt; its hash is the stored prompt version.
pub const PRICE_SYSTEM: &str = "You propose thresholds for neutral, verifiable yes/no prediction markets on live prices. \
        Output STRICT JSON only: {\"question\": string, \"threshold\": number, \"prior\": integer}. No prose, no markdown. \
        The threshold is a plain number in the same unit as the current price. Keep the question under 140 characters. \
        prior: your honest chance in percent (1 to 99) that it trades above the threshold at resolve time.";

/// One model call as stored with the draft (AC-13): what was asked and answered.
#[derive(Debug, Clone)]
pub struct Exchange {
    pub authored: Authored,
    pub prompt: String,
    pub response: String,
    /// The model OpenRouter actually routed to.
    pub model_version: Option<String>,
    pub sampling: Value,
    pub prompt_version: String,
}

#[derive(Debug, thiserror::Error)]
pub enum AuthorError {
    #[error("http error: {0}")]
    Http(String),
    #[error("model returned no usable JSON")]
    NoJson,
    #[error(transparent)]
    Draft(#[from] DraftError),
}

/// Extract {question, threshold} from the model's message content. Tolerates the
/// model wrapping the JSON in prose or a code fence: we take the first {...} block.
pub fn parse_authored(content: &str) -> Result<Authored, AuthorError> {
    let start = content.find('{').ok_or(AuthorError::NoJson)?;
    let end = content.rfind('}').ok_or(AuthorError::NoJson)?;
    if end <= start {
        return Err(AuthorError::NoJson);
    }
    let v: Value = serde_json::from_str(&content[start..=end]).map_err(|_| AuthorError::NoJson)?;
    let question = v
        .get("question")
        .and_then(|q| q.as_str())
        .ok_or(AuthorError::NoJson)?
        .trim()
        .to_string();
    let threshold = v
        .get("threshold")
        .and_then(|t| {
            t.as_f64().or_else(|| {
                t.as_str().and_then(|s| {
                    s.trim()
                        .trim_start_matches('$')
                        .replace(',', "")
                        .parse()
                        .ok()
                })
            })
        })
        .filter(|t: &f64| t.is_finite() && *t > 0.0)
        .ok_or(AuthorError::NoJson)?;
    if question.is_empty() {
        return Err(AuthorError::NoJson);
    }
    Ok(Authored {
        question,
        threshold,
        prior_bps: v
            .get("prior")
            .map(|p| crate::agent::drafts::prior_bps(Some(p))),
    })
}

/// The user message for a price seed: the instrument, its live price and the horizon.
pub fn prompt_for(subject: &str, current_usd: f64, horizon_hours: i64) -> String {
    format!(
        "Instrument: {subject}. Current price: {current_usd} USD. The market resolves in {horizon_hours} hours. \
        Propose a price threshold between 0.5 and 3 percent away from the current price (above or below it) that makes \
        \"will it trade above the threshold at resolve time\" genuinely uncertain over that horizon, and word that question."
    )
}

/// Build the OpenRouter request body. The system prompt pins strict JSON.
pub fn request_body(model: &str, prompt: &str) -> Value {
    let system = PRICE_SYSTEM;
    serde_json::json!({
        "model": model,
        "messages": [
            { "role": "system", "content": system },
            { "role": "user", "content": prompt }
        ],
        "temperature": TEMPERATURE,
        "max_tokens": 200
    })
}

/// Call OpenRouter and return what the model authored (untrusted; validate after).
pub async fn author(
    client: &reqwest::Client,
    api_key: &str,
    model: &str,
    prompt: &str,
) -> Result<Exchange, AuthorError> {
    let resp = client
        .post(ENDPOINT)
        .bearer_auth(api_key)
        .json(&request_body(model, prompt))
        .send()
        .await
        .map_err(|e| AuthorError::Http(e.to_string()))?;
    if !resp.status().is_success() {
        return Err(AuthorError::Http(format!("status {}", resp.status())));
    }
    let v: Value = resp
        .json()
        .await
        .map_err(|e| AuthorError::Http(e.to_string()))?;
    let content = v
        .get("choices")
        .and_then(|c| c.get(0))
        .and_then(|c| c.get("message"))
        .and_then(|m| m.get("content"))
        .and_then(|c| c.as_str())
        .ok_or(AuthorError::NoJson)?;
    Ok(Exchange {
        authored: parse_authored(content)?,
        prompt: prompt.to_string(),
        response: content.to_string(),
        model_version: v.get("model").and_then(Value::as_str).map(str::to_string),
        sampling: serde_json::json!({ "temperature": TEMPERATURE }),
        prompt_version: crate::agent::model::prompt_version(PRICE_SYSTEM),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_strict_json() {
        let a = parse_authored(r#"{"question":"Will X exceed 50?","threshold":50}"#).unwrap();
        assert_eq!(a.question, "Will X exceed 50?");
        assert_eq!(a.threshold, 50.0);
        assert_eq!(a.prior_bps, None);
        let p = parse_authored(r#"{"question":"Q?","threshold":1,"prior":42}"#).unwrap();
        assert_eq!(p.prior_bps, Some(4_200));
        assert_eq!(
            parse_authored(r#"{"question":"Q?","threshold":88250.5}"#)
                .unwrap()
                .threshold,
            88_250.5
        );
    }

    #[test]
    fn tolerates_a_code_fence_prose_and_a_formatted_number() {
        let a = parse_authored(
            "Sure!\n```json\n{\"question\": \"Q?\", \"threshold\": \"$88,000\"}\n```",
        )
        .unwrap();
        assert_eq!(a.threshold, 88_000.0);
        assert_eq!(a.question, "Q?");
    }

    #[test]
    fn rejects_missing_fields_junk_and_non_positive_thresholds() {
        assert!(parse_authored("no json here").is_err());
        assert!(parse_authored(r#"{"threshold":1}"#).is_err()); // no question
        assert!(parse_authored(r#"{"question":""}"#).is_err()); // empty question / no threshold
        assert!(parse_authored(r#"{"question":"Q?","threshold":-3}"#).is_err());
    }

    #[test]
    fn request_body_pins_model_and_messages() {
        let b = request_body("openai/gpt-4o-mini", &prompt_for("Bitcoin", 86_664.31, 24));
        assert_eq!(b.get("model").unwrap(), "openai/gpt-4o-mini");
        assert_eq!(b.get("messages").unwrap().as_array().unwrap().len(), 2);
    }
}
