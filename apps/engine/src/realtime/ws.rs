//! WebSocket fan out (spec 0012 AC-1, AC-3, AC-7, AC-8, AC-15; spec 0016 slice 12):
//! a client connects to `/ws` and sends `{"type":"subscribe","channel":"market:7:odds"}`
//! (the web's typed protocol, `apps/web/features/realtime/types.ts`); it first
//! receives `{"type":"snapshot", channel, version, state}` from the write through
//! cache, then `{"type":"delta", channel, version, patch}` frames. A client that
//! falls behind the broadcast gets `{"type":"gap", channel}` for each of its channels
//! and must resync (re subscribe). A server ping every 25 s keeps proxies open; a
//! connection silent for 90 s is dropped; at most 64 subscriptions per connection;
//! an unknown channel is refused with an error frame.
use std::collections::HashSet;
use std::time::Duration;

use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::State;
use axum::response::Response;
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tokio::sync::broadcast::error::RecvError;
use tokio::sync::mpsc;

use super::bus::{Bus, Snapshot};
use super::viewers::market_of;
use super::{Channel, Update};

const MAX_SUBSCRIPTIONS: usize = 64;
const PING_EVERY: Duration = Duration::from_secs(25);
const IDLE_TIMEOUT: Duration = Duration::from_secs(90);

/// GET /ws upgrade.
pub async fn ws_handler(ws: WebSocketUpgrade, State(bus): State<Bus>) -> Response {
    ws.on_upgrade(move |socket| client(socket, bus))
}

#[derive(Debug, PartialEq, Eq)]
pub enum Cmd {
    Subscribe(String),
    Unsubscribe(String),
    Ping,
}

/// The client frames: the typed form (`{"type":"subscribe","channel":...}`) and the
/// older array form (`{"subscribe":[...],"unsubscribe":[...]}`); anything else is ignored.
pub fn parse_client(text: &str) -> Vec<Cmd> {
    let Ok(v) = serde_json::from_str::<Value>(text) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    match v.get("type").and_then(|t| t.as_str()) {
        Some("subscribe") => {
            if let Some(c) = v.get("channel").and_then(|c| c.as_str()) {
                out.push(Cmd::Subscribe(c.to_string()));
            }
        }
        Some("unsubscribe") => {
            if let Some(c) = v.get("channel").and_then(|c| c.as_str()) {
                out.push(Cmd::Unsubscribe(c.to_string()));
            }
        }
        Some("ping") => out.push(Cmd::Ping),
        _ => {
            for c in v
                .get("subscribe")
                .and_then(|s| s.as_array())
                .into_iter()
                .flatten()
            {
                if let Some(c) = c.as_str() {
                    out.push(Cmd::Subscribe(c.to_string()));
                }
            }
            for c in v
                .get("unsubscribe")
                .and_then(|s| s.as_array())
                .into_iter()
                .flatten()
            {
                if let Some(c) = c.as_str() {
                    out.push(Cmd::Unsubscribe(c.to_string()));
                }
            }
        }
    }
    out
}

fn parsed_state(state: &str) -> Value {
    serde_json::from_str::<Value>(state).unwrap_or_else(|_| Value::String(state.to_string()))
}

/// The snapshot frame for a channel: its cached state, or an empty version 0
/// snapshot for an event channel (so the client's version rule still holds).
pub fn snapshot_frame(channel: &str, snap: Option<&Snapshot>) -> String {
    match snap {
        Some(s) => json!({ "type": "snapshot", "channel": channel, "version": s.version, "state": parsed_state(&s.state) }).to_string(),
        None => json!({ "type": "snapshot", "channel": channel, "version": 0, "state": Value::Null }).to_string(),
    }
}

pub fn delta_frame(update: &Update) -> String {
    json!({ "type": "delta", "channel": update.channel.key(), "version": update.seq, "patch": parsed_state(&update.payload) }).to_string()
}

pub fn gap_frame(channel: &str) -> String {
    json!({ "type": "gap", "channel": channel }).to_string()
}

pub fn error_frame(code: u16, channel: &str, message: &str) -> String {
    json!({ "type": "error", "code": code, "channel": channel, "message": message }).to_string()
}

async fn client(socket: WebSocket, bus: Bus) {
    let (mut sender, mut receiver) = socket.split();
    let mut subs: HashSet<String> = HashSet::new();
    // The markets this connection counts as a viewer of (spec 0019 AC-1).
    let mut watching: HashSet<u64> = HashSet::new();
    let mut rx = bus.subscribe();
    let (cmd_tx, mut cmd_rx) = mpsc::channel::<Vec<Cmd>>(64);

    // Reader: turn client frames into commands; any frame counts as activity.
    let reader = tokio::spawn(async move {
        while let Some(Ok(msg)) = receiver.next().await {
            let cmds = match msg {
                Message::Text(text) => parse_client(&text),
                Message::Pong(_) | Message::Ping(_) => vec![Cmd::Ping],
                Message::Close(_) => break,
                _ => Vec::new(),
            };
            if cmd_tx.send(cmds).await.is_err() {
                break;
            }
        }
    });

    let mut ping = tokio::time::interval(PING_EVERY);
    ping.tick().await; // the first tick fires at once
    let idle = tokio::time::sleep(IDLE_TIMEOUT);
    tokio::pin!(idle);

    loop {
        tokio::select! {
            cmds = cmd_rx.recv() => {
                let Some(cmds) = cmds else { break };
                idle.as_mut().reset(tokio::time::Instant::now() + IDLE_TIMEOUT);
                let mut closed = false;
                for cmd in cmds {
                    match cmd {
                        Cmd::Subscribe(key) => {
                            if Channel::parse(&key).is_none() {
                                closed = sender.send(Message::Text(error_frame(404, &key, "unknown channel"))).await.is_err();
                            } else if subs.len() >= MAX_SUBSCRIPTIONS && !subs.contains(&key) {
                                closed = sender.send(Message::Text(error_frame(429, &key, "too many subscriptions"))).await.is_err();
                            } else {
                                subs.insert(key.clone());
                                if let Some(id) = market_of(&key) {
                                    if watching.insert(id) {
                                        bus.viewer_change(id, true).await;
                                    }
                                }
                                let snap = bus.snapshot(&key).await;
                                closed = sender.send(Message::Text(snapshot_frame(&key, snap.as_ref()))).await.is_err();
                            }
                        }
                        Cmd::Unsubscribe(key) => {
                            subs.remove(&key);
                            if let Some(id) = market_of(&key) {
                                let still = subs.iter().any(|k| market_of(k) == Some(id));
                                if !still && watching.remove(&id) {
                                    bus.viewer_change(id, false).await;
                                }
                            }
                        }
                        Cmd::Ping => {
                            closed = sender.send(Message::Text(json!({ "type": "pong" }).to_string())).await.is_err();
                        }
                    }
                    if closed {
                        break;
                    }
                }
                if closed {
                    break;
                }
            }
            update = rx.recv() => {
                match update {
                    Ok(update) => {
                        let key = update.channel.key();
                        if subs.contains(&key) && sender.send(Message::Text(delta_frame(&update))).await.is_err() {
                            break;
                        }
                    }
                    Err(RecvError::Lagged(missed)) => {
                        tracing::debug!(missed, "ws client lagged; sending gap frames");
                        let mut closed = false;
                        for key in subs.iter() {
                            if sender.send(Message::Text(gap_frame(key))).await.is_err() {
                                closed = true;
                                break;
                            }
                        }
                        if closed {
                            break;
                        }
                    }
                    Err(RecvError::Closed) => break,
                }
            }
            _ = ping.tick() => {
                if sender.send(Message::Ping(Vec::new())).await.is_err() {
                    break;
                }
            }
            _ = &mut idle => {
                tracing::debug!("ws client idle; closing");
                break;
            }
        }
    }
    reader.abort();
    for id in watching {
        bus.viewer_change(id, false).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_the_typed_and_the_array_forms() {
        assert_eq!(
            parse_client(r#"{"type":"subscribe","channel":"market:7:odds"}"#),
            vec![Cmd::Subscribe("market:7:odds".into())]
        );
        assert_eq!(
            parse_client(r#"{"type":"unsubscribe","channel":"market:7:odds"}"#),
            vec![Cmd::Unsubscribe("market:7:odds".into())]
        );
        assert_eq!(parse_client(r#"{"type":"ping"}"#), vec![Cmd::Ping]);
        assert_eq!(
            parse_client(r#"{"subscribe":["a","b"],"unsubscribe":["c"]}"#),
            vec![
                Cmd::Subscribe("a".into()),
                Cmd::Subscribe("b".into()),
                Cmd::Unsubscribe("c".into())
            ]
        );
        assert!(parse_client("nope").is_empty());
    }

    #[test]
    fn frames_follow_the_web_protocol() {
        let snap = Snapshot {
            version: 42,
            state: r#"{"market_id":7,"prices_bps":[6000,4000]}"#.into(),
        };
        let f: Value = serde_json::from_str(&snapshot_frame("market:7:odds", Some(&snap))).unwrap();
        assert_eq!(f["type"], "snapshot");
        assert_eq!(f["version"], 42);
        assert_eq!(f["state"]["prices_bps"][0], 6000);
        let empty: Value = serde_json::from_str(&snapshot_frame("market:7:trades", None)).unwrap();
        assert_eq!(empty["version"], 0);
        assert!(empty["state"].is_null());
        let d: Value = serde_json::from_str(&delta_frame(&Update {
            channel: Channel::Trades(7),
            seq: 43,
            payload: r#"{"side":"buy"}"#.into(),
        }))
        .unwrap();
        assert_eq!(d["type"], "delta");
        assert_eq!(d["channel"], "market:7:trades");
        assert_eq!(d["version"], 43);
        assert_eq!(d["patch"]["side"], "buy");
        let g: Value = serde_json::from_str(&gap_frame("market:7:trades")).unwrap();
        assert_eq!(g["type"], "gap");
        let e: Value = serde_json::from_str(&error_frame(404, "x", "unknown channel")).unwrap();
        assert_eq!(e["code"], 404);
    }
}
