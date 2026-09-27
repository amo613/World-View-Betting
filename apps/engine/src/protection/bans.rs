//! Strikes and bans (spec 0020 AC-10, the shield child): what one line of the edge's
//! reports means (pure, tested with the real audit format), and writing its event,
//! strike and ban to Redis.
use std::sync::atomic::{AtomicU64, Ordering};

use redis::aio::ConnectionManager;
use serde::Deserialize;

use super::events::{record, Event, Seen};
use super::{ip_key, is_private};

/// The CRS inbound anomaly block: the score reached the threshold.
pub const ANOMALY_RULE: &str = "949110";
/// Our own rules (`infra/edge/modsecurity/gev-rules.conf`).
pub const HONEYPOT_RULE: &str = "9500001";
pub const SCANNER_RULE: &str = "9500010";
pub const NO_AGENT_RULE: &str = "9500020";

pub const STRIKE_WINDOW_MS: i64 = 600_000;
pub const STRIKES_TO_BAN: u64 = 5;
const OFFENSE_MEMORY_SECS: i64 = 30 * 86_400;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    Observe,
    Enforce,
}

impl Mode {
    /// A stored or sent mode; anything but `enforce` is observe (contract 4).
    pub fn parse(s: Option<&str>) -> Self {
        if s == Some("enforce") {
            Self::Enforce
        } else {
            Self::Observe
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Observe => "observe",
            Self::Enforce => "enforce",
        }
    }
}

/// One reported request.
#[derive(Debug, Clone, PartialEq)]
pub struct EdgeHit {
    /// The client address as the edge saw it (Railway's last `X-Forwarded-For`).
    pub ip: String,
    /// The path without the query.
    pub route: String,
    /// `shield`, `honeypot`, `scanner` or `limit`.
    pub kind: &'static str,
    pub rule: String,
    pub mode: Mode,
    /// A block (enforce) or what would have been one (observe).
    pub blocks: bool,
    pub strike: bool,
    pub honeypot: bool,
    pub detail: String,
}

impl EdgeHit {
    pub fn status(&self) -> Option<&'static str> {
        match (self.kind, self.blocks, self.mode) {
            ("limit", _, Mode::Observe) => Some("would_limit"),
            ("limit", _, Mode::Enforce) => Some("limited"),
            (_, true, Mode::Observe) => Some("would_block"),
            (_, true, Mode::Enforce) => Some("blocked"),
            _ => None,
        }
    }
}

fn path_of(uri: &str) -> String {
    let p = uri.split(['?', '#']).next().unwrap_or(uri);
    p.chars().take(200).collect()
}

#[derive(Deserialize)]
struct AuditLine {
    transaction: AuditTx,
}

#[derive(Deserialize)]
struct AuditTx {
    client_ip: String,
    request: AuditRequest,
    producer: AuditProducer,
    #[serde(default)]
    messages: Vec<AuditMessage>,
}

#[derive(Deserialize)]
struct AuditRequest {
    uri: String,
}

#[derive(Deserialize)]
struct AuditProducer {
    secrules_engine: String,
}

#[derive(Deserialize)]
struct AuditMessage {
    details: AuditDetails,
}

#[derive(Deserialize)]
struct AuditDetails {
    #[serde(rename = "ruleId")]
    rule_id: String,
}

/// One JSON audit log line. The mode of our own rules is the edge's (`edge_mode`),
/// the CRS's is the entry's rule engine state (ModSecurity v3 writes `Enabled` for
/// `SecRuleEngine On`, `DetectionOnly` is observe). The empty
/// user agent tag alone is no event (the app handles it); None for junk.
pub fn parse_audit(line: &str, edge_mode: Mode) -> Option<EdgeHit> {
    let tx = serde_json::from_str::<AuditLine>(line).ok()?.transaction;
    let ids: Vec<String> = tx
        .messages
        .into_iter()
        .map(|m| m.details.rule_id)
        .filter(|id| id != NO_AGENT_RULE)
        .collect();
    let first = ids.first()?.clone();
    let has = |r: &str| ids.iter().any(|i| i == r);
    let crs_mode = if matches!(tx.producer.secrules_engine.as_str(), "Enabled" | "On") {
        Mode::Enforce
    } else {
        Mode::Observe
    };
    // (kind, rule, mode, blocks, strike, honeypot)
    let (kind, rule, mode, blocks, strike, honeypot) = if has(HONEYPOT_RULE) {
        (
            "honeypot",
            HONEYPOT_RULE.to_string(),
            edge_mode,
            true,
            false,
            true,
        )
    } else if has(SCANNER_RULE) {
        (
            "scanner",
            SCANNER_RULE.to_string(),
            edge_mode,
            true,
            true,
            false,
        )
    } else if has(ANOMALY_RULE) {
        (
            "shield",
            ANOMALY_RULE.to_string(),
            crs_mode,
            true,
            true,
            false,
        )
    } else {
        // Matches below the threshold: an event, not a strike.
        ("shield", first, crs_mode, false, false, false)
    };
    Some(EdgeHit {
        ip: tx.client_ip,
        route: path_of(&tx.request.uri),
        kind,
        rule,
        mode,
        blocks,
        strike,
        honeypot,
        detail: ids.join(",").chars().take(200).collect(),
    })
}

#[derive(Deserialize)]
struct LimitLine {
    ip: String,
    path: String,
    #[serde(default)]
    limit_req: String,
    #[serde(default)]
    limit_conn: String,
}

/// One rejected limit line of the edge's JSON access log (`REJECTED`, or
/// `REJECTED_DRY_RUN` in observe mode); None for anything else.
pub fn parse_limit(line: &str) -> Option<EdgeHit> {
    let l = serde_json::from_str::<LimitLine>(line).ok()?;
    let (rule, status) = if l.limit_req.starts_with("REJECTED") {
        ("edge_req", l.limit_req.as_str())
    } else if l.limit_conn.starts_with("REJECTED") {
        ("edge_conn", l.limit_conn.as_str())
    } else {
        return None;
    };
    Some(EdgeHit {
        ip: l.ip.clone(),
        route: path_of(&l.path),
        kind: "limit",
        rule: rule.to_string(),
        mode: if status == "REJECTED" {
            Mode::Enforce
        } else {
            Mode::Observe
        },
        blocks: true,
        strike: false,
        honeypot: false,
        detail: status.to_string(),
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Ban {
    pub level: u8,
    /// Unix seconds.
    pub end: i64,
}

/// 5 strikes within 10 minutes, or a honeypot hit, ban: 1 hour, or 24 hours when an
/// earlier ban is on record within 30 days (`offenses`).
pub fn ban_for(now_s: i64, strikes: u64, honeypot: bool, offenses: u64) -> Option<Ban> {
    if !honeypot && strikes < STRIKES_TO_BAN {
        return None;
    }
    let level = if offenses > 0 { 2 } else { 1 };
    let secs = if level == 2 { 86_400 } else { 3_600 };
    Some(Ban {
        level,
        end: now_s + secs,
    })
}

static STRIKE_SEQ: AtomicU64 = AtomicU64::new(0);

/// Record the hit's event; for a strike or a honeypot hit, count it and ban when due.
pub async fn apply(
    conn: &mut ConnectionManager,
    seen: &Seen,
    hit: &EdgeHit,
    bans_mode: Mode,
    now_ms: i64,
) -> redis::RedisResult<()> {
    if is_private(&hit.ip) {
        return Ok(());
    }
    let Some(key) = ip_key(&hit.ip) else {
        return Ok(());
    };
    let event = Event {
        ts: now_ms,
        ip: key.clone(),
        kind: hit.kind,
        layer: "edge",
        mode: hit.mode.as_str(),
        rule: hit.rule.clone(),
        route: hit.route.clone(),
        status: hit.status(),
        detail: Some(hit.detail.clone()),
    };
    record(conn, seen, &event, &key, (now_ms / 60_000 + 1) * 60_000).await?;
    if !(hit.strike || hit.honeypot) {
        return Ok(());
    }
    let offense = Offense {
        source: hit.kind,
        layer: "edge",
        rule: &hit.rule,
        route: &hit.route,
        honeypot: hit.honeypot,
    };
    count(conn, seen, &key, &offense, bans_mode, now_ms).await
}

/// What earned a strike (or, for a honeypot, a ban at once).
pub struct Offense<'a> {
    /// The ban's source: `shield`, `honeypot`, `scanner` or `ws`.
    pub source: &'static str,
    pub layer: &'static str,
    pub rule: &'a str,
    pub route: &'a str,
    pub honeypot: bool,
}

/// One strike for `key` (a public IP key), or a ban at once for a honeypot: bans
/// when due, or records `would_ban` only while `bans` is observe. Allowlisted
/// addresses and addresses already banned get no strikes.
pub async fn count(
    conn: &mut ConnectionManager,
    seen: &Seen,
    key: &str,
    o: &Offense<'_>,
    bans_mode: Mode,
    now_ms: i64,
) -> redis::RedisResult<()> {
    let now_s = now_ms / 1000;
    let (allowed, end): (bool, Option<i64>) = redis::pipe()
        .cmd("SISMEMBER")
        .arg("protection:allow")
        .arg(key)
        .cmd("HGET")
        .arg(format!("ban:ip:{key}"))
        .arg("end")
        .query_async(conn)
        .await?;
    if allowed || end.is_some_and(|e| e > now_s) {
        return Ok(());
    }

    let strikes_key = format!("strikes:{key}");
    let strikes = if o.honeypot {
        0
    } else {
        let seq = STRIKE_SEQ.fetch_add(1, Ordering::Relaxed);
        redis::pipe()
            .cmd("ZREMRANGEBYSCORE")
            .arg(&strikes_key)
            .arg("-inf")
            .arg(now_ms - STRIKE_WINDOW_MS)
            .ignore()
            .cmd("ZADD")
            .arg(&strikes_key)
            .arg(now_ms)
            .arg(format!("{now_ms}-{seq}"))
            .ignore()
            .cmd("ZCARD")
            .arg(&strikes_key)
            .cmd("PEXPIRE")
            .arg(&strikes_key)
            .arg(STRIKE_WINDOW_MS)
            .ignore()
            .query_async::<(u64,)>(conn)
            .await?
            .0
    };
    let offenses: u64 = redis::cmd("GET")
        .arg(format!("offenses:{key}"))
        .query_async::<Option<u64>>(conn)
        .await?
        .unwrap_or(0);
    let Some(ban) = ban_for(now_s, strikes, o.honeypot, offenses) else {
        return Ok(());
    };

    let reason = if o.honeypot {
        format!("honeypot {}", o.route)
    } else {
        format!("{STRIKES_TO_BAN} strikes in 10 minutes ({})", o.rule)
    };
    let status = match bans_mode {
        Mode::Enforce => {
            let ban_key = format!("ban:ip:{key}");
            let offenses_key = format!("offenses:{key}");
            redis::pipe()
                .cmd("HSET")
                .arg(&ban_key)
                .arg("reason")
                .arg(&reason)
                .arg("level")
                .arg(ban.level)
                .arg("source")
                .arg(o.source)
                .arg("start")
                .arg(now_s)
                .arg("end")
                .arg(ban.end)
                .arg("by")
                .arg("engine")
                .ignore()
                .cmd("EXPIREAT")
                .arg(&ban_key)
                .arg(ban.end)
                .ignore()
                .cmd("ZREMRANGEBYSCORE")
                .arg("bans")
                .arg("-inf")
                .arg(now_s)
                .ignore()
                .cmd("ZADD")
                .arg("bans")
                .arg(ban.end)
                .arg(key)
                .ignore()
                .cmd("INCR")
                .arg(&offenses_key)
                .ignore()
                .cmd("EXPIRE")
                .arg(&offenses_key)
                .arg(OFFENSE_MEMORY_SECS)
                .ignore()
                .query_async::<()>(conn)
                .await?;
            "banned"
        }
        Mode::Observe => "would_ban",
    };
    // The count starts over either way, so an observed address is reported once per
    // five strikes, not on every later hit.
    redis::cmd("DEL")
        .arg(&strikes_key)
        .query_async::<()>(conn)
        .await?;
    let ban_event = Event {
        ts: now_ms,
        ip: key.to_string(),
        kind: "ban",
        layer: o.layer,
        mode: bans_mode.as_str(),
        rule: o.source.to_string(),
        route: o.route.to_string(),
        status: Some(status),
        detail: Some(format!("{reason}; level {} until {}", ban.level, ban.end)),
    };
    record(conn, seen, &ban_event, key, now_ms + 1).await
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = include_str!("fixtures/audit-sample.ndjson");

    fn sample() -> Vec<EdgeHit> {
        SAMPLE
            .lines()
            .filter_map(|l| parse_audit(l, Mode::Observe))
            .collect()
    }

    #[test]
    fn reads_real_audit_entries() {
        let hits = sample();
        assert_eq!(hits.len(), 5);
        // XSS and SQL injection reach the threshold: a strike each, CRS mode.
        assert_eq!(hits[0].kind, "shield");
        assert_eq!(hits[0].rule, ANOMALY_RULE);
        assert_eq!(hits[0].route, "/");
        assert_eq!(hits[0].ip, "198.51.100.77");
        assert!(hits[0].strike && hits[0].blocks && !hits[0].honeypot);
        assert_eq!(hits[0].status(), Some("would_block"));
        assert_eq!(hits[1].route, "/api/markets");
        assert!(hits[1].detail.contains("942100"));
        // The honeypot bans at once, the scanner is a strike.
        assert_eq!(hits[2].kind, "honeypot");
        assert!(hits[2].honeypot && !hits[2].strike);
        assert_eq!(hits[3].kind, "scanner");
        assert_eq!(hits[3].rule, SCANNER_RULE);
        assert!(hits[3].strike);
        // The empty user agent tag is dropped; what remains is below the threshold.
        assert_eq!(hits[4].rule, "920350");
        assert!(!hits[4].strike && !hits[4].blocks);
        assert_eq!(hits[4].status(), None);
        assert!(!hits[4].detail.contains(NO_AGENT_RULE));
    }

    #[test]
    fn own_rules_take_the_edge_mode_and_the_crs_its_own_state() {
        let honeypot = SAMPLE.lines().nth(2).unwrap();
        assert_eq!(
            parse_audit(honeypot, Mode::Enforce).unwrap().mode,
            Mode::Enforce
        );
        let xss = SAMPLE.lines().next().unwrap();
        // The sample ran DetectionOnly: observe, whatever the edge mode.
        assert_eq!(parse_audit(xss, Mode::Enforce).unwrap().mode, Mode::Observe);
        for state in ["\"Enabled\"", "\"On\""] {
            let on = xss.replace("\"DetectionOnly\"", state);
            let hit = parse_audit(&on, Mode::Observe).unwrap();
            assert_eq!(hit.mode, Mode::Enforce, "{state}");
            assert_eq!(hit.status(), Some("blocked"));
        }
    }

    #[test]
    fn only_the_empty_agent_tag_or_junk_is_no_event() {
        let only_tag = r#"{"transaction":{"client_ip":"203.0.113.9","request":{"uri":"/api/x"},"producer":{"secrules_engine":"DetectionOnly"},"messages":[{"details":{"ruleId":"9500020"}}]}}"#;
        assert_eq!(parse_audit(only_tag, Mode::Observe), None);
        assert_eq!(parse_audit("not json", Mode::Observe), None);
        assert_eq!(parse_audit("", Mode::Observe), None);
    }

    #[test]
    fn reads_rejected_limit_lines() {
        let dry = r#"{"time":"t","request_id":"r","ip":"203.0.113.9","method":"GET","path":"/api/markets","status":200,"request_time":0.01,"upstream_time":"0.01","cache":"","limit_req":"REJECTED_DRY_RUN","limit_conn":"","ua":"x"}"#;
        let hit = parse_limit(dry).unwrap();
        assert_eq!(
            (hit.kind, hit.rule.as_str(), hit.mode),
            ("limit", "edge_req", Mode::Observe)
        );
        assert_eq!(hit.status(), Some("would_limit"));
        assert!(!hit.strike);
        let real = dry
            .replace("REJECTED_DRY_RUN", "")
            .replace(r#""limit_conn":"""#, r#""limit_conn":"REJECTED""#);
        let hit = parse_limit(&real).unwrap();
        assert_eq!((hit.rule.as_str(), hit.mode), ("edge_conn", Mode::Enforce));
        assert_eq!(hit.status(), Some("limited"));
        let passed = dry.replace("REJECTED_DRY_RUN", "PASSED");
        assert_eq!(parse_limit(&passed), None);
    }

    #[test]
    fn bans_after_five_strikes_or_one_honeypot_hit() {
        let now = 1_790_000_000;
        assert_eq!(ban_for(now, 4, false, 0), None);
        assert_eq!(
            ban_for(now, 5, false, 0),
            Some(Ban {
                level: 1,
                end: now + 3_600
            })
        );
        assert_eq!(
            ban_for(now, 0, true, 0),
            Some(Ban {
                level: 1,
                end: now + 3_600
            })
        );
        // A second ban within 30 days lasts a day.
        assert_eq!(
            ban_for(now, 5, false, 1),
            Some(Ban {
                level: 2,
                end: now + 86_400
            })
        );
        assert_eq!(ban_for(now, 1, true, 3).map(|b| b.level), Some(2));
    }

    #[test]
    fn modes_default_to_observe() {
        assert_eq!(Mode::parse(Some("enforce")), Mode::Enforce);
        assert_eq!(Mode::parse(Some("ENFORCE")), Mode::Observe);
        assert_eq!(Mode::parse(None), Mode::Observe);
        assert_eq!(path_of("/a/b?c=1#x"), "/a/b");
    }
}
