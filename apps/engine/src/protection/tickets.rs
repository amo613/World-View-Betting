//! Socket tickets (spec 0020 AC-21, the realtime child): the web mints
//! `base64url(payload).base64url(HMAC-SHA256(payload, SOCKET_TICKET_SECRET))` from a
//! verified Privy session, with the payload `{"sub", "wallets", "exp"}`; the engine
//! checks the signature (current and next secret during a rotation) and the expiry.
//! The same test vector runs in `apps/web/features/realtime/ticket.test.ts`.
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use hmac::{Hmac, Mac};
use serde::Deserialize;
use sha2::Sha256;

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct Ticket {
    /// The Privy user id.
    pub sub: String,
    /// The user's wallet addresses.
    pub wallets: Vec<String>,
    /// Unix seconds.
    pub exp: i64,
}

/// The ticket's claims when one of `secrets` signed it and it has not expired.
pub fn verify(ticket: &str, secrets: &[String], now_s: i64) -> Option<Ticket> {
    let (payload_b64, sig_b64) = ticket.split_once('.')?;
    let payload = URL_SAFE_NO_PAD.decode(payload_b64).ok()?;
    let sig = URL_SAFE_NO_PAD.decode(sig_b64).ok()?;
    let signed = secrets.iter().any(|s| {
        let Ok(mut mac) = Hmac::<Sha256>::new_from_slice(s.as_bytes()) else {
            return false;
        };
        mac.update(&payload);
        mac.verify_slice(&sig).is_ok() // constant time
    });
    if !signed {
        return None;
    }
    let t: Ticket = serde_json::from_slice(&payload).ok()?;
    (t.exp > now_s).then_some(t)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Minted by the web's `signTicket` for this payload and secret.
    const VECTOR: &str = "eyJzdWIiOiJkaWQ6cHJpdnk6YWJjIiwid2FsbGV0cyI6WyJBNXU4elhva0RITGlWN0R4RWhaQVhaSlVQektwWk5GaTNVdzJrRktYRzNCWiJdLCJleHAiOjE3OTAwMDA2MDB9.lQJ9C7Prw4Ro7izTT0QqYaCttXaabW-5yPpWAkzU0ag";

    fn secrets(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn accepts_the_webs_ticket_until_it_expires() {
        let t = verify(VECTOR, &secrets(&["test-ticket-secret"]), 1_790_000_000).unwrap();
        assert_eq!(t.sub, "did:privy:abc");
        assert_eq!(t.wallets, ["A5u8zXokDHLiV7DxEhZAXZJUPzKpZNFi3Uw2kFKXG3BZ"]);
        assert_eq!(t.exp, 1_790_000_600);
        assert_eq!(
            verify(VECTOR, &secrets(&["test-ticket-secret"]), 1_790_000_600),
            None
        );
    }

    #[test]
    fn accepts_the_next_secret_during_a_rotation() {
        let s = secrets(&["new-secret", "test-ticket-secret"]);
        assert!(verify(VECTOR, &s, 1_790_000_000).is_some());
    }

    #[test]
    fn refuses_forged_or_broken_tickets() {
        let s = secrets(&["test-ticket-secret"]);
        assert_eq!(verify(VECTOR, &secrets(&["other"]), 1_790_000_000), None);
        assert_eq!(verify(VECTOR, &[], 1_790_000_000), None);
        // Another payload under the old signature.
        let (_, sig) = VECTOR.split_once('.').unwrap();
        let forged = format!(
            "{}.{sig}",
            URL_SAFE_NO_PAD.encode(br#"{"sub":"did:privy:evil","wallets":[],"exp":1790000600}"#)
        );
        assert_eq!(verify(&forged, &s, 1_790_000_000), None);
        assert_eq!(verify("no-dot", &s, 1_790_000_000), None);
        assert_eq!(verify("!!.??", &s, 1_790_000_000), None);
    }
}
