//! Security events from the engine (spec 0020 contract 5): the same shape and keys as
//! the web's `features/protection/events.ts`. At most one stream entry per subject,
//! rule and window (later breaches only count), the daily counts per rule, class and
//! status, and the day's top addresses.
use std::collections::HashMap;
use std::sync::Mutex;

use redis::aio::ConnectionManager;

/// Contract 5. `ts` in milliseconds, `ip` as the IP key (contract 2).
#[derive(Debug, Clone, PartialEq)]
pub struct Event {
    pub ts: i64,
    pub ip: String,
    pub kind: &'static str,
    pub layer: &'static str,
    pub mode: &'static str,
    pub rule: String,
    pub route: String,
    pub status: Option<&'static str>,
    pub detail: Option<String>,
}

impl Event {
    /// The stream fields, in the web's order (`eventFields`).
    pub fn fields(&self) -> Vec<(&'static str, String)> {
        let mut out = vec![
            ("ts", self.ts.to_string()),
            ("ip", self.ip.clone()),
            ("kind", self.kind.to_string()),
            ("layer", self.layer.to_string()),
            ("mode", self.mode.to_string()),
            ("rule", self.rule.clone()),
            ("route", self.route.clone()),
        ];
        if let Some(s) = self.status {
            out.push(("status", s.to_string()));
        }
        if let Some(d) = &self.detail {
            out.push(("detail", d.clone()));
        }
        out
    }
}

/// The daily key suffix `YYYYMMDD` in UTC.
pub fn day_key(ms: i64) -> String {
    chrono::DateTime::from_timestamp_millis(ms)
        .unwrap_or_default()
        .format("%Y%m%d")
        .to_string()
}

/// Which subject, rule and window already wrote a stream entry (in process).
#[derive(Default)]
pub struct Seen(Mutex<HashMap<String, i64>>);

impl Seen {
    pub fn first(&self, key: &str, window_end_ms: i64, now_ms: i64) -> bool {
        let mut seen = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if seen.get(key).is_some_and(|until| *until > now_ms) {
            return false;
        }
        seen.insert(key.to_string(), window_end_ms);
        if seen.len() > 20_000 {
            seen.retain(|_, until| *until > now_ms);
        }
        true
    }
}

pub async fn record(
    conn: &mut ConnectionManager,
    seen: &Seen,
    e: &Event,
    subject: &str,
    window_end_ms: i64,
) -> redis::RedisResult<()> {
    let day = day_key(e.ts);
    let mut p = redis::pipe();
    if seen.first(
        &format!("{}|{subject}|{window_end_ms}", e.rule),
        window_end_ms,
        e.ts,
    ) {
        let x = p
            .cmd("XADD")
            .arg("sec:events")
            .arg("MAXLEN")
            .arg("~")
            .arg(10_000)
            .arg("*");
        for (k, v) in e.fields() {
            x.arg(k).arg(v);
        }
        x.ignore();
    }
    p.cmd("HINCRBY")
        .arg(format!("sec:count:{day}"))
        .arg(format!("{}||{}", e.rule, e.status.unwrap_or("")))
        .arg(1)
        .ignore()
        .cmd("EXPIRE")
        .arg(format!("sec:count:{day}"))
        .arg(8 * 86_400)
        .ignore()
        .cmd("ZINCRBY")
        .arg(format!("sec:top:{day}"))
        .arg(1)
        .arg(&e.ip)
        .ignore()
        .cmd("EXPIRE")
        .arg(format!("sec:top:{day}"))
        .arg(7 * 86_400)
        .ignore();
    p.query_async::<()>(conn).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_stream_entry_per_subject_rule_and_window() {
        let seen = Seen::default();
        assert!(seen.first("949110|203.0.113.9|60000", 60_000, 1_000));
        assert!(!seen.first("949110|203.0.113.9|60000", 60_000, 59_999));
        assert!(seen.first("949110|203.0.113.10|60000", 60_000, 2_000));
        assert!(seen.first("949110|203.0.113.9|120000", 120_000, 60_000));
    }

    #[test]
    fn fields_and_day_match_the_web() {
        let e = Event {
            ts: 1_790_000_000_000,
            ip: "203.0.113.9".into(),
            kind: "shield",
            layer: "edge",
            mode: "observe",
            rule: "949110".into(),
            route: "/api/markets".into(),
            status: Some("would_block"),
            detail: None,
        };
        let keys: Vec<_> = e.fields().into_iter().map(|(k, _)| k).collect();
        assert_eq!(
            keys,
            ["ts", "ip", "kind", "layer", "mode", "rule", "route", "status"]
        );
        assert_eq!(day_key(e.ts), "20260921");
    }
}
