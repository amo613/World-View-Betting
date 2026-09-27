//! The agent's model (spec 0017 evidence child, "Agent model"): `AGENT_MODEL` through
//! OpenRouter with a strict JSON schema, temperature 0 and bounded output, the cost
//! read from OpenRouter's usage, and the daily budget `AGENT_COST_BUDGET_DAILY`. It
//! writes free form rules, approves user markets and judges free form evidence; every
//! answer is untrusted data that code checks before anything acts on it, and every
//! call is one `agent_runs` row.
use serde_json::{json, Value};

use crate::db::Db;

const ENDPOINT: &str = "https://openrouter.ai/api/v1/chat/completions";

/// The model client, built once at startup.
pub struct Model {
    client: reqwest::Client,
    key: String,
    pub name: String,
    /// AGENT_COST_BUDGET_DAILY in USD.
    pub budget_daily_usd: f64,
}

/// One answer: the JSON value of the schema, the raw text, the routed model and its cost.
#[derive(Debug, Clone)]
pub struct Reply {
    pub value: Value,
    pub prompt: String,
    pub raw: String,
    pub model: String,
    pub cost_usd: f64,
    /// The system prompt's version (spec 0019 AC-14): a short hash of its text.
    pub prompt_version: String,
}

/// A prompt's version: the first 8 hex digits of the SHA-256 of its text, so every
/// wording change is a new version with no bookkeeping.
pub fn prompt_version(system: &str) -> String {
    use sha2::{Digest, Sha256};
    Sha256::digest(system.as_bytes())
        .iter()
        .take(4)
        .map(|b| format!("{b:02x}"))
        .collect()
}

#[derive(Debug, thiserror::Error)]
pub enum ModelError {
    #[error("the model call failed: {0}")]
    Http(String),
    /// An answer without a JSON object: kept whole (its text and cost) for the run row.
    #[error("the model returned no JSON of the schema")]
    NoJson(Box<Reply>),
}

impl ModelError {
    /// The answer behind the error, when there was one (its cost still counts).
    pub fn reply(&self) -> Option<&Reply> {
        match self {
            ModelError::NoJson(r) => Some(r),
            ModelError::Http(_) => None,
        }
    }
}

/// The request: the system rules, the user message, a strict JSON schema, temperature 0
/// and at most `max_tokens`; OpenRouter reports the cost in its usage.
pub fn request_body(
    model: &str,
    schema_name: &str,
    schema: &Value,
    system: &str,
    user: &str,
    max_tokens: u32,
) -> Value {
    json!({
        "model": model,
        "messages": [
            { "role": "system", "content": system },
            { "role": "user", "content": user }
        ],
        "temperature": 0,
        "max_tokens": max_tokens,
        "response_format": {
            "type": "json_schema",
            "json_schema": { "name": schema_name, "strict": true, "schema": schema }
        },
        // No hidden reasoning: it spent the whole output budget and left no answer
        // (finish_reason "length", content null), and the answer must stay bounded.
        "reasoning": { "enabled": false },
        "usage": { "include": true }
    })
}

/// The answer's JSON object (None when it holds none), its raw text, the routed model
/// and the cost (0 when not reported). Tolerates a code fence around the JSON.
pub fn parse_reply(body: &Value) -> (Option<Value>, String, Option<String>, f64) {
    let content = body
        .pointer("/choices/0/message/content")
        .and_then(Value::as_str)
        .unwrap_or_default();
    let value = match (content.find('{'), content.rfind('}')) {
        (Some(start), Some(end)) if end > start => {
            serde_json::from_str::<Value>(&content[start..=end])
                .ok()
                .filter(Value::is_object)
        }
        _ => None,
    };
    let cost = body
        .pointer("/usage/cost")
        .and_then(Value::as_f64)
        .filter(|c| c.is_finite() && *c >= 0.0)
        .unwrap_or(0.0);
    let model = body
        .get("model")
        .and_then(Value::as_str)
        .map(str::to_string);
    let raw = if content.is_empty() {
        body.pointer("/choices/0")
            .map(Value::to_string)
            .unwrap_or_default()
    } else {
        content.to_string()
    };
    (value, raw, model, cost)
}

impl Model {
    pub fn new(key: String, name: String, budget_daily_usd: f64) -> Self {
        Self {
            client: crate::layers::http(),
            key,
            name,
            budget_daily_usd,
        }
    }

    /// Ask once and return the checked JSON answer (untrusted; validate after).
    pub async fn ask(
        &self,
        schema_name: &str,
        schema: &Value,
        system: &str,
        user: &str,
        max_tokens: u32,
    ) -> Result<Reply, ModelError> {
        let resp = self
            .client
            .post(ENDPOINT)
            .bearer_auth(&self.key)
            .timeout(std::time::Duration::from_secs(90))
            .json(&request_body(
                &self.name,
                schema_name,
                schema,
                system,
                user,
                max_tokens,
            ))
            .send()
            .await
            .map_err(|e| ModelError::Http(e.without_url().to_string()))?;
        if !resp.status().is_success() {
            return Err(ModelError::Http(format!(
                "OpenRouter answered {}",
                resp.status()
            )));
        }
        let body: Value = resp
            .json()
            .await
            .map_err(|e| ModelError::Http(e.to_string()))?;
        let (value, raw, model, cost_usd) = parse_reply(&body);
        let reply = Reply {
            value: value.clone().unwrap_or(Value::Null),
            prompt: format!("{system}\n\n{user}"),
            raw,
            model: model.unwrap_or_else(|| self.name.clone()),
            cost_usd,
            prompt_version: prompt_version(system),
        };
        match value {
            Some(_) => Ok(reply),
            None => Err(ModelError::NoJson(Box::new(reply))),
        }
    }

    /// Whether today's (UTC) model spend is still under the daily budget.
    pub async fn budget_left(&self, db: &Db) -> Result<bool, tokio_postgres::Error> {
        Ok(spent_today(db).await? < self.budget_daily_usd)
    }
}

/// The run kinds of the OSINT analyst (spec 0021): they have their own daily budget and
/// never count against the agent's.
pub const OSINT_KINDS: [&str; 3] = ["osint_analyze", "osint_confirm", "osint_assess"];

/// The model cost of the agent's runs since UTC midnight, in USD (OSINT runs excluded).
pub async fn spent_today(db: &Db) -> Result<f64, tokio_postgres::Error> {
    spent_since_midnight(db, false).await
}

/// The model cost of the OSINT runs since UTC midnight, in USD (spec 0021 AC-18).
pub async fn osint_spent_today(db: &Db) -> Result<f64, tokio_postgres::Error> {
    spent_since_midnight(db, true).await
}

async fn spent_since_midnight(db: &Db, osint: bool) -> Result<f64, tokio_postgres::Error> {
    let kinds: Vec<&str> = OSINT_KINDS.to_vec();
    let row = db
        .client()
        .query_one(
            "SELECT coalesce(sum(cost_usd), 0)::float8 FROM agent_runs \
             WHERE started_at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' \
               AND (kind::text = ANY($1)) = $2",
            &[&kinds, &osint],
        )
        .await?;
    Ok(row.get(0))
}

/// Where a model run belongs: a draft (rules, approval), a market (judgment), or a
/// factory seed whose answer made no draft (its cost still counts).
#[derive(Debug, Clone, Copy)]
pub enum Subject {
    Draft(i64),
    Market(i64),
    Seed,
}

/// One model run as an `agent_runs` row.
pub struct ModelRun<'a> {
    pub subject: Subject,
    pub kind: &'a str,
    pub verdict: &'a str,
    pub reason: Option<&'a str>,
    pub outcome: Option<u8>,
    pub evidence_ids: &'a [i64],
    pub reply: Option<&'a Reply>,
    pub error: Option<&'a str>,
}

pub async fn record(db: &Db, run: &ModelRun<'_>) -> Result<i64, tokio_postgres::Error> {
    let (market, draft) = match run.subject {
        Subject::Draft(id) => (None, Some(id)),
        Subject::Market(id) => (Some(id), None),
        Subject::Seed => (None, None),
    };
    let r = run.reply;
    let row = db
        .client()
        .query_one(
            "INSERT INTO agent_runs (market_id, draft_id, kind, finished_at, model, prompt, response, evidence_ids, verdict, reason, outcome_index, cost_usd, error, prompt_version) \
             VALUES ($1, $2, $3::text::agent_run_kind, now(), $4, $5, $6, $7, $8::text::agent_verdict, $9, $10, $11::float8::numeric, $12, $13) RETURNING id",
            &[
                &market,
                &draft,
                &run.kind,
                &r.map(|r| r.model.as_str()),
                &r.map(|r| r.prompt.as_str()),
                &r.map(|r| r.raw.as_str()),
                &json!(run.evidence_ids),
                &run.verdict,
                &run.reason,
                &run.outcome.map(i16::from),
                &r.map(|r| r.cost_usd),
                &run.error,
                &r.map(|r| r.prompt_version.as_str()),
            ],
        )
        .await?;
    Ok(row.get(0))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_request_pins_a_strict_schema_temperature_zero_and_the_usage() {
        let schema = json!({ "type": "object", "properties": { "ok": { "type": "boolean" } }, "required": ["ok"], "additionalProperties": false });
        let b = request_body(
            "anthropic/claude-sonnet-5",
            "check",
            &schema,
            "sys",
            "user",
            300,
        );
        assert_eq!(b["model"], "anthropic/claude-sonnet-5");
        assert_eq!(b["temperature"], 0);
        assert_eq!(b["max_tokens"], 300);
        assert_eq!(b["response_format"]["json_schema"]["strict"], true);
        assert_eq!(b["response_format"]["json_schema"]["schema"], schema);
        assert_eq!(b["usage"]["include"], true);
        assert_eq!(b["reasoning"]["enabled"], false);
        assert_eq!(b["messages"][0]["role"], "system");
    }

    #[test]
    fn a_reply_yields_its_json_model_and_cost() {
        let body = json!({
            "model": "anthropic/claude-sonnet-5",
            "choices": [{ "message": { "content": "```json\n{\"ok\": true}\n```" } }],
            "usage": { "prompt_tokens": 100, "completion_tokens": 5, "cost": 0.00035 }
        });
        let (v, raw, model, cost) = parse_reply(&body);
        assert_eq!(v, Some(json!({ "ok": true })));
        assert!(raw.contains("```json"));
        assert_eq!(model.as_deref(), Some("anthropic/claude-sonnet-5"));
        assert!((cost - 0.00035).abs() < 1e-12);
    }

    #[test]
    fn junk_or_a_missing_cost_is_handled() {
        assert!(
            parse_reply(&json!({ "choices": [{ "message": { "content": "no json" } }] }))
                .0
                .is_none()
        );
        assert!(parse_reply(&json!({ "choices": [] })).0.is_none());
        assert!(
            parse_reply(&json!({ "choices": [{ "message": { "content": "[1, 2]" } }] }))
                .0
                .is_none()
        );
        let (v, _, _, cost) =
            parse_reply(&json!({ "choices": [{ "message": { "content": "{\"a\":1}" } }] }));
        assert!(v.is_some());
        assert_eq!(cost, 0.0);
        // No JSON, but a cost and a refusal: both kept for the run row.
        let (v, raw, _, cost) = parse_reply(
            &json!({ "choices": [{ "message": { "content": null, "refusal": "no" }, "finish_reason": "stop" }], "usage": { "cost": 0.002 } }),
        );
        assert!(v.is_none() && raw.contains("refusal"));
        assert_eq!(cost, 0.002);
    }
}
