//! Web push (spec 0019 AC-23): a notification is encrypted for the browser's
//! subscription (RFC 8291, aes128gcm, one record) and sent with a VAPID token
//! (RFC 8292, ES256). The encryption is pure and checked byte for byte against the
//! RFC's own example; the keys come from VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY.
use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes128Gcm, Nonce};
use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64;
use base64::Engine;
use hkdf::Hkdf;
use p256::ecdsa::signature::Signer;
use p256::ecdsa::{Signature, SigningKey};
use p256::elliptic_curve::sec1::ToEncodedPoint;
use p256::{PublicKey, SecretKey};
use sha2::Sha256;

/// The record size written into the header (one record carries the whole payload).
const RS: u32 = 4096;

#[derive(Debug, thiserror::Error)]
pub enum PushError {
    #[error("bad key: {0}")]
    Key(String),
    #[error("encryption failed")]
    Encrypt,
    #[error("push service answered {0}")]
    Http(String),
    /// 404 or 410: the subscription is gone and should be deleted.
    #[error("the subscription expired")]
    Gone,
}

fn hkdf(salt: &[u8], ikm: &[u8], info: &[u8], len: usize) -> Vec<u8> {
    let mut out = vec![0u8; len];
    Hkdf::<Sha256>::new(Some(salt), ikm)
        .expand(info, &mut out)
        .expect("a valid length");
    out
}

/// The aes128gcm body for `payload` to a subscription (`ua_public` is the browser's
/// p256dh key, uncompressed; `auth` its 16 byte secret), with the sender's ephemeral
/// key and salt given (random in `send`, fixed in the tests).
pub fn encrypt(
    payload: &[u8],
    ua_public: &[u8],
    auth: &[u8],
    as_secret: &SecretKey,
    salt: &[u8; 16],
) -> Result<Vec<u8>, PushError> {
    let ua = PublicKey::from_sec1_bytes(ua_public).map_err(|e| PushError::Key(e.to_string()))?;
    let as_public = as_secret.public_key().to_encoded_point(false);
    let shared = p256::ecdh::diffie_hellman(as_secret.to_nonzero_scalar(), ua.as_affine());
    let mut key_info = b"WebPush: info\0".to_vec();
    key_info.extend_from_slice(ua_public);
    key_info.extend_from_slice(as_public.as_bytes());
    let ikm = hkdf(auth, shared.raw_secret_bytes(), &key_info, 32);
    let cek = hkdf(salt, &ikm, b"Content-Encoding: aes128gcm\0", 16);
    let nonce = hkdf(salt, &ikm, b"Content-Encoding: nonce\0", 12);
    let mut plain = payload.to_vec();
    plain.push(2); // the last (and only) record's delimiter
    let cipher = Aes128Gcm::new_from_slice(&cek).map_err(|_| PushError::Encrypt)?;
    let sealed = cipher
        .encrypt(Nonce::from_slice(&nonce), plain.as_slice())
        .map_err(|_| PushError::Encrypt)?;
    let mut body = salt.to_vec();
    body.extend_from_slice(&RS.to_be_bytes());
    body.push(as_public.as_bytes().len() as u8);
    body.extend_from_slice(as_public.as_bytes());
    body.extend_from_slice(&sealed);
    Ok(body)
}

/// The VAPID keys: the private scalar signs, the public point goes in the header.
#[derive(Clone)]
pub struct Vapid {
    key: SigningKey,
    public_b64: String,
    subject: String,
}

impl Vapid {
    /// From base64url keys: the 32 byte private scalar and the 65 byte public point.
    pub fn new(private_b64: &str, public_b64: &str, subject: &str) -> Result<Self, PushError> {
        let raw = B64
            .decode(private_b64.trim())
            .map_err(|e| PushError::Key(e.to_string()))?;
        let key = SigningKey::from_slice(&raw).map_err(|e| PushError::Key(e.to_string()))?;
        let derived = B64.encode(key.verifying_key().to_encoded_point(false).as_bytes());
        if derived != public_b64.trim() {
            return Err(PushError::Key(
                "the public key does not match the private key".into(),
            ));
        }
        Ok(Self {
            key,
            public_b64: derived,
            subject: subject.to_string(),
        })
    }

    pub fn public_b64(&self) -> &str {
        &self.public_b64
    }

    /// The `Authorization` header for a push service origin, valid 12 hours.
    pub fn authorization(&self, endpoint: &str, now: i64) -> Result<String, PushError> {
        let origin = url::Url::parse(endpoint)
            .map_err(|e| PushError::Key(e.to_string()))?
            .origin()
            .ascii_serialization();
        let header = B64.encode(br#"{"typ":"JWT","alg":"ES256"}"#);
        let claims = B64.encode(
            serde_json::json!({ "aud": origin, "exp": now + 12 * 3_600, "sub": self.subject })
                .to_string(),
        );
        let signing_input = format!("{header}.{claims}");
        let sig: Signature = self.key.sign(signing_input.as_bytes());
        Ok(format!(
            "vapid t={signing_input}.{}, k={}",
            B64.encode(sig.to_bytes()),
            self.public_b64
        ))
    }
}

/// Send one notification to a subscription.
pub async fn send(
    http: &reqwest::Client,
    vapid: &Vapid,
    endpoint: &str,
    p256dh: &str,
    auth: &str,
    payload: &[u8],
) -> Result<(), PushError> {
    let ua = B64
        .decode(p256dh.trim())
        .map_err(|e| PushError::Key(e.to_string()))?;
    let auth = B64
        .decode(auth.trim())
        .map_err(|e| PushError::Key(e.to_string()))?;
    let as_secret = SecretKey::random(&mut rand_core::OsRng);
    let mut salt = [0u8; 16];
    rand_core::RngCore::fill_bytes(&mut rand_core::OsRng, &mut salt);
    let body = encrypt(payload, &ua, &auth, &as_secret, &salt)?;
    let resp = http
        .post(endpoint)
        .header("Content-Encoding", "aes128gcm")
        .header("Content-Type", "application/octet-stream")
        .header("TTL", "86400")
        .header(
            "Authorization",
            vapid.authorization(endpoint, chrono::Utc::now().timestamp())?,
        )
        .body(body)
        .send()
        .await
        .map_err(|e| PushError::Http(e.without_url().to_string()))?;
    match resp.status().as_u16() {
        200..=299 => Ok(()),
        404 | 410 => Err(PushError::Gone),
        s => Err(PushError::Http(s.to_string())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use p256::ecdsa::signature::Verifier;
    use p256::ecdsa::VerifyingKey;

    fn d(s: &str) -> Vec<u8> {
        B64.decode(s).unwrap()
    }

    /// RFC 8291 Appendix A, byte for byte.
    #[test]
    fn encrypts_the_rfc_8291_example() {
        let as_secret =
            SecretKey::from_slice(&d("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw")).unwrap();
        let ua_public = d("BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4");
        let auth = d("BTBZMqHH6r4Tts7J_aSIgg");
        let salt: [u8; 16] = d("DGv6ra1nlYgDCS1FRnbzlw").try_into().unwrap();
        let body = encrypt(
            b"When I grow up, I want to be a watermelon",
            &ua_public,
            &auth,
            &as_secret,
            &salt,
        )
        .unwrap();
        assert_eq!(
            B64.encode(body),
            "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN"
        );
    }

    #[test]
    fn the_vapid_token_verifies_with_the_public_key() {
        let secret = SecretKey::random(&mut rand_core::OsRng);
        let private = B64.encode(secret.to_bytes());
        let public = B64.encode(secret.public_key().to_encoded_point(false).as_bytes());
        let v = Vapid::new(&private, &public, "mailto:ops@godseyeview.app").unwrap();
        let h = v
            .authorization("https://fcm.googleapis.com/fcm/send/abc", 1_790_000_000)
            .unwrap();
        let token = h
            .strip_prefix("vapid t=")
            .unwrap()
            .split(", k=")
            .next()
            .unwrap();
        let (input, sig) = token.rsplit_once('.').unwrap();
        let claims: serde_json::Value =
            serde_json::from_slice(&d(input.split('.').nth(1).unwrap())).unwrap();
        assert_eq!(claims["aud"], "https://fcm.googleapis.com");
        assert_eq!(claims["exp"], 1_790_000_000 + 43_200);
        let key = VerifyingKey::from_sec1_bytes(&d(&public)).unwrap();
        let sig = Signature::from_slice(&d(sig)).unwrap();
        assert!(key.verify(input.as_bytes(), &sig).is_ok());
        // A public key that is not the private key's is refused.
        let other = B64.encode(
            SecretKey::random(&mut rand_core::OsRng)
                .public_key()
                .to_encoded_point(false)
                .as_bytes(),
        );
        assert!(Vapid::new(&private, &other, "mailto:x").is_err());
    }
}
