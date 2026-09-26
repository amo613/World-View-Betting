//! Telegram delivery (spec 0019 AC-23), on only when TELEGRAM_BOT_TOKEN is set: a
//! user links the bot by sending it `/start <code>` (the code the web hands out),
//! the engine's long poll of getUpdates stores the chat, and alerts go out with
//! sendMessage. The update parser is pure and tested.
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};

use crate::db::Db;

const API: &str = "https://api.telegram.org/bot";

/// `(update id, chat id, code)` of every `/start <code>` message in a getUpdates answer.
pub fn start_codes(body: &str) -> Vec<(i64, i64, String)> {
    let Ok(v) = serde_json::from_str::<Value>(body) else {
        return Vec::new();
    };
    v.get("result")
        .and_then(Value::as_array)
        .map(|list| {
            list.iter()
                .filter_map(|u| {
                    let id = u.get("update_id")?.as_i64()?;
                    let chat = u.pointer("/message/chat/id")?.as_i64()?;
                    let text = u.pointer("/message/text")?.as_str()?;
                    let code = text.strip_prefix("/start ")?.trim();
                    (code.len() >= 6 && code.chars().all(|c| c.is_ascii_alphanumeric()))
                        .then(|| (id, chat, code.to_string()))
                })
                .collect()
        })
        .unwrap_or_default()
}

/// The highest update id seen, so the next poll starts after it.
pub fn last_update(body: &str) -> Option<i64> {
    serde_json::from_str::<Value>(body)
        .ok()?
        .get("result")?
        .as_array()?
        .iter()
        .filter_map(|u| u.get("update_id")?.as_i64())
        .max()
}

#[derive(Clone)]
pub struct Telegram {
    token: String,
    http: reqwest::Client,
}

impl Telegram {
    pub fn new(token: String) -> Self {
        Self {
            token,
            http: reqwest::Client::builder()
                .timeout(Duration::from_secs(40))
                .build()
                .expect("reqwest client"),
        }
    }

    pub async fn send(&self, chat_id: i64, text: &str) -> Result<(), String> {
        let resp = self
            .http
            .post(format!("{API}{}/sendMessage", self.token))
            .json(&json!({ "chat_id": chat_id, "text": text, "disable_web_page_preview": true }))
            .send()
            .await
            .map_err(|e| e.without_url().to_string())?;
        resp.status()
            .is_success()
            .then_some(())
            .ok_or_else(|| format!("telegram answered {}", resp.status()))
    }

    /// Long poll the bot's updates and link the chats that sent a valid code.
    pub async fn run_links(self, db: Arc<Db>) {
        let mut offset = 0i64;
        loop {
            let url = format!("{API}{}/getUpdates?timeout=30&offset={offset}", self.token);
            let body = match self.http.get(&url).send().await {
                Ok(r) => r.text().await.unwrap_or_default(),
                Err(e) => {
                    tracing::warn!(error = %e.without_url(), "telegram getUpdates failed");
                    tokio::time::sleep(Duration::from_secs(30)).await;
                    continue;
                }
            };
            for (_, chat, code) in start_codes(&body) {
                let linked = db
                    .client()
                    .execute(
                        "UPDATE telegram_links SET chat_id = $2, linked_at = now(), code = NULL, code_expires_at = NULL \
                         WHERE code = $1 AND code_expires_at > now()",
                        &[&code, &chat],
                    )
                    .await
                    .unwrap_or(0);
                let reply = if linked > 0 {
                    "Linked: God's Eye View alerts will arrive here."
                } else {
                    "That code is unknown or expired. Get a new one in your account."
                };
                let _ = self.send(chat, reply).await;
            }
            if let Some(last) = last_update(&body) {
                offset = last + 1;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_start_codes_and_the_offset() {
        let body = r#"{"ok":true,"result":[
          {"update_id":10,"message":{"chat":{"id":555},"text":"/start AB12CD34"}},
          {"update_id":11,"message":{"chat":{"id":556},"text":"hello"}},
          {"update_id":12,"message":{"chat":{"id":557},"text":"/start x"}},
          {"update_id":13,"message":{"chat":{"id":558},"text":"/start ab12;drop"}}
        ]}"#;
        assert_eq!(start_codes(body), vec![(10, 555, "AB12CD34".to_string())]);
        assert_eq!(last_update(body), Some(13));
        assert!(start_codes("nope").is_empty());
    }
}
