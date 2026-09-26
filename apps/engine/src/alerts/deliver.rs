//! Delivering one alert (spec 0019 AC-23): the in app inbox always (a notifications
//! row, then the user's live inbox channel), web push to every subscription when the
//! VAPID keys are set, and Telegram when the bot token is set and the user linked it.
//! A `dedup` key makes an alert idempotent: the same key never lands twice.
use serde_json::json;

use super::push::{self, PushError, Vapid};
use super::rules::inbox_token;
use super::telegram::Telegram;
use crate::db::Db;
use crate::realtime::bus::Bus;
use crate::realtime::{Channel, Update};

/// The delivery channels this engine has.
#[derive(Clone)]
pub struct Delivery {
    pub bus: Bus,
    pub inbox_secret: Option<String>,
    pub vapid: Option<Vapid>,
    pub telegram: Option<Telegram>,
    pub http: reqwest::Client,
}

/// One alert for one user.
#[derive(Debug, Clone, PartialEq)]
pub struct Alert {
    pub user_id: String,
    pub kind: &'static str,
    pub title: String,
    pub body: String,
    /// A path on the web app ("/?market=7").
    pub url: String,
    pub market_id: Option<String>,
    pub dedup: String,
}

impl Delivery {
    /// Deliver an alert; false when its dedup key already landed.
    pub async fn send(&self, db: &Db, a: &Alert) -> anyhow::Result<bool> {
        let row = db
            .client()
            .query_opt(
                "INSERT INTO notifications (user_id, kind, title, body, url, market_id, dedup) VALUES ($1, $2, $3, $4, $5, $6, $7) \
                 ON CONFLICT (user_id, dedup) WHERE dedup IS NOT NULL DO NOTHING RETURNING id, extract(epoch from created_at)::int8",
                &[&a.user_id, &a.kind, &a.title, &a.body, &a.url, &a.market_id, &a.dedup],
            )
            .await?;
        let Some(row) = row else { return Ok(false) };
        let id: i64 = row.get(0);
        let at: i64 = row.get(1);
        let payload = json!({ "id": id.to_string(), "kind": a.kind, "title": a.title, "body": a.body, "url": a.url, "at": at });
        if let Some(secret) = &self.inbox_secret {
            self.bus
                .publish(Update {
                    channel: Channel::Inbox(inbox_token(secret, &a.user_id)),
                    seq: id as u64,
                    payload: payload.to_string(),
                })
                .await;
        }
        if let Some(vapid) = &self.vapid {
            self.push(db, vapid, a, &payload.to_string()).await?;
        }
        if let Some(tg) = &self.telegram {
            let chat = db
                .client()
                .query_opt(
                    "SELECT chat_id FROM telegram_links WHERE user_id = $1 AND chat_id IS NOT NULL",
                    &[&a.user_id],
                )
                .await?;
            if let Some(chat) = chat {
                if let Err(e) = tg
                    .send(chat.get(0), &format!("{}\n{}", a.title, a.body))
                    .await
                {
                    tracing::warn!(error = %e, "telegram alert failed");
                }
            }
        }
        Ok(true)
    }

    async fn push(&self, db: &Db, vapid: &Vapid, a: &Alert, payload: &str) -> anyhow::Result<()> {
        let subs = db
            .client()
            .query(
                "SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = $1",
                &[&a.user_id],
            )
            .await?;
        for s in subs {
            let endpoint: String = s.get(0);
            match push::send(
                &self.http,
                vapid,
                &endpoint,
                &s.get::<_, String>(1),
                &s.get::<_, String>(2),
                payload.as_bytes(),
            )
            .await
            {
                Ok(()) => {}
                Err(PushError::Gone) => {
                    db.client()
                        .execute(
                            "DELETE FROM push_subscriptions WHERE endpoint = $1",
                            &[&endpoint],
                        )
                        .await?;
                }
                Err(e) => tracing::warn!(error = %e, "web push failed"),
            }
        }
        Ok(())
    }
}
