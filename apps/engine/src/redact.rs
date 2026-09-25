//! Secrets never leave the engine inside an error text. A request error carries its
//! URL, and some sources put their key there (FIRMS in the path, others in the
//! query, Helius in the RPC URL), while feed_jobs.last_error reaches every map
//! viewer and market_drafts.publish_error reaches signed in users.

/// Env vars whose values are secret by name: keys, secrets, passwords, tokens, and
/// URLs (RPC, database and Redis URLs carry credentials).
fn is_secret(name: &str) -> bool {
    ["_KEY", "_SECRET", "_PASSWORD", "_TOKEN", "_URL"]
        .iter()
        .any(|s| name.ends_with(s))
}

/// The text with every secret env value replaced.
pub fn redact(text: &str) -> String {
    let mut out = text.to_string();
    for (name, value) in std::env::vars() {
        let value = value.trim().trim_matches('"');
        if is_secret(&name) && value.len() >= 8 && out.contains(value) {
            out = out.replace(value, "[redacted]");
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_key_in_a_url_path_is_redacted() {
        std::env::set_var("REDACT_TEST_API_KEY", "abcdef0123456789");
        let err = "error sending request for url (https://firms.example/api/area/csv/abcdef0123456789/VIIRS/1,2,3,4/1)";
        assert_eq!(redact(err), "error sending request for url (https://firms.example/api/area/csv/[redacted]/VIIRS/1,2,3,4/1)");
        assert_eq!(redact("status 429"), "status 429");
    }
}
