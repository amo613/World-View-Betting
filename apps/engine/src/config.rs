//! Engine configuration from the environment, validated at startup so a missing key
//! or URL fails fast with a clear message (AGENTS.md rule) instead of a late panic.
//! Secrets live only in the environment (`.env.local`), never in the repo.

/// The two more judges when AGENT_JUDGE_MODELS is unset: other vendors than the
/// agent model, with strict JSON output (spec 0019 AC-29).
pub const DEFAULT_JUDGES: &str = "openai/gpt-5-mini,google/gemini-2.5-flash";

#[derive(Debug, Clone)]
pub struct EngineConfig {
    /// Helius write lane (submit transactions).
    pub rpc_write_url: String,
    /// Read lane (account reads); defaults to the write lane if unset.
    pub rpc_read_url: String,
    /// WebSocket lane for the program logs subscription (spec 0016 indexer):
    /// `HELIUS_KEEPER_WS_URL`, else the read lane with its scheme swapped to wss.
    pub rpc_ws_url: String,
    /// 64-byte secret key of the keeper (`KEEPER_SECRET_KEY`): opens, halts early,
    /// resolves, voids, proposes and cranks.
    pub keeper_secret_key: Vec<u8>,
    /// 64-byte secret key of the program admin (`SOLANA_ADMIN_SECRET_KEY`): admin
    /// holds, reopening, dispute decisions and takedowns (spec 0018 AC-6, 0017 AC-17).
    pub admin_secret_key: Vec<u8>,
    /// 64-byte secret key of the oracle (`ORACLE_SIGNING_KEY`): the second key on every
    /// resolution attestation and proposal (spec 0017 AC-13).
    pub oracle_secret_key: Vec<u8>,
    pub program_id: String,
    pub database_url: String,
    pub redis_url: Option<String>,
    /// OpenRouter key: the agent model (spec 0017 rules, approval, judgment) and the
    /// LLM market factory (spec 0008).
    pub openrouter_api_key: String,
    pub openrouter_model: String,
    pub max_attempts: u32,
    pub samples: usize,
    pub grace_secs: i64,
    pub poll_interval_secs: u64,
    /// TRUTH_POLL_SECS: the Truth Social mirror poll while a `truth_posts` market waits (spec 0017 AC-8).
    pub truth_poll_secs: u64,
    pub http_addr: String,
    /// Safety net TTL on the write through snapshot cache (spec 0012; the bus keeps it warm).
    pub snapshot_ttl_secs: u64,
    /// Shared secret the admin HTTP endpoints require in the `x-admin-secret`
    /// header (spec 0015). Unset means those endpoints default-deny every call
    /// rather than allow unauthenticated admin actions.
    pub admin_engine_secret: Option<String>,
    /// Spec 0017 AC-27, required: the self hosted evidence search (AC-12), the model
    /// that judges free form evidence (AC-20), and the Congress.gov key (votes).
    pub searxng_url: String,
    pub agent_model: String,
    /// The two more judges of a free form result (spec 0019 AC-29), comma separated.
    pub agent_judge_models: Vec<String>,
    pub congress_gov_api_key: String,
    /// Spec 0020 AC-21, required: signs socket tickets (`current,next` in a rotation).
    pub socket_ticket_secret: String,
    /// Spec 0021, required: the OSINT analyst model (`openai/gpt-6-luna`).
    pub osint_model: String,
    /// OSINT_BUDGET_DAILY_USD (spec 0021 AC-18): the OSINT spend cap per UTC day,
    /// kept apart from the agent's budget.
    pub osint_budget_daily_usd: f64,
    /// Optional: without them their adapters report `planned` and stay off.
    pub parallel_api_key: Option<String>,
    pub bundestag_dip_api_key: Option<String>,
    pub ucdp_api_key: Option<String>,
    /// Web push (spec 0019 AC-23): both keys or neither; the subject is a mailto.
    pub vapid_public_key: Option<String>,
    pub vapid_private_key: Option<String>,
    pub vapid_subject: String,
    /// Telegram alerts (spec 0019 AC-23), off without a token.
    pub telegram_bot_token: Option<String>,
    /// AGENT_COST_BUDGET_DAILY in USD (AC-20): used up, free form markets escalate.
    pub agent_budget_daily_usd: f64,
    /// FACTORY_AI_MAX_PER_DAY: the event and price factories' drafts per day together.
    pub factory_ai_max_per_day: i64,
    /// HINT_CHECK_SECS: pending user hints are checked within this (AC-21).
    pub hint_check_secs: u64,
    /// EVIDENCE_TEXT_RETENTION_DAYS: text copies go after this past finalization (AC-10).
    pub evidence_retention_days: i64,
    /// YOUTUBE_IOS_CLIENT_VERSION / YOUTUBE_ANDROID_CLIENT_VERSION: InnerTube client
    /// versions age, so they are configuration (evidence child).
    pub youtube_ios_version: Option<String>,
    pub youtube_android_version: Option<String>,
    /// FRED_API_KEY (spec 0006, present): the release calendar of the economy markets.
    pub fred_api_key: Option<String>,
}

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum ConfigError {
    #[error("missing required environment variables: {0}")]
    Missing(String),
    #[error("invalid {var}: {reason}")]
    Invalid { var: String, reason: String },
}

impl EngineConfig {
    /// Read from the process environment.
    pub fn from_env() -> Result<Self, ConfigError> {
        Self::from_getter(|k| std::env::var(k).ok())
    }

    /// Read from an arbitrary getter (unit-testable without touching the real env).
    pub fn from_getter(get: impl Fn(&str) -> Option<String>) -> Result<Self, ConfigError> {
        let val = |k: &str| {
            get(k)
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
        };
        let mut missing = Vec::new();
        let mut required = |k: &str| -> String {
            match val(k) {
                Some(v) => v,
                None => {
                    missing.push(k.to_string());
                    String::new()
                }
            }
        };
        let rpc_write_url = required("HELIUS_KEEPER_WRITE_RPC_URL");
        let keeper_raw = required("KEEPER_SECRET_KEY");
        let admin_raw = required("SOLANA_ADMIN_SECRET_KEY");
        let oracle_raw = required("ORACLE_SIGNING_KEY");
        let program_id = required("MARKET_PROGRAM_ID");
        let searxng_url = required("SEARXNG_URL");
        let agent_model = required("AGENT_MODEL");
        let openrouter_api_key = required("OPENROUTER_API_KEY");
        let congress_gov_api_key = required("CONGRESS_GOV_API_KEY");
        let socket_ticket_secret = required("SOCKET_TICKET_SECRET");
        let osint_model = required("OSINT_MODEL");
        // Spec 0021: the OSINT cursors, queue and locks live in Redis, so it is required.
        let redis_url = required("REDIS_URL");
        // The database is the Railway Postgres only (spec 0016 AC-6): resolved
        // like packages/db/src/env.ts, a localhost URL is refused.
        let database_url = match resolve_database_url(&val) {
            Ok(u) => u,
            Err(ConfigError::Missing(m)) => {
                missing.push(m);
                String::new()
            }
            Err(e) => return Err(e),
        };
        if !missing.is_empty() {
            return Err(ConfigError::Missing(missing.join(", ")));
        }

        let key = |var: &str, raw: &str| {
            parse_secret_key(raw).map_err(|reason| ConfigError::Invalid {
                var: var.into(),
                reason,
            })
        };
        let keeper_secret_key = key("KEEPER_SECRET_KEY", &keeper_raw)?;
        let admin_secret_key = key("SOLANA_ADMIN_SECRET_KEY", &admin_raw)?;
        let oracle_secret_key = key("ORACLE_SIGNING_KEY", &oracle_raw)?;
        // The engine is built against one program; a different id in the env is a
        // stale deployment setting, never something to run against.
        if program_id != market::ID.to_string() {
            return Err(ConfigError::Invalid {
                var: "MARKET_PROGRAM_ID".into(),
                reason: format!("is {program_id}, the engine is built for {}", market::ID),
            });
        }
        let rpc_read_url =
            val("HELIUS_KEEPER_READ_RPC_URL").unwrap_or_else(|| rpc_write_url.clone());
        let rpc_ws_url = val("HELIUS_KEEPER_WS_URL").unwrap_or_else(|| ws_url_of(&rpc_read_url));
        let num = |k: &str, d: u64| val(k).and_then(|s| s.parse::<u64>().ok()).unwrap_or(d);

        Ok(Self {
            rpc_write_url,
            rpc_read_url,
            rpc_ws_url,
            keeper_secret_key,
            admin_secret_key,
            oracle_secret_key,
            program_id,
            database_url,
            redis_url: Some(redis_url),
            openrouter_api_key,
            openrouter_model: val("OPENROUTER_MODEL")
                .unwrap_or_else(|| "openai/gpt-4o-mini".into()),
            max_attempts: num("KEEPER_MAX_ATTEMPTS", 6) as u32,
            samples: num("KEEPER_SAMPLES", 3) as usize,
            grace_secs: num("KEEPER_GRACE_SECS", 24 * 3_600) as i64,
            poll_interval_secs: num("KEEPER_POLL_SECS", 15),
            truth_poll_secs: num("TRUTH_POLL_SECS", 600),
            // ENGINE_HTTP_ADDR wins; else the PORT a host injects (Railway); else 8080.
            http_addr: val("ENGINE_HTTP_ADDR")
                .or_else(|| val("PORT").map(|p| format!("0.0.0.0:{p}")))
                .unwrap_or_else(|| "0.0.0.0:8080".into()),
            snapshot_ttl_secs: num("SNAPSHOT_TTL_SECS", 3_600),
            admin_engine_secret: val("ADMIN_ENGINE_SECRET"),
            searxng_url: searxng_url.trim_end_matches('/').to_string(),
            agent_model,
            agent_judge_models: val("AGENT_JUDGE_MODELS")
                .unwrap_or_else(|| DEFAULT_JUDGES.into())
                .split(',')
                .map(|m| m.trim().to_string())
                .filter(|m| !m.is_empty())
                .collect(),
            congress_gov_api_key,
            socket_ticket_secret,
            osint_model,
            osint_budget_daily_usd: val("OSINT_BUDGET_DAILY_USD")
                .and_then(|s| s.parse().ok())
                .filter(|v: &f64| v.is_finite() && *v >= 0.0)
                .unwrap_or(2.0),
            parallel_api_key: val("PARALLEL_API_KEY"),
            bundestag_dip_api_key: val("BUNDESTAG_DIP_API_KEY"),
            ucdp_api_key: val("UCDP_API_KEY"),
            vapid_public_key: val("VAPID_PUBLIC_KEY"),
            vapid_private_key: val("VAPID_PRIVATE_KEY"),
            vapid_subject: val("VAPID_SUBJECT")
                .unwrap_or_else(|| "mailto:ops@godseyeview.app".into()),
            telegram_bot_token: val("TELEGRAM_BOT_TOKEN"),
            agent_budget_daily_usd: val("AGENT_COST_BUDGET_DAILY")
                .and_then(|s| s.parse().ok())
                .unwrap_or(5.0),
            factory_ai_max_per_day: val("FACTORY_AI_MAX_PER_DAY")
                .and_then(|s| s.parse().ok())
                .unwrap_or(10),
            hint_check_secs: num("HINT_CHECK_SECS", 300),
            evidence_retention_days: num("EVIDENCE_TEXT_RETENTION_DAYS", 90) as i64,
            youtube_ios_version: val("YOUTUBE_IOS_CLIENT_VERSION"),
            youtube_android_version: val("YOUTUBE_ANDROID_CLIENT_VERSION"),
            fred_api_key: val("FRED_API_KEY"),
        })
    }
}

/// Resolve the database URL the way `packages/db/src/env.ts` does (spec 0016
/// AC-6): deployed on Railway → `RAILWAY_DATABASE_URL` (private network), else
/// `RAILWAY_DATABASE_PUBLIC_URL` (public proxy), with a plain `DATABASE_URL`
/// accepted last only when it is not a local host. A localhost URL is refused so
/// the engine can never write a local docker database by accident.
fn resolve_database_url(val: &impl Fn(&str) -> Option<String>) -> Result<String, ConfigError> {
    let deployed = [
        "RAILWAY_ENVIRONMENT",
        "RAILWAY_PROJECT_ID",
        "RAILWAY_SERVICE_ID",
    ]
    .iter()
    .any(|k| val(k).is_some());
    let order: &[&str] = if deployed {
        &["RAILWAY_DATABASE_URL", "DATABASE_URL"]
    } else {
        &["RAILWAY_DATABASE_PUBLIC_URL", "DATABASE_URL"]
    };
    for name in order {
        if let Some(url) = val(name) {
            let host = host_of(&url);
            if matches!(host.as_str(), "localhost" | "127.0.0.1" | "::1" | "[::1]") {
                return Err(ConfigError::Invalid {
                    var: (*name).into(),
                    reason: format!(
                        "points at {host}; DATABASE_URL must be the Railway database (set RAILWAY_DATABASE_PUBLIC_URL locally or RAILWAY_DATABASE_URL deployed)"
                    ),
                });
            }
            return Ok(url);
        }
    }
    Err(ConfigError::Missing(
        "RAILWAY_DATABASE_PUBLIC_URL (local) or RAILWAY_DATABASE_URL (deployed) or DATABASE_URL"
            .into(),
    ))
}

/// The WebSocket form of an HTTP RPC URL (https -> wss, http -> ws); Helius and
/// the public devnet endpoint serve the PubSub API on the same host and path.
fn ws_url_of(http_url: &str) -> String {
    if let Some(rest) = http_url.strip_prefix("https://") {
        format!("wss://{rest}")
    } else if let Some(rest) = http_url.strip_prefix("http://") {
        format!("ws://{rest}")
    } else {
        http_url.to_string()
    }
}

/// Hostname of a Postgres URL (tolerant of passwords with special characters).
fn host_of(url: &str) -> String {
    let after_scheme = url.split("://").nth(1).unwrap_or(url);
    let after_at = after_scheme.rsplit('@').next().unwrap_or(after_scheme);
    let host = after_at.split(['/', '?']).next().unwrap_or(after_at);
    // strip a port, but keep a bracketed IPv6 literal intact
    let host = if host.starts_with('[') {
        host.split(']')
            .next()
            .map(|h| format!("{h}]"))
            .unwrap_or_else(|| host.to_string())
    } else {
        host.split(':').next().unwrap_or(host).to_string()
    };
    host.to_lowercase()
}

/// Accept a Solana secret key as a JSON byte array (`[1,2,...]`, 64 bytes) or a
/// base58 string, matching scripts/lib.ts::loadKeypair.
fn parse_secret_key(raw: &str) -> Result<Vec<u8>, String> {
    let s = raw.trim();
    let bytes = if s.starts_with('[') {
        serde_json::from_str::<Vec<u8>>(s).map_err(|e| e.to_string())?
    } else {
        bs58::decode(s).into_vec().map_err(|e| e.to_string())?
    };
    if bytes.len() != 64 {
        return Err(format!(
            "expected a 64-byte secret key, got {} bytes",
            bytes.len()
        ));
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn base(extra: &[(&str, &str)]) -> HashMap<String, String> {
        let key: Vec<u8> = (0u16..64).map(|i| (i % 256) as u8).collect();
        let mut m = HashMap::new();
        m.insert("HELIUS_KEEPER_WRITE_RPC_URL".into(), "https://write".into());
        for var in [
            "KEEPER_SECRET_KEY",
            "SOLANA_ADMIN_SECRET_KEY",
            "ORACLE_SIGNING_KEY",
        ] {
            m.insert(var.into(), serde_json::to_string(&key).unwrap());
        }
        m.insert("MARKET_PROGRAM_ID".into(), market::ID.to_string());
        m.insert("SEARXNG_URL".into(), "http://127.0.0.1:8888/".into());
        m.insert("AGENT_MODEL".into(), "anthropic/claude-sonnet-5".into());
        m.insert("CONGRESS_GOV_API_KEY".into(), "k".into());
        m.insert("SOCKET_TICKET_SECRET".into(), "t".into());
        m.insert("OPENROUTER_API_KEY".into(), "o".into());
        m.insert("OSINT_MODEL".into(), "openai/gpt-6-luna".into());
        m.insert("REDIS_URL".into(), "redis://127.0.0.1:6379".into());
        m.insert(
            "RAILWAY_DATABASE_PUBLIC_URL".into(),
            "postgresql://postgres:p%40ss@altaria.proxy.rlwy.net:21886/railway".into(),
        );
        for (k, v) in extra {
            m.insert((*k).into(), (*v).into());
        }
        m
    }

    #[test]
    fn the_search_the_agent_model_and_congress_gov_are_required_the_rest_optional() {
        for var in [
            "SEARXNG_URL",
            "AGENT_MODEL",
            "CONGRESS_GOV_API_KEY",
            "OPENROUTER_API_KEY",
            "SOCKET_TICKET_SECRET",
            "OSINT_MODEL",
            "REDIS_URL",
        ] {
            let mut m = base(&[]);
            m.remove(var);
            assert_eq!(
                EngineConfig::from_getter(|k| m.get(k).cloned()).err(),
                Some(ConfigError::Missing(var.into())),
                "{var}"
            );
        }
        let m = base(&[]);
        let c = EngineConfig::from_getter(|k| m.get(k).cloned()).unwrap();
        assert_eq!(c.searxng_url, "http://127.0.0.1:8888");
        assert!(
            c.parallel_api_key.is_none()
                && c.bundestag_dip_api_key.is_none()
                && c.ucdp_api_key.is_none()
        );
        assert_eq!(
            (
                c.agent_budget_daily_usd,
                c.hint_check_secs,
                c.evidence_retention_days
            ),
            (5.0, 300, 90)
        );
        assert_eq!(c.factory_ai_max_per_day, 10);
        assert_eq!(
            (c.osint_model.as_str(), c.osint_budget_daily_usd),
            ("openai/gpt-6-luna", 2.0)
        );
    }

    #[test]
    fn local_run_prefers_the_public_railway_url_over_a_localhost_database_url() {
        let m = base(&[("DATABASE_URL", "postgres://gev:gev@localhost:5432/gev")]);
        let c = EngineConfig::from_getter(|k| m.get(k).cloned()).unwrap();
        assert!(c.database_url.contains("altaria.proxy.rlwy.net"));
    }

    #[test]
    fn deployed_run_prefers_the_private_railway_url() {
        let m = base(&[
            ("RAILWAY_ENVIRONMENT", "production"),
            (
                "RAILWAY_DATABASE_URL",
                "postgresql://postgres:x@postgres.railway.internal:5432/railway",
            ),
        ]);
        let c = EngineConfig::from_getter(|k| m.get(k).cloned()).unwrap();
        assert!(c.database_url.contains("postgres.railway.internal"));
    }

    #[test]
    fn a_localhost_only_database_url_is_refused() {
        let mut m = base(&[("DATABASE_URL", "postgres://gev:gev@127.0.0.1:5432/gev")]);
        m.remove("RAILWAY_DATABASE_PUBLIC_URL");
        let err = EngineConfig::from_getter(|k| m.get(k).cloned()).unwrap_err();
        match err {
            ConfigError::Invalid { var, reason } => {
                assert_eq!(var, "DATABASE_URL");
                assert!(reason.contains("Railway"));
            }
            other => panic!("expected Invalid, got {other:?}"),
        }
    }

    #[test]
    fn host_of_handles_passwords_ports_and_ipv6() {
        assert_eq!(
            host_of("postgresql://u:p%40ss@altaria.proxy.rlwy.net:21886/railway"),
            "altaria.proxy.rlwy.net"
        );
        assert_eq!(
            host_of("postgres://gev:gev@localhost:5432/gev"),
            "localhost"
        );
        assert_eq!(host_of("postgres://u:p@[::1]:5432/db"), "[::1]");
        assert_eq!(
            host_of("postgres://postgres.railway.internal/railway?sslmode=disable"),
            "postgres.railway.internal"
        );
    }

    #[test]
    fn the_ws_lane_derives_from_the_read_lane_unless_overridden() {
        let m = base(&[(
            "HELIUS_KEEPER_READ_RPC_URL",
            "https://devnet.helius-rpc.com/?api-key=k",
        )]);
        let c = EngineConfig::from_getter(|k| m.get(k).cloned()).unwrap();
        assert_eq!(c.rpc_ws_url, "wss://devnet.helius-rpc.com/?api-key=k");
        let m = base(&[("HELIUS_KEEPER_WS_URL", "wss://custom")]);
        let c = EngineConfig::from_getter(|k| m.get(k).cloned()).unwrap();
        assert_eq!(c.rpc_ws_url, "wss://custom");
        assert_eq!(ws_url_of("http://127.0.0.1:8899"), "ws://127.0.0.1:8899");
    }

    #[test]
    fn loads_with_defaults_and_read_lane_falls_back_to_write() {
        let m = base(&[]);
        let c = EngineConfig::from_getter(|k| m.get(k).cloned()).unwrap();
        assert_eq!(c.rpc_read_url, "https://write"); // fell back to the write lane
        assert_eq!(c.rpc_ws_url, "wss://write");
        assert_eq!(c.keeper_secret_key.len(), 64);
        assert_eq!(c.max_attempts, 6); // default
        assert_eq!(c.poll_interval_secs, 15);
        assert_eq!(c.redis_url.as_deref(), Some("redis://127.0.0.1:6379"));
        assert!(c.admin_engine_secret.is_none()); // default-deny: no secret configured
    }

    #[test]
    fn fails_fast_listing_every_missing_var() {
        let err = EngineConfig::from_getter(|_| None).unwrap_err();
        match err {
            ConfigError::Missing(vars) => {
                for k in [
                    "HELIUS_KEEPER_WRITE_RPC_URL",
                    "KEEPER_SECRET_KEY",
                    "SOLANA_ADMIN_SECRET_KEY",
                    "ORACLE_SIGNING_KEY",
                    "MARKET_PROGRAM_ID",
                    "DATABASE_URL",
                ] {
                    assert!(vars.contains(k), "missing list should name {k}");
                }
            }
            other => panic!("expected Missing, got {other:?}"),
        }
    }

    #[test]
    fn rejects_a_bad_secret_key() {
        for var in [
            "KEEPER_SECRET_KEY",
            "SOLANA_ADMIN_SECRET_KEY",
            "ORACLE_SIGNING_KEY",
        ] {
            let mut m = base(&[]);
            m.insert(var.into(), "[1,2,3]".into());
            let err = EngineConfig::from_getter(|k| m.get(k).cloned()).unwrap_err();
            assert!(matches!(err, ConfigError::Invalid { var: v, .. } if v == var));
        }
    }

    #[test]
    fn refuses_a_program_id_the_engine_was_not_built_for() {
        let m = base(&[(
            "MARKET_PROGRAM_ID",
            "H6Kf3FbdVsN7RzWGcsDVeXwXoAkMrzoq7iq26g1VQ3QN",
        )]);
        let err = EngineConfig::from_getter(|k| m.get(k).cloned()).unwrap_err();
        assert!(matches!(err, ConfigError::Invalid { var, .. } if var == "MARKET_PROGRAM_ID"));
    }

    #[test]
    fn the_http_address_honors_engine_http_addr_then_port_then_8080() {
        let addr = |extra: &[(&str, &str)]| {
            let m = base(extra);
            EngineConfig::from_getter(|k| m.get(k).cloned())
                .unwrap()
                .http_addr
        };
        assert_eq!(addr(&[]), "0.0.0.0:8080");
        assert_eq!(addr(&[("PORT", "4321")]), "0.0.0.0:4321");
        assert_eq!(
            addr(&[("PORT", "4321"), ("ENGINE_HTTP_ADDR", "[::]:9000")]),
            "[::]:9000"
        );
    }

    #[test]
    fn overrides_are_parsed() {
        let m = base(&[
            ("KEEPER_MAX_ATTEMPTS", "9"),
            ("KEEPER_POLL_SECS", "30"),
            ("REDIS_URL", "redis://x"),
            ("ADMIN_ENGINE_SECRET", "s3cret"),
        ]);
        let c = EngineConfig::from_getter(|k| m.get(k).cloned()).unwrap();
        assert_eq!(c.max_attempts, 9);
        assert_eq!(c.poll_interval_secs, 30);
        assert_eq!(c.redis_url.as_deref(), Some("redis://x"));
        assert_eq!(c.admin_engine_secret.as_deref(), Some("s3cret"));
    }
}
