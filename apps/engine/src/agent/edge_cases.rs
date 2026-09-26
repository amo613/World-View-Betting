//! What happens in the edge cases (spec 0019 AC-2): every market carries five fixed
//! cases (a death, a postponement, a source outage, a revision, an ambiguity), each
//! with one action from a closed list and a short note. Data kinds get code
//! defaults; the agent fills them for free form rules and code checks them. Pure.
use serde_json::{json, Map, Value};

pub const CASES: [&str; 5] = [
    "death",
    "postponement",
    "source_outage",
    "revision",
    "ambiguity",
];
pub const ACTIONS: [&str; 6] = [
    "resolve_no",
    "void",
    "next_value",
    "wait",
    "admin",
    "not_applicable",
];

/// The JSON schema of the `edge_cases` answer (strict: every case, a known action).
pub fn schema() -> Value {
    let case = json!({
        "type": "object",
        "additionalProperties": false,
        "required": ["action", "note"],
        "properties": {
            "action": { "type": "string", "enum": ACTIONS },
            "note": { "type": "string" }
        }
    });
    let props: Map<String, Value> = CASES
        .iter()
        .map(|c| (c.to_string(), case.clone()))
        .collect();
    json!({ "type": "object", "additionalProperties": false, "required": CASES, "properties": props })
}

/// Check the agent's edge cases: every case present, a known action, a note of 3 to
/// 300 characters, and `resolve_no` only on a yes/no market.
pub fn check(v: Option<&Value>, outcomes: usize) -> Result<Value, String> {
    let obj = v
        .and_then(Value::as_object)
        .ok_or("the rules miss what happens in edge cases")?;
    let mut out = Map::new();
    for case in CASES {
        let c = obj
            .get(case)
            .ok_or_else(|| format!("the rules miss the {} case", case.replace('_', " ")))?;
        let action = c.get("action").and_then(Value::as_str).unwrap_or_default();
        if !ACTIONS.contains(&action) {
            return Err(format!("unknown action for the {case} case"));
        }
        if action == "resolve_no" && outcomes != 2 {
            return Err("only a yes/no market can resolve No in an edge case".into());
        }
        let note = c
            .get("note")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or_default();
        if !(3..=300).contains(&note.chars().count()) {
            return Err(format!("the {case} note must be 3 to 300 characters"));
        }
        out.insert(case.into(), json!({ "action": action, "note": note }));
    }
    Ok(Value::Object(out))
}

fn case(action: &str, note: &str) -> Value {
    json!({ "action": action, "note": note })
}

/// The kinds the chain resolves from data by code (spec 0017 AC-2).
fn direct(kind: &str) -> bool {
    matches!(kind, "price" | "quake" | "fire" | "flights" | "")
}

/// The kinds that ride on a scheduled event, so a postponement can happen.
fn scheduled(kind: &str) -> bool {
    matches!(
        kind,
        "sports_result" | "vote_result" | "econ_release" | "mention_count"
    )
}

/// The edge cases a market of `kind` has without an agent's answer.
pub fn defaults(kind: &str, cancel_rule: &str) -> Value {
    let death = case(
        "not_applicable",
        "No person's life or health decides this market.",
    );
    let postponement = if scheduled(kind) {
        if cancel_rule == "resolve_no" {
            case(
                "resolve_no",
                "If the event is cancelled or moved past the deadline, the market resolves No.",
            )
        } else {
            case(
                "void",
                "If the event is cancelled or moved past the deadline, the market is voided and every position refunded.",
            )
        }
    } else {
        case(
            "not_applicable",
            "The market reads a value at a fixed time; nothing can be postponed.",
        )
    };
    let source_outage = if direct(kind) {
        case(
            "wait",
            "The keeper retries the source until the grace ends; with no reading by then the market is voided and refunded.",
        )
    } else {
        case(
            "admin",
            "The agent keeps trying the source; past half the grace the admin decides, and without a decision the market voids.",
        )
    };
    let revision = match kind {
        "econ_release" => case(
            "not_applicable",
            "The first published figure counts; later revisions do not change the result.",
        ),
        "poll_threshold" => case(
            "not_applicable",
            "The first published poll counts; later corrections do not change the result.",
        ),
        _ => case(
            "not_applicable",
            "The value read at resolution decides; later corrections do not change the result.",
        ),
    };
    let ambiguity = if direct(kind) {
        case(
            "void",
            "If the data does not decide an outcome, the market is voided and refunded.",
        )
    } else {
        case(
            "admin",
            "An unclear result is proposed with evidence; a dispute in the challenge window goes to the admin.",
        )
    };
    json!({
        "death": death,
        "postponement": postponement,
        "source_outage": source_outage,
        "revision": revision,
        "ambiguity": ambiguity,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn good() -> Value {
        let c = |a: &str| json!({ "action": a, "note": "A short plain note." });
        json!({ "death": c("void"), "postponement": c("resolve_no"), "source_outage": c("wait"),
                "revision": c("not_applicable"), "ambiguity": c("admin") })
    }

    #[test]
    fn the_agent_answer_needs_every_case_a_known_action_and_a_note() {
        assert!(check(Some(&good()), 2).is_ok());
        let mut missing = good();
        missing.as_object_mut().unwrap().remove("revision");
        assert!(check(Some(&missing), 2).unwrap_err().contains("revision"));
        let mut unknown = good();
        unknown["death"]["action"] = json!("refund_half");
        assert!(check(Some(&unknown), 2).is_err());
        let mut silent = good();
        silent["ambiguity"]["note"] = json!("");
        assert!(check(Some(&silent), 2).is_err());
        assert!(check(None, 2).is_err());
    }

    #[test]
    fn resolve_no_is_for_yes_no_markets_only() {
        assert!(check(Some(&good()), 3).unwrap_err().contains("yes/no"));
    }

    #[test]
    fn defaults_follow_the_kind_and_the_cancel_rule() {
        let price = defaults("price", "void");
        assert_eq!(price["source_outage"]["action"], "wait");
        assert_eq!(price["ambiguity"]["action"], "void");
        assert_eq!(price["postponement"]["action"], "not_applicable");
        let sports = defaults("sports_result", "resolve_no");
        assert_eq!(sports["postponement"]["action"], "resolve_no");
        assert_eq!(sports["ambiguity"]["action"], "admin");
        assert_eq!(
            defaults("vote_result", "void")["postponement"]["action"],
            "void"
        );
        // Every default passes the same check as the agent's answer.
        for kind in [
            "price",
            "quake",
            "sports_result",
            "econ_release",
            "hazard",
            "free_form",
        ] {
            assert!(check(Some(&defaults(kind, "void")), 2).is_ok(), "{kind}");
        }
    }

    #[test]
    fn the_schema_requires_every_case() {
        let s = schema();
        assert_eq!(s["required"].as_array().unwrap().len(), 5);
        assert_eq!(
            s["properties"]["death"]["properties"]["action"]["enum"],
            json!(ACTIONS)
        );
    }
}
