//! WebSocket fan out (spec 0012 AC-1, AC-3, AC-7, AC-8, AC-9, AC-15; spec 0016 slice
//! 12; spec 0020 AC-20, AC-21): a client connects to `/ws` and sends
//! `{"type":"subscribe","channel":"market:7:odds"}` (the web's typed protocol,
//! `apps/web/features/realtime/types.ts`, or `{"subscribe":[...]}` for many at once);
//! it first receives `{"type":"snapshot", channel, version, state}` from the write
//! through cache, then `{"type":"delta", channel, version, patch}` frames. A client
//! that falls behind the broadcast gets `{"type":"gap", channel}` for each of its
//! channels and must resync (re subscribe). A server ping every 25 s keeps proxies
//! open; a connection silent for 90 s is dropped; an unknown channel is refused with
//! an error frame.
//!
//! Protection (spec 0020): a banned address gets 403 before the upgrade; at most 20
//! sockets per address (in Redis), 60 subscribe messages per 10 s, 64 subscriptions,
//! 4 KB messages (16 KB for `auth`), and nothing but known JSON commands, each breach
//! closing with 1008 in enforce mode. `{"type":"auth","ticket"}` signs the socket in
//! with a ticket from `/api/realtime/ticket`; a wallet's portfolio and a user's inbox
//! flow only to their owner, and pause (`auth_expired`) when the ticket expires.
use std::collections::HashSet;
use std::net::SocketAddr;
use std::time::Duration;

use axum::extract::ws::{CloseFrame, Message, WebSocket, WebSocketUpgrade};
use axum::extract::{ConnectInfo, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use futures_util::{SinkExt, StreamExt};
use rand_core::{OsRng, RngCore};
use serde_json::{json, Value};
use tokio::sync::broadcast::error::RecvError;
use tokio::sync::mpsc;

use super::bus::{Bus, Snapshot};
use super::viewers::market_of;
use super::{Channel, Update};
use crate::protection::bans::Mode;
use crate::protection::sockets::{self, Breach, SubscribeRate};
use crate::protection::tickets::{self, Ticket};
use crate::protection::{client_ip, ip_key, is_private, Protection};

const MAX_SUBSCRIPTIONS: usize = 64;
const PING_EVERY: Duration = Duration::from_secs(25);
const IDLE_TIMEOUT: Duration = Duration::from_secs(90);
/// The transport's own cap; the protocol's 4 KB and 16 KB rules are checked above it.
const MAX_FRAME_BYTES: usize = 64 * 1024;

/// The gateway's state: the bus and the protection checks.
#[derive(Clone)]
pub struct WsState {
    pub bus: Bus,
    pub protection: Protection,
}

/// GET /ws upgrade: 403 without the edge under REQUIRE_EDGE, 403 for a banned
/// address, else the socket.
pub async fn ws_handler(
    ws: WebSocketUpgrade,
    State(s): State<WsState>,
    headers: HeaderMap,
    peer: Option<ConnectInfo<SocketAddr>>,
) -> Response {
    // Under REQUIRE_EDGE=1 only the edge may open sockets (spec 0020 AC-2).
    if s.protection.refuses(&headers) {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({ "error": "edge_required" })),
        )
            .into_response();
    }
    let raw = client_ip(&headers, &s.protection.secrets, peer.map(|c| c.0.ip()));
    // Private addresses are never limited or banned (contract 1).
    let key = if is_private(&raw) { None } else { ip_key(&raw) };
    if let Some(k) = &key {
        if let Some(end) = s
            .protection
            .ban_until(k, chrono::Utc::now().timestamp())
            .await
        {
            return (
                StatusCode::FORBIDDEN,
                Json(json!({ "error": "banned", "until": end })),
            )
                .into_response();
        }
    }
    ws.max_message_size(MAX_FRAME_BYTES)
        .max_frame_size(MAX_FRAME_BYTES)
        .on_upgrade(move |socket| client(socket, s, key))
}

#[derive(Debug, PartialEq, Eq)]
pub enum Cmd {
    Subscribe(String),
    Unsubscribe(String),
    Ping,
    Auth(String),
}

/// The client frames: the typed form (`{"type":"subscribe","channel":...}`, `ping`,
/// `auth`) and the array form (`{"subscribe":[...],"unsubscribe":[...]}`). None for
/// anything else (not JSON, or no known command): a `bad_message`.
pub fn parse_client(text: &str) -> Option<Vec<Cmd>> {
    let v = serde_json::from_str::<Value>(text).ok()?;
    let str_of = |k: &str| v.get(k).and_then(|c| c.as_str()).map(str::to_string);
    let cmds = match v.get("type").and_then(|t| t.as_str()) {
        Some("subscribe") => vec![Cmd::Subscribe(str_of("channel")?)],
        Some("unsubscribe") => vec![Cmd::Unsubscribe(str_of("channel")?)],
        Some("ping") => vec![Cmd::Ping],
        Some("auth") => vec![Cmd::Auth(str_of("ticket")?)],
        Some(_) => return None,
        None => {
            let list = |k: &str| v.get(k).and_then(|s| s.as_array());
            let (sub, unsub) = (list("subscribe"), list("unsubscribe"));
            if sub.is_none() && unsub.is_none() {
                return None;
            }
            let names = |a: Option<&Vec<Value>>| -> Vec<String> {
                a.into_iter()
                    .flatten()
                    .filter_map(|c| c.as_str().map(str::to_string))
                    .collect()
            };
            let mut out: Vec<Cmd> = names(sub).into_iter().map(Cmd::Subscribe).collect();
            out.extend(names(unsub).into_iter().map(Cmd::Unsubscribe));
            out
        }
    };
    Some(cmds)
}

/// Whether a signed in socket (or an anonymous one, `auth` None) may read a channel:
/// a wallet's portfolio only with that wallet in its ticket, an inbox only as its
/// user, both only until the ticket expires; everything else is public.
pub fn may_read(channel: &Channel, auth: Option<&Ticket>, now_s: i64) -> bool {
    let live = auth.filter(|t| t.exp > now_s);
    match channel {
        Channel::UserPortfolio(wallet) => live.is_some_and(|t| t.wallets.contains(wallet)),
        Channel::Inbox(user) => live.is_some_and(|t| &t.sub == user),
        _ => true,
    }
}

fn is_owner_channel(channel: &Channel) -> bool {
    matches!(channel, Channel::UserPortfolio(_) | Channel::Inbox(_))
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

enum Incoming {
    Cmds(Vec<Cmd>),
    Breach(Breach),
    /// A ping or pong frame: activity only.
    Alive,
}

/// Read one client frame (spec 0020 AC-20): the size rules before the parse.
fn read_frame(msg: Message) -> Option<Incoming> {
    Some(match msg {
        Message::Text(text) => {
            if sockets::too_large(text.len(), true) {
                Incoming::Breach(Breach::MessageTooLarge)
            } else {
                match parse_client(&text) {
                    None => Incoming::Breach(Breach::BadMessage),
                    Some(cmds) => {
                        let auth = matches!(cmds.as_slice(), [Cmd::Auth(_)]);
                        if sockets::too_large(text.len(), auth) {
                            Incoming::Breach(Breach::MessageTooLarge)
                        } else {
                            Incoming::Cmds(cmds)
                        }
                    }
                }
            }
        }
        Message::Binary(_) => Incoming::Breach(Breach::BadMessage),
        Message::Ping(_) | Message::Pong(_) => Incoming::Alive,
        Message::Close(_) => return None,
    })
}

/// Record a breach and say whether to close: only in enforce mode, and never for a
/// private address (`key` None), which is never limited.
async fn breach(p: &Protection, key: Option<&str>, b: Breach) -> bool {
    let Some(key) = key else { return false };
    let ws_mode = p.mode("ws_limits").await;
    if let Some(mut conn) = p.redis.clone() {
        let bans_mode = p.mode("bans").await;
        let now = chrono::Utc::now().timestamp_millis();
        if let Err(e) = sockets::breach(&mut conn, &p.seen, key, b, ws_mode, bans_mode, now).await {
            tracing::warn!(error = %e, "protection: socket breach not recorded");
        }
    }
    ws_mode == Mode::Enforce
}

fn close_frame(b: Breach) -> Message {
    Message::Close(Some(CloseFrame {
        code: 1008,
        reason: b.reason().into(),
    }))
}

async fn client(socket: WebSocket, s: WsState, key: Option<String>) {
    let WsState { bus, protection: p } = s;
    let (mut sender, mut receiver) = socket.split();
    let conn_id = format!("{:016x}", OsRng.next_u64());
    let mut registry = p.redis.clone().filter(|_| key.is_some());

    // Sockets per address (spec 0020 AC-20), across every engine instance.
    if let (Some(conn), Some(k)) = (registry.as_mut(), key.as_deref()) {
        let now = chrono::Utc::now().timestamp_millis();
        match sockets::register(conn, k, &conn_id, now).await {
            Ok(n) if n > sockets::MAX_SOCKETS_PER_IP => {
                if breach(&p, Some(k), Breach::TooManyConnections).await {
                    let _ = sockets::release(conn, k, &conn_id).await;
                    let _ = sender.send(close_frame(Breach::TooManyConnections)).await;
                    return;
                }
            }
            Ok(_) => {}
            Err(e) => tracing::warn!(error = %e, "protection: socket not registered"),
        }
    }

    let mut subs: HashSet<String> = HashSet::new();
    // The markets this connection counts as a viewer of (spec 0019 AC-1).
    let mut watching: HashSet<u64> = HashSet::new();
    let mut auth: Option<Ticket> = None;
    let mut expired_sent = false;
    let mut rate = SubscribeRate::default();
    let mut rx = bus.subscribe();
    let (cmd_tx, mut cmd_rx) = mpsc::channel::<Incoming>(64);

    // Reader: turn client frames into commands or breaches; any frame is activity.
    let reader = tokio::spawn(async move {
        while let Some(Ok(msg)) = receiver.next().await {
            let Some(incoming) = read_frame(msg) else {
                break;
            };
            if cmd_tx.send(incoming).await.is_err() {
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
            incoming = cmd_rx.recv() => {
                let Some(incoming) = incoming else { break };
                idle.as_mut().reset(tokio::time::Instant::now() + IDLE_TIMEOUT);
                let cmds = match incoming {
                    Incoming::Alive => continue,
                    Incoming::Breach(b) => {
                        if breach(&p, key.as_deref(), b).await {
                            let _ = sender.send(close_frame(b)).await;
                            break;
                        }
                        continue;
                    }
                    Incoming::Cmds(cmds) => cmds,
                };
                let now_ms = chrono::Utc::now().timestamp_millis();
                let now_s = now_ms / 1000;
                // A message with many channels counts once (spec 0020 AC-20).
                let subscribing = cmds.iter().any(|c| matches!(c, Cmd::Subscribe(_) | Cmd::Unsubscribe(_)));
                if subscribing && !rate.hit(now_ms) && breach(&p, key.as_deref(), Breach::SubscribeRate).await {
                    let _ = sender.send(close_frame(Breach::SubscribeRate)).await;
                    break;
                }
                let mut closed = false;
                for cmd in cmds {
                    match cmd {
                        Cmd::Subscribe(ch_key) => {
                            let Some(channel) = Channel::parse(&ch_key) else {
                                closed = sender.send(Message::Text(error_frame(404, &ch_key, "unknown channel"))).await.is_err();
                                if closed { break } else { continue }
                            };
                            if subs.len() >= MAX_SUBSCRIPTIONS && !subs.contains(&ch_key) {
                                if breach(&p, key.as_deref(), Breach::TooManySubscriptions).await {
                                    let _ = sender.send(close_frame(Breach::TooManySubscriptions)).await;
                                    closed = true;
                                } else {
                                    closed = sender.send(Message::Text(error_frame(429, &ch_key, "too many subscriptions"))).await.is_err();
                                }
                            } else if !may_read(&channel, auth.as_ref(), now_s) {
                                closed = sender.send(Message::Text(error_frame(401, &ch_key, "sign in required"))).await.is_err();
                            } else {
                                subs.insert(ch_key.clone());
                                if let Some(id) = market_of(&ch_key) {
                                    if watching.insert(id) {
                                        bus.viewer_change(id, true).await;
                                    }
                                }
                                let snap = bus.snapshot(&ch_key).await;
                                closed = sender.send(Message::Text(snapshot_frame(&ch_key, snap.as_ref()))).await.is_err();
                            }
                        }
                        Cmd::Unsubscribe(ch_key) => {
                            subs.remove(&ch_key);
                            if let Some(id) = market_of(&ch_key) {
                                let still = subs.iter().any(|k| market_of(k) == Some(id));
                                if !still && watching.remove(&id) {
                                    bus.viewer_change(id, false).await;
                                }
                            }
                        }
                        Cmd::Ping => {
                            closed = sender.send(Message::Text(json!({ "type": "pong" }).to_string())).await.is_err();
                        }
                        Cmd::Auth(ticket) => {
                            let frame = match tickets::verify(&ticket, &p.tickets, now_s) {
                                Some(t) => {
                                    let exp = t.exp;
                                    auth = Some(t);
                                    expired_sent = false;
                                    json!({ "type": "auth_ok", "exp": exp }).to_string()
                                }
                                None => error_frame(401, "", "bad ticket"),
                            };
                            closed = sender.send(Message::Text(frame)).await.is_err();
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
                        let now_s = chrono::Utc::now().timestamp();
                        if subs.contains(&key)
                            && may_read(&update.channel, auth.as_ref(), now_s)
                            && sender.send(Message::Text(delta_frame(&update))).await.is_err()
                        {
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
                let now_ms = chrono::Utc::now().timestamp_millis();
                if let (Some(conn), Some(k)) = (registry.as_mut(), key.as_deref()) {
                    if let Err(e) = sockets::heartbeat(conn, k, &conn_id, now_ms).await {
                        tracing::debug!(error = %e, "protection: socket heartbeat failed");
                    }
                }
                // Owner channels pause when the ticket expires; a new `auth` resumes them.
                let expired = auth.as_ref().is_some_and(|t| t.exp <= now_ms / 1000);
                let owns = subs.iter().filter_map(|k| Channel::parse(k)).any(|c| is_owner_channel(&c));
                if expired && owns && !expired_sent {
                    expired_sent = true;
                    if sender.send(Message::Text(json!({ "type": "auth_expired" }).to_string())).await.is_err() {
                        break;
                    }
                }
            }
            _ = &mut idle => {
                tracing::debug!("ws client idle; closing");
                break;
            }
        }
    }
    reader.abort();
    if let (Some(conn), Some(k)) = (registry.as_mut(), key.as_deref()) {
        let _ = sockets::release(conn, k, &conn_id).await;
    }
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
            Some(vec![Cmd::Subscribe("market:7:odds".into())])
        );
        assert_eq!(
            parse_client(r#"{"type":"unsubscribe","channel":"market:7:odds"}"#),
            Some(vec![Cmd::Unsubscribe("market:7:odds".into())])
        );
        assert_eq!(parse_client(r#"{"type":"ping"}"#), Some(vec![Cmd::Ping]));
        assert_eq!(
            parse_client(r#"{"type":"auth","ticket":"a.b"}"#),
            Some(vec![Cmd::Auth("a.b".into())])
        );
        assert_eq!(
            parse_client(r#"{"subscribe":["a","b"],"unsubscribe":["c"]}"#),
            Some(vec![
                Cmd::Subscribe("a".into()),
                Cmd::Subscribe("b".into()),
                Cmd::Unsubscribe("c".into())
            ])
        );
        // Anything else is a bad message (spec 0020 AC-20).
        for bad in [
            "nope",
            "{}",
            r#"{"type":"hack"}"#,
            r#"{"type":"subscribe"}"#,
            r#"{"type":"auth"}"#,
            "[1,2]",
        ] {
            assert_eq!(parse_client(bad), None, "{bad}");
        }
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

    #[test]
    fn size_rules_come_before_the_parse() {
        let big = format!(r#"{{"type":"ping","pad":"{}"}}"#, "x".repeat(5_000));
        assert!(matches!(
            read_frame(Message::Text(big)),
            Some(Incoming::Breach(Breach::MessageTooLarge))
        ));
        let auth = format!(r#"{{"type":"auth","ticket":"{}"}}"#, "x".repeat(10_000));
        assert!(matches!(
            read_frame(Message::Text(auth)),
            Some(Incoming::Cmds(_))
        ));
        let huge = format!(r#"{{"type":"auth","ticket":"{}"}}"#, "x".repeat(17_000));
        assert!(matches!(
            read_frame(Message::Text(huge)),
            Some(Incoming::Breach(Breach::MessageTooLarge))
        ));
        assert!(matches!(
            read_frame(Message::Binary(vec![1, 2])),
            Some(Incoming::Breach(Breach::BadMessage))
        ));
        assert!(matches!(
            read_frame(Message::Text("hi".into())),
            Some(Incoming::Breach(Breach::BadMessage))
        ));
        assert!(matches!(
            read_frame(Message::Ping(vec![])),
            Some(Incoming::Alive)
        ));
        assert!(read_frame(Message::Close(None)).is_none());
    }

    #[test]
    fn owner_channels_need_the_right_live_ticket() {
        let t = Ticket {
            sub: "did:privy:abc".into(),
            wallets: vec!["W1".into()],
            exp: 1_000,
        };
        let portfolio = Channel::UserPortfolio("W1".into());
        let other = Channel::UserPortfolio("W2".into());
        let inbox = Channel::Inbox("did:privy:abc".into());
        let theirs = Channel::Inbox("did:privy:xyz".into());
        assert!(may_read(&portfolio, Some(&t), 999));
        assert!(may_read(&inbox, Some(&t), 999));
        assert!(!may_read(&other, Some(&t), 999));
        assert!(!may_read(&theirs, Some(&t), 999));
        // Anonymous, or expired: owner channels pause, public ones never do.
        assert!(!may_read(&portfolio, None, 999));
        assert!(!may_read(&inbox, Some(&t), 1_000));
        assert!(may_read(&Channel::MarketOdds(7), None, 999));
        assert!(may_read(&Channel::MarketOdds(7), Some(&t), 5_000));
    }
}
