//! Platform protection in the engine (spec 0020): client addresses, the shared
//! sliding window script, the edge gate, the edge's shield and limit reports with
//! strikes and bans, and (in a later slice) the socket limits. The pure parts mirror
//! `packages/domain/src/protection` and are tested against the same cases.
pub mod bans;
pub mod events;
pub mod sockets;
pub mod tickets;

use std::collections::HashMap;
use std::net::IpAddr;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::extract::{DefaultBodyLimit, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::Router;
use redis::aio::ConnectionManager;

/// The rate limit script, the same bytes the web runs (spec 0020 AC-13).
pub const SLIDING_WINDOW_LUA: &str =
    include_str!("../../../../packages/domain/src/protection/sliding-window.lua");

fn parse(raw: &str) -> Option<IpAddr> {
    let s = raw.trim().trim_start_matches('[').trim_end_matches(']');
    let s = s.split('%').next().unwrap_or(s);
    s.parse().ok()
}

/// The limit, ban and event key of an address (spec 0020 contract 2): IPv4 as is,
/// an IPv4 mapped IPv6 address as its IPv4, other IPv6 as the /64 network.
pub fn ip_key(raw: &str) -> Option<String> {
    match parse(raw)? {
        IpAddr::V4(v4) => Some(v4.to_string()),
        IpAddr::V6(v6) => {
            if let Some(v4) = v6.to_ipv4_mapped() {
                return Some(v4.to_string());
            }
            let g = v6.segments();
            Some(format!("{:x}:{:x}:{:x}:{:x}::/64", g[0], g[1], g[2], g[3]))
        }
    }
}

/// Private, loopback, unique local, link local, shared (100.64/10) or unspecified:
/// never limited, struck or banned (spec 0020 AC-2).
pub fn is_private(raw: &str) -> bool {
    let v4 = |v: std::net::Ipv4Addr| {
        let [a, b, ..] = v.octets();
        v.is_private()
            || v.is_loopback()
            || v.is_link_local()
            || v.is_unspecified()
            || a == 0
            || (a == 100 && (64..=127).contains(&b))
    };
    match parse(raw) {
        Some(IpAddr::V4(v)) => v4(v),
        Some(IpAddr::V6(v)) => {
            if let Some(m) = v.to_ipv4_mapped() {
                return v4(m);
            }
            let first = v.segments()[0];
            v.is_loopback()
                || v.is_unspecified()
                || (first & 0xfe00) == 0xfc00
                || (first & 0xffc0) == 0xfe80
        }
        None => false,
    }
}

/// The accepted edge secrets (spec 0020 contract 3): `EDGE_SECRET` may list
/// `current,next` during a rotation.
pub fn edge_secrets(env: Option<&str>) -> Vec<String> {
    env.unwrap_or("")
        .split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .collect()
}

/// Equal in time that depends only on the length of `b`.
fn constant_eq(a: &[u8], b: &[u8]) -> bool {
    let mut diff = (a.len() ^ b.len()) as u8 | u8::from(a.len() != b.len());
    for (i, y) in b.iter().enumerate() {
        diff |= a.get(i).copied().unwrap_or(0) ^ y;
    }
    diff == 0
}

/// Whether `X-Edge-Auth` carries one of the accepted secrets.
pub fn from_edge(headers: &HeaderMap, secrets: &[String]) -> bool {
    let Some(got) = headers.get("x-edge-auth").and_then(|v| v.to_str().ok()) else {
        return false;
    };
    let mut ok = false;
    for s in secrets {
        ok |= constant_eq(got.as_bytes(), s.as_bytes());
    }
    ok
}

/// The client address of a request (spec 0020 contract 1): the edge's `X-Real-IP`
/// with a valid edge secret; else the last `X-Forwarded-For` value; else `peer`.
pub fn client_ip(headers: &HeaderMap, secrets: &[String], peer: Option<IpAddr>) -> String {
    if from_edge(headers, secrets) {
        if let Some(real) = headers.get("x-real-ip").and_then(|v| v.to_str().ok()) {
            if !real.trim().is_empty() {
                return real.trim().to_string();
            }
        }
    }
    if let Some(last) = headers
        .get("x-forwarded-for")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.rsplit(',').next())
        .map(str::trim)
        .filter(|v| !v.is_empty())
    {
        return last.to_string();
    }
    peer.map(|p| p.to_string())
        .unwrap_or_else(|| "127.0.0.1".into())
}

/// Protection's shared state: the edge secrets, the socket ticket secrets, a Redis
/// connection (absent when `REDIS_URL` is unset or Redis is down; every check then
/// fails open), which events already wrote their stream entry, and the modes.
#[derive(Clone)]
pub struct Protection {
    pub secrets: Arc<Vec<String>>,
    /// `REQUIRE_EDGE=1`: the socket is served only through the edge (AC-2).
    pub require_edge: bool,
    pub tickets: Arc<Vec<String>>,
    pub redis: Option<ConnectionManager>,
    pub seen: Arc<events::Seen>,
    modes: Arc<Mutex<ModeCache>>,
}

/// `protection:mode`, read at most every 5 s per process (contract 4).
#[derive(Default)]
struct ModeCache {
    at_ms: i64,
    fields: HashMap<String, String>,
}

const MODE_CACHE_MS: i64 = 5_000;

impl Protection {
    pub fn new(
        secrets: Vec<String>,
        tickets: Vec<String>,
        redis: Option<ConnectionManager>,
    ) -> Self {
        Self {
            secrets: Arc::new(secrets),
            require_edge: false,
            tickets: Arc::new(tickets),
            redis,
            seen: Arc::default(),
            modes: Arc::default(),
        }
    }

    /// `ticket_secret` is the validated `SOCKET_TICKET_SECRET` (`current,next`).
    pub async fn from_env(redis_url: Option<&str>, ticket_secret: &str) -> Self {
        let secrets = edge_secrets(std::env::var("EDGE_SECRET").ok().as_deref());
        let require_edge = std::env::var("REQUIRE_EDGE").as_deref() == Ok("1");
        // Fail fast (contract 3): refusing everything that lacks a secret nobody has.
        if require_edge && secrets.is_empty() {
            eprintln!("engine startup: REQUIRE_EDGE=1 needs EDGE_SECRET");
            std::process::exit(1);
        }
        let redis = match redis_url {
            Some(url) => match redis::Client::open(url) {
                Ok(client) => {
                    match tokio::time::timeout(
                        Duration::from_secs(10),
                        ConnectionManager::new(client),
                    )
                    .await
                    {
                        Ok(Ok(c)) => Some(c),
                        _ => {
                            tracing::warn!("protection: Redis unavailable, the gate fails open");
                            None
                        }
                    }
                }
                Err(e) => {
                    tracing::warn!(error = %e, "protection: bad REDIS_URL");
                    None
                }
            },
            None => None,
        };
        Self {
            require_edge,
            ..Self::new(secrets, edge_secrets(Some(ticket_secret)), redis)
        }
    }

    /// Whether a request must be refused because it did not come through the edge.
    pub fn refuses(&self, headers: &HeaderMap) -> bool {
        self.require_edge && !from_edge(headers, &self.secrets)
    }

    /// A layer's mode (`web_limits`, `ws_limits`, `bans`): observe unless Redis says
    /// enforce; observe too while Redis is unreachable.
    pub async fn mode(&self, field: &str) -> bans::Mode {
        let now = chrono::Utc::now().timestamp_millis();
        {
            let c = self.modes.lock().unwrap_or_else(|e| e.into_inner());
            if now - c.at_ms < MODE_CACHE_MS {
                return bans::Mode::parse(c.fields.get(field).map(String::as_str));
            }
        }
        let fields = match self.redis.clone() {
            Some(mut conn) => {
                let mut cmd = redis::cmd("HGETALL");
                cmd.arg("protection:mode");
                let fut = cmd.query_async::<HashMap<String, String>>(&mut conn);
                match tokio::time::timeout(Duration::from_millis(100), fut).await {
                    Ok(Ok(f)) => f,
                    _ => HashMap::new(),
                }
            }
            None => HashMap::new(),
        };
        let mode = bans::Mode::parse(fields.get(field).map(String::as_str));
        *self.modes.lock().unwrap_or_else(|e| e.into_inner()) = ModeCache { at_ms: now, fields };
        mode
    }

    /// The unix second a ban on `ip_key` ends, when one is active (fails open: None).
    pub async fn ban_until(&self, ip_key: &str, now: i64) -> Option<i64> {
        let mut conn = self.redis.clone()?;
        let mut cmd = redis::cmd("HGET");
        cmd.arg(format!("ban:ip:{ip_key}")).arg("end");
        let fut = cmd.query_async::<Option<i64>>(&mut conn);
        match tokio::time::timeout(Duration::from_millis(100), fut).await {
            Ok(Ok(Some(end))) if end > now => Some(end),
            _ => None,
        }
    }
}

/// `GET /internal/gate` (spec 0020 AC-11): NGINX's `auth_request`. 404 without a
/// configured secret, 401 with a wrong one (the edge treats both as open), 403 with
/// `X-Ban-Until` for a banned address, else 204.
async fn gate(State(p): State<Protection>, headers: HeaderMap) -> Response {
    if p.secrets.is_empty() {
        return StatusCode::NOT_FOUND.into_response();
    }
    if !from_edge(&headers, &p.secrets) {
        tracing::warn!("protection: gate call without a valid edge secret");
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let raw = client_ip(&headers, &p.secrets, None);
    let (Some(key), false) = (ip_key(&raw), is_private(&raw)) else {
        return StatusCode::NO_CONTENT.into_response();
    };
    match p.ban_until(&key, chrono::Utc::now().timestamp()).await {
        Some(end) => {
            let mut res = StatusCode::FORBIDDEN.into_response();
            if let Ok(v) = HeaderValue::from_str(&end.to_string()) {
                res.headers_mut().insert("x-ban-until", v);
            }
            res
        }
        None => StatusCode::NO_CONTENT.into_response(),
    }
}

/// One forwarder post: 4 MiB of report lines at most, plus room.
const SHIELD_BODY_LIMIT: usize = 5 * 1024 * 1024;

/// `POST /internal/shield-hit` (spec 0020 AC-5, AC-10): the edge forwarder's batch of
/// JSON lines, `X-Edge-Source: audit` (ModSecurity) or `limit` (rejected limit lines),
/// with the edge's `X-Edge-Mode`. Answers 202 at once and records in the background,
/// so a flood's backlog never times the forwarder out.
async fn shield_hit(State(p): State<Protection>, headers: HeaderMap, body: String) -> Response {
    if p.secrets.is_empty() {
        return StatusCode::NOT_FOUND.into_response();
    }
    if !from_edge(&headers, &p.secrets) {
        tracing::warn!("protection: shield report without a valid edge secret");
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let Some(mut conn) = p.redis.clone() else {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    };
    let header = |name: &str| headers.get(name).and_then(|v| v.to_str().ok());
    let edge_mode = bans::Mode::parse(header("x-edge-mode"));
    let limits = header("x-edge-source") == Some("limit");
    tokio::spawn(async move {
        let bans_mode = p.mode("bans").await;
        let now = chrono::Utc::now().timestamp_millis();
        for line in body.lines() {
            let hit = if limits {
                bans::parse_limit(line)
            } else {
                bans::parse_audit(line, edge_mode)
            };
            let Some(hit) = hit else { continue };
            if let Err(e) = bans::apply(&mut conn, &p.seen, &hit, bans_mode, now).await {
                tracing::warn!(error = %e, "protection: shield report cut short, Redis failed");
                return;
            }
        }
    });
    StatusCode::ACCEPTED.into_response()
}

/// The engine's `/internal/*` routes, reachable only over the private network.
pub fn internal_routes(p: Protection) -> Router {
    Router::new()
        .route("/internal/gate", get(gate))
        .route(
            "/internal/shield-hit",
            post(shield_hit).layer(DefaultBodyLimit::max(SHIELD_BODY_LIMIT)),
        )
        .with_state(p)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_script_is_the_shared_file() {
        assert!(SLIDING_WINDOW_LUA.starts_with("-- Sliding window rate limit"));
        assert!(SLIDING_WINDOW_LUA.contains("redis.call('TIME')"));
    }

    /// The same cases as packages/domain/src/protection/protection.test.ts.
    #[test]
    fn keys_addresses_like_the_web() {
        assert_eq!(ip_key("203.0.113.9").as_deref(), Some("203.0.113.9"));
        assert_eq!(
            ip_key(" 2001:db8:1:2:3:4:5:6 ").as_deref(),
            Some("2001:db8:1:2::/64")
        );
        assert_eq!(
            ip_key("2001:db8:1:2::9").as_deref(),
            Some("2001:db8:1:2::/64")
        );
        assert_eq!(
            ip_key("[2001:db8::1]").as_deref(),
            Some("2001:db8:0:0::/64")
        );
        assert_eq!(
            ip_key("::ffff:198.51.100.7").as_deref(),
            Some("198.51.100.7")
        );
        assert_eq!(ip_key("::ffff:c633:6407").as_deref(), Some("198.51.100.7"));
        assert_eq!(ip_key("256.1.1.1"), None);
        assert_eq!(ip_key("unknown"), None);
        assert_eq!(ip_key("1::2::3"), None);
    }

    #[test]
    fn checks_the_edge_secret_and_the_client_address() {
        let secrets = edge_secrets(Some(" a1 , b2 ,"));
        assert_eq!(secrets, vec!["a1".to_string(), "b2".to_string()]);
        let mut h = HeaderMap::new();
        assert!(!from_edge(&h, &secrets));
        h.insert("x-edge-auth", HeaderValue::from_static("b2"));
        h.insert("x-real-ip", HeaderValue::from_static("203.0.113.9"));
        assert!(from_edge(&h, &secrets));
        assert_eq!(client_ip(&h, &secrets, None), "203.0.113.9");
        h.insert("x-edge-auth", HeaderValue::from_static("b3"));
        h.insert(
            "x-forwarded-for",
            HeaderValue::from_static("6.6.6.6, 198.51.100.7"),
        );
        assert_eq!(client_ip(&h, &secrets, None), "198.51.100.7");
        let bare = HeaderMap::new();
        assert_eq!(
            client_ip(&bare, &secrets, Some("192.0.2.1".parse().unwrap())),
            "192.0.2.1"
        );
        assert!(constant_eq(b"abc", b"abc"));
        assert!(!constant_eq(b"abcd", b"abc"));
        assert!(!constant_eq(b"ab", b"abc"));
    }

    #[tokio::test]
    async fn the_gate_needs_the_secret_and_fails_open_without_redis() {
        use axum::body::Body;
        use axum::http::Request;
        use tower::ServiceExt;
        let app = |secrets: Vec<String>| internal_routes(Protection::new(secrets, vec![], None));
        let req = |auth: Option<&str>| {
            let mut b = Request::get("/internal/gate").header("x-real-ip", "203.0.113.9");
            if let Some(a) = auth {
                b = b.header("x-edge-auth", a);
            }
            b.body(Body::empty()).unwrap()
        };
        let status = |r: Response| r.status();
        assert_eq!(
            status(app(vec![]).oneshot(req(Some("s"))).await.unwrap()),
            StatusCode::NOT_FOUND
        );
        assert_eq!(
            status(app(vec!["s".into()]).oneshot(req(Some("x"))).await.unwrap()),
            StatusCode::UNAUTHORIZED
        );
        assert_eq!(
            status(app(vec!["s".into()]).oneshot(req(Some("s"))).await.unwrap()),
            StatusCode::NO_CONTENT
        );
    }

    #[tokio::test]
    async fn the_shield_report_needs_the_secret_and_redis() {
        use axum::body::Body;
        use axum::http::Request;
        use tower::ServiceExt;
        let app = |secrets: Vec<String>| internal_routes(Protection::new(secrets, vec![], None));
        let req = |auth: &str| {
            Request::post("/internal/shield-hit")
                .header("x-edge-auth", auth)
                .header("x-edge-source", "audit")
                .body(Body::from("{}\n"))
                .unwrap()
        };
        let status = |r: Response| r.status();
        assert_eq!(
            status(app(vec![]).oneshot(req("s")).await.unwrap()),
            StatusCode::NOT_FOUND
        );
        assert_eq!(
            status(app(vec!["s".into()]).oneshot(req("x")).await.unwrap()),
            StatusCode::UNAUTHORIZED
        );
        assert_eq!(
            status(app(vec!["s".into()]).oneshot(req("s")).await.unwrap()),
            StatusCode::SERVICE_UNAVAILABLE
        );
    }

    #[test]
    fn require_edge_refuses_what_did_not_pass_the_edge() {
        let mut h = HeaderMap::new();
        let open = Protection::new(vec!["s".into()], vec![], None);
        assert!(!open.refuses(&h), "without REQUIRE_EDGE nothing is refused");
        let strict = Protection {
            require_edge: true,
            ..Protection::new(vec!["s".into()], vec![], None)
        };
        assert!(strict.refuses(&h));
        h.insert("x-edge-auth", HeaderValue::from_static("wrong"));
        assert!(strict.refuses(&h));
        h.insert("x-edge-auth", HeaderValue::from_static("s"));
        assert!(!strict.refuses(&h));
    }

    #[test]
    fn recognizes_private_addresses_like_the_web() {
        for a in [
            "10.1.2.3",
            "127.0.0.1",
            "172.16.0.1",
            "172.31.255.255",
            "192.168.1.1",
            "169.254.1.1",
            "100.64.0.1",
            "::1",
            "fd12::10",
            "fe80::1",
            "::",
            "::ffff:10.0.0.1",
        ] {
            assert!(is_private(a), "{a}");
        }
        for a in [
            "203.0.113.9",
            "172.32.0.1",
            "8.8.8.8",
            "2001:db8::1",
            "2a00:1450::1",
        ] {
            assert!(!is_private(a), "{a}");
        }
    }
}
