//! The chain operations the keeper needs, behind a trait so the policy is tested
//! without a validator. The production RpcGateway talks JSON-RPC over reqwest (reads
//! via getAccountInfo/getProgramAccounts, submit via a locally signed transaction),
//! so it needs no heavy solana-client tree. MockGateway records submitted
//! instructions and serves canned account state for tests.
use std::str::FromStr;

use anchor_lang::solana_program::{instruction::Instruction, pubkey::Pubkey};
use async_trait::async_trait;
use base64::Engine as _;
use ed25519_dalek::Signer as _;
use solana_hash::Hash;
use solana_message::Message;

use super::accounts::{
    decode_config, decode_market, decode_proposal, ConfigState, DecodeError, MarketState,
    ProposalState,
};
use super::program::{config_pda, market_pda, program_id, proposal_pda};

/// Anchor account discriminator for `Market` (sha256("account:Market")[..8]); the
/// getProgramAccounts memcmp filter that selects every market account.
pub const MARKET_ACCOUNT_DISC: [u8; 8] = [219, 190, 213, 55, 0, 227, 198, 154];
/// Market.status: after the 8 byte discriminator and the u64 market_id.
const MARKET_STATUS_OFFSET: usize = 16;

/// One JSON-RPC request's whole budget. Without a limit a hung RPC answer blocks the
/// keeper, the publisher and the indexer that await it, for good. The largest reads
/// (getProgramAccounts over every market, getMultipleAccounts in chunks of 100)
/// answer in a few seconds; a failed call is retried on the loop's next pass.
const RPC_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(30);
/// Reaching the RPC host at all.
const RPC_CONNECT_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(10);

#[derive(Debug, thiserror::Error)]
pub enum GatewayError {
    #[error("rpc error: {0}")]
    Rpc(String),
    #[error("account not found: {0}")]
    NotFound(String),
    #[error(transparent)]
    Decode(#[from] DecodeError),
}

#[async_trait]
pub trait SolanaGateway: Send + Sync {
    /// The keeper key that signs open/resolve/void (config.keeper_authority).
    fn keeper_pubkey(&self) -> Pubkey;
    async fn get_config(&self) -> Result<ConfigState, GatewayError>;
    async fn get_market(&self, market_id: u64) -> Result<MarketState, GatewayError>;
    /// A market's proposal of `round` (spec 0017); None once it closed, or never made.
    async fn get_proposal(
        &self,
        market_id: u64,
        round: u32,
    ) -> Result<Option<ProposalState>, GatewayError>;
    async fn list_open_markets(&self) -> Result<Vec<MarketState>, GatewayError>;
    /// The open markets with the slot they were read at: the monotonic version of
    /// the odds channel (spec 0012 AC-3). The default carries no slot (version 0).
    async fn list_open_markets_at(&self) -> Result<(u64, Vec<MarketState>), GatewayError> {
        Ok((0, self.list_open_markets().await?))
    }
    /// Submit the instructions as one transaction, keeper as fee payer and signer.
    async fn submit(&self, ixs: Vec<Instruction>) -> Result<String, GatewayError>;
}

/// Test gateway: serves fixed state, records every submitted instruction batch.
pub struct MockGateway {
    keeper: Pubkey,
    config: ConfigState,
    markets: Vec<MarketState>,
    proposals: Vec<ProposalState>,
    pub submitted: std::sync::Mutex<Vec<Vec<Instruction>>>,
}

impl MockGateway {
    pub fn new(keeper: Pubkey, config: ConfigState, markets: Vec<MarketState>) -> Self {
        Self {
            keeper,
            config,
            markets,
            proposals: Vec::new(),
            submitted: std::sync::Mutex::new(Vec::new()),
        }
    }

    /// Serve these proposal accounts too.
    pub fn with_proposals(mut self, proposals: Vec<ProposalState>) -> Self {
        self.proposals = proposals;
        self
    }

    pub fn submitted_batches(&self) -> Vec<Vec<Instruction>> {
        self.submitted.lock().unwrap().clone()
    }
}

#[async_trait]
impl SolanaGateway for MockGateway {
    fn keeper_pubkey(&self) -> Pubkey {
        self.keeper
    }

    async fn get_config(&self) -> Result<ConfigState, GatewayError> {
        Ok(self.config.clone())
    }

    async fn get_market(&self, market_id: u64) -> Result<MarketState, GatewayError> {
        self.markets
            .iter()
            .find(|m| m.market_id == market_id)
            .cloned()
            .ok_or_else(|| GatewayError::NotFound(format!("market {market_id}")))
    }

    async fn get_proposal(
        &self,
        market_id: u64,
        round: u32,
    ) -> Result<Option<ProposalState>, GatewayError> {
        let market = market_pda(market_id);
        Ok(self
            .proposals
            .iter()
            .find(|p| p.market == market && p.round == round)
            .cloned())
    }

    async fn list_open_markets(&self) -> Result<Vec<MarketState>, GatewayError> {
        Ok(self
            .markets
            .iter()
            .filter(|m| m.status == 0)
            .cloned()
            .collect())
    }

    async fn submit(&self, ixs: Vec<Instruction>) -> Result<String, GatewayError> {
        self.submitted.lock().unwrap().push(ixs);
        Ok("mock-signature".to_string())
    }
}

// ---------------------------------------------------------------------------
// Production gateway: JSON-RPC over reqwest, transactions signed locally.
// ---------------------------------------------------------------------------

fn b64_decode(s: &str) -> Result<Vec<u8>, GatewayError> {
    base64::engine::general_purpose::STANDARD
        .decode(s)
        .map_err(|e| GatewayError::Rpc(e.to_string()))
}

/// A raw account read: address, lamports and the account bytes (with discriminator).
#[derive(Clone, Debug)]
pub struct RawAccount {
    pub pubkey: Pubkey,
    pub lamports: u64,
    pub data: Vec<u8>,
}

/// A confirmed transaction as the backlog drain needs it.
#[derive(Clone, Debug)]
pub struct TxLogs {
    pub slot: u64,
    pub block_time: Option<i64>,
    pub failed: bool,
    pub logs: Vec<String>,
}

pub struct RpcGateway {
    read_url: String,
    write_url: String,
    keeper: Pubkey,
    signing: ed25519_dalek::SigningKey,
    http: reqwest::Client,
    /// Where every sent signature is queued for the mirror (`mirror_backlog`): the logs
    /// subscription can miss a notification, the backlog drain never does.
    backlog: std::sync::OnceLock<std::sync::Weak<crate::db::Db>>,
}

impl RpcGateway {
    /// `secret_key` is the 64-byte Solana keypair (32-byte seed || 32-byte pubkey).
    pub fn new(
        read_url: String,
        write_url: String,
        secret_key: &[u8],
    ) -> Result<Self, GatewayError> {
        if secret_key.len() != 64 {
            return Err(GatewayError::Rpc(
                "keeper secret key must be 64 bytes".into(),
            ));
        }
        let seed: [u8; 32] = secret_key[..32].try_into().unwrap();
        let signing = ed25519_dalek::SigningKey::from_bytes(&seed);
        let keeper = Pubkey::new_from_array(signing.verifying_key().to_bytes());
        Ok(Self {
            read_url,
            write_url,
            keeper,
            signing,
            http: reqwest::Client::builder()
                .timeout(RPC_TIMEOUT)
                .connect_timeout(RPC_CONNECT_TIMEOUT)
                .build()
                .map_err(|e| GatewayError::Rpc(e.to_string()))?,
            backlog: std::sync::OnceLock::new(),
        })
    }

    /// Queue every signature this gateway sends for the mirror's backlog drain.
    pub fn mirror_into(&self, db: &std::sync::Arc<crate::db::Db>) {
        let _ = self.backlog.set(std::sync::Arc::downgrade(db));
    }

    async fn rpc(
        &self,
        url: &str,
        method: &str,
        params: serde_json::Value,
    ) -> Result<serde_json::Value, GatewayError> {
        let body =
            serde_json::json!({ "jsonrpc": "2.0", "id": 1, "method": method, "params": params });
        let resp = self
            .http
            .post(url)
            .json(&body)
            .send()
            .await
            // Never the URL: the RPC endpoint carries its API key in the query.
            .map_err(|e| GatewayError::Rpc(e.without_url().to_string()))?;
        let v: serde_json::Value = resp
            .json()
            .await
            .map_err(|e| GatewayError::Rpc(e.without_url().to_string()))?;
        if let Some(err) = v.get("error") {
            return Err(GatewayError::Rpc(err.to_string()));
        }
        Ok(v.get("result").cloned().unwrap_or(serde_json::Value::Null))
    }

    async fn account_data(&self, pubkey: &Pubkey) -> Result<Option<Vec<u8>>, GatewayError> {
        let res = self
            .rpc(&self.read_url, "getAccountInfo", serde_json::json!([pubkey.to_string(), { "encoding": "base64", "commitment": "confirmed" }]))
            .await?;
        let value = res.get("value").cloned().unwrap_or(serde_json::Value::Null);
        if value.is_null() {
            return Ok(None);
        }
        let b64 = value
            .get("data")
            .and_then(|d| d.get(0))
            .and_then(|s| s.as_str())
            .ok_or_else(|| GatewayError::Rpc("account data missing".into()))?;
        Ok(Some(b64_decode(b64)?))
    }

    // --- Indexer reads (spec 0016 chain mirror): slot stamped account snapshots,
    // session key lamports, and a confirmed transaction's logs for the backlog.

    /// Every program account with this Anchor discriminator, with the RPC context
    /// slot the read happened at (the snapshot slot the mirror stores).
    pub async fn program_accounts(
        &self,
        disc: [u8; 8],
    ) -> Result<(u64, Vec<RawAccount>), GatewayError> {
        self.program_accounts_where(disc, None).await
    }

    /// The program's accounts of one type, optionally only those with `byte` at `offset`.
    pub async fn program_accounts_where(
        &self,
        disc: [u8; 8],
        byte_at: Option<(usize, u8)>,
    ) -> Result<(u64, Vec<RawAccount>), GatewayError> {
        let mut filters = vec![
            serde_json::json!({ "memcmp": { "offset": 0, "bytes": bs58::encode(disc).into_string() } }),
        ];
        if let Some((offset, byte)) = byte_at {
            filters.push(serde_json::json!({ "memcmp": { "offset": offset, "bytes": bs58::encode([byte]).into_string() } }));
        }
        let res = self
            .rpc(
                &self.read_url,
                "getProgramAccounts",
                serde_json::json!([
                    program_id().to_string(),
                    { "encoding": "base64", "commitment": "confirmed", "withContext": true, "filters": filters }
                ]),
            )
            .await?;
        let slot = res
            .get("context")
            .and_then(|c| c.get("slot"))
            .and_then(|s| s.as_u64())
            .unwrap_or(0);
        let mut out = Vec::new();
        for item in res
            .get("value")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default()
        {
            let pubkey = item
                .get("pubkey")
                .and_then(|p| p.as_str())
                .and_then(|p| Pubkey::from_str(p).ok());
            let acc = item.get("account");
            let lamports = acc
                .and_then(|a| a.get("lamports"))
                .and_then(|l| l.as_u64())
                .unwrap_or(0);
            let b64 = acc
                .and_then(|a| a.get("data"))
                .and_then(|d| d.get(0))
                .and_then(|s| s.as_str());
            if let (Some(pubkey), Some(b64)) = (pubkey, b64) {
                out.push(RawAccount {
                    pubkey,
                    lamports,
                    data: b64_decode(b64)?,
                });
            }
        }
        Ok((slot, out))
    }

    /// One account's raw data with the context slot, or None when it does not exist.
    pub async fn account_at(
        &self,
        pubkey: &Pubkey,
    ) -> Result<Option<(u64, RawAccount)>, GatewayError> {
        let res = self
            .rpc(&self.read_url, "getAccountInfo", serde_json::json!([pubkey.to_string(), { "encoding": "base64", "commitment": "confirmed" }]))
            .await?;
        let slot = res
            .get("context")
            .and_then(|c| c.get("slot"))
            .and_then(|s| s.as_u64())
            .unwrap_or(0);
        let value = res.get("value").cloned().unwrap_or(serde_json::Value::Null);
        if value.is_null() {
            return Ok(None);
        }
        let lamports = value.get("lamports").and_then(|l| l.as_u64()).unwrap_or(0);
        let b64 = value
            .get("data")
            .and_then(|d| d.get(0))
            .and_then(|s| s.as_str())
            .ok_or_else(|| GatewayError::Rpc("account data missing".into()))?;
        Ok(Some((
            slot,
            RawAccount {
                pubkey: *pubkey,
                lamports,
                data: b64_decode(b64)?,
            },
        )))
    }

    /// Many markets in one read per 100 (None for a missing or closed account): the
    /// agent's pass reads every optimistic market at once instead of one call each,
    /// which kept the RPC under its rate limit (429s with 37 markets on 2026-09-25).
    pub async fn get_markets(&self, ids: &[u64]) -> Result<Vec<Option<MarketState>>, GatewayError> {
        let mut out = Vec::with_capacity(ids.len());
        for chunk in ids.chunks(100) {
            let keys: Vec<String> = chunk.iter().map(|id| market_pda(*id).to_string()).collect();
            let res = self
                .rpc(
                    &self.read_url,
                    "getMultipleAccounts",
                    serde_json::json!([keys, { "encoding": "base64", "commitment": "confirmed" }]),
                )
                .await?;
            for v in res
                .get("value")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default()
            {
                if v.is_null() {
                    out.push(None);
                    continue;
                }
                let b64 = v
                    .get("data")
                    .and_then(|d| d.get(0))
                    .and_then(|s| s.as_str())
                    .ok_or_else(|| GatewayError::Rpc("account data missing".into()))?;
                out.push(Some(decode_market(&b64_decode(b64)?)?));
            }
        }
        Ok(out)
    }

    /// The raw data of each key's account (None for a missing account).
    pub async fn accounts_of(&self, keys: &[Pubkey]) -> Result<Vec<Option<Vec<u8>>>, GatewayError> {
        let mut out = Vec::with_capacity(keys.len());
        for chunk in keys.chunks(100) {
            let ids: Vec<String> = chunk.iter().map(|k| k.to_string()).collect();
            let res = self
                .rpc(
                    &self.read_url,
                    "getMultipleAccounts",
                    serde_json::json!([ids, { "encoding": "base64", "commitment": "confirmed" }]),
                )
                .await?;
            for v in res
                .get("value")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default()
            {
                match v
                    .get("data")
                    .and_then(|d| d.get(0))
                    .and_then(|s| s.as_str())
                {
                    Some(b64) if !v.is_null() => out.push(Some(b64_decode(b64)?)),
                    _ => out.push(None),
                }
            }
        }
        Ok(out)
    }

    /// Lamport balances for up to 100 keys (None for a missing account).
    pub async fn lamports_of(&self, keys: &[Pubkey]) -> Result<Vec<Option<u64>>, GatewayError> {
        let mut out = Vec::with_capacity(keys.len());
        for chunk in keys.chunks(100) {
            let ids: Vec<String> = chunk.iter().map(|k| k.to_string()).collect();
            let res = self
                .rpc(&self.read_url, "getMultipleAccounts", serde_json::json!([ids, { "encoding": "base64", "commitment": "confirmed", "dataSlice": { "offset": 0, "length": 0 } }]))
                .await?;
            for v in res
                .get("value")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default()
            {
                out.push(v.get("lamports").and_then(|l| l.as_u64()));
            }
        }
        Ok(out)
    }

    /// A confirmed transaction's slot, block time and log lines; None when it is
    /// not (yet) known to the RPC. `err` is set when the transaction failed.
    /// The program's signatures newest first, from `before` back (one page of `limit`):
    /// (signature, slot, failed).
    pub async fn signatures_for_address(
        &self,
        address: &Pubkey,
        before: Option<&str>,
        limit: usize,
    ) -> Result<Vec<(String, u64, bool)>, GatewayError> {
        let mut opts = serde_json::json!({ "limit": limit, "commitment": "confirmed" });
        if let Some(b) = before {
            opts["before"] = serde_json::json!(b);
        }
        let res = self
            .rpc(
                &self.read_url,
                "getSignaturesForAddress",
                serde_json::json!([address.to_string(), opts]),
            )
            .await?;
        Ok(res
            .as_array()
            .map(|a| {
                a.iter()
                    .filter_map(|x| {
                        Some((
                            x.get("signature")?.as_str()?.to_string(),
                            x.get("slot")?.as_u64()?,
                            x.get("err").is_some_and(|e| !e.is_null()),
                        ))
                    })
                    .collect()
            })
            .unwrap_or_default())
    }

    pub async fn transaction_logs(&self, signature: &str) -> Result<Option<TxLogs>, GatewayError> {
        let res = self
            .rpc(
                &self.read_url,
                "getTransaction",
                serde_json::json!([signature, { "encoding": "json", "commitment": "confirmed", "maxSupportedTransactionVersion": 0 }]),
            )
            .await?;
        if res.is_null() {
            return Ok(None);
        }
        let meta = res.get("meta").cloned().unwrap_or(serde_json::Value::Null);
        let logs = meta
            .get("logMessages")
            .and_then(|l| l.as_array())
            .map(|a| {
                a.iter()
                    .filter_map(|s| s.as_str().map(String::from))
                    .collect()
            })
            .unwrap_or_default();
        Ok(Some(TxLogs {
            slot: res.get("slot").and_then(|s| s.as_u64()).unwrap_or(0),
            block_time: res.get("blockTime").and_then(|b| b.as_i64()),
            failed: meta.get("err").map(|e| !e.is_null()).unwrap_or(false),
            logs,
        }))
    }

    /// A token account's balance in base units (the seed reserve for the draft gate);
    /// None when the account does not exist.
    pub async fn token_balance(&self, account: &Pubkey) -> Result<Option<u64>, GatewayError> {
        let res = self
            .rpc(
                &self.read_url,
                "getTokenAccountBalance",
                serde_json::json!([account.to_string(), { "commitment": "confirmed" }]),
            )
            .await;
        let res = match res {
            Ok(r) => r,
            // The RPC answers a missing account with an error, not a null value.
            Err(GatewayError::Rpc(e))
                if e.contains("could not find account") || e.contains("-32602") =>
            {
                return Ok(None)
            }
            Err(e) => return Err(e),
        };
        Ok(res
            .get("value")
            .and_then(|v| v.get("amount"))
            .and_then(|a| a.as_str())
            .and_then(|a| a.parse().ok()))
    }

    async fn latest_blockhash(&self) -> Result<Hash, GatewayError> {
        let res = self
            .rpc(
                &self.write_url,
                "getLatestBlockhash",
                serde_json::json!([{ "commitment": "confirmed" }]),
            )
            .await?;
        let s = res
            .get("value")
            .and_then(|v| v.get("blockhash"))
            .and_then(|b| b.as_str())
            .ok_or_else(|| GatewayError::Rpc("no blockhash".into()))?;
        Hash::from_str(s).map_err(|e| GatewayError::Rpc(e.to_string()))
    }
}

#[async_trait]
impl SolanaGateway for RpcGateway {
    fn keeper_pubkey(&self) -> Pubkey {
        self.keeper
    }

    async fn get_config(&self) -> Result<ConfigState, GatewayError> {
        let data = self
            .account_data(&config_pda())
            .await?
            .ok_or_else(|| GatewayError::NotFound("config".into()))?;
        Ok(decode_config(&data)?)
    }

    async fn get_market(&self, market_id: u64) -> Result<MarketState, GatewayError> {
        let data = self
            .account_data(&market_pda(market_id))
            .await?
            .ok_or_else(|| GatewayError::NotFound(format!("market {market_id}")))?;
        Ok(decode_market(&data)?)
    }

    async fn get_proposal(
        &self,
        market_id: u64,
        round: u32,
    ) -> Result<Option<ProposalState>, GatewayError> {
        match self
            .account_data(&proposal_pda(&market_pda(market_id), round))
            .await?
        {
            Some(data) => Ok(Some(decode_proposal(&data)?)),
            None => Ok(None),
        }
    }

    async fn list_open_markets(&self) -> Result<Vec<MarketState>, GatewayError> {
        let disc = bs58::encode(MARKET_ACCOUNT_DISC).into_string();
        let res = self
            .rpc(
                &self.read_url,
                "getProgramAccounts",
                serde_json::json!([
                    program_id().to_string(),
                    { "encoding": "base64", "commitment": "confirmed", "filters": [ { "memcmp": { "offset": 0, "bytes": disc } } ] }
                ]),
            )
            .await?;
        let mut out = Vec::new();
        for item in res.as_array().cloned().unwrap_or_default() {
            let b64 = item
                .get("account")
                .and_then(|a| a.get("data"))
                .and_then(|d| d.get(0))
                .and_then(|s| s.as_str());
            if let Some(b64) = b64 {
                if let Ok(m) = decode_market(&b64_decode(b64)?) {
                    if m.status == 0 {
                        out.push(m); // MARKET_OPEN
                    }
                }
            }
        }
        Ok(out)
    }

    async fn list_open_markets_at(&self) -> Result<(u64, Vec<MarketState>), GatewayError> {
        // Only open markets come back: Market.status sits right after the discriminator
        // and market_id (offset 16), so settled markets never cost this 5 s poll.
        let (slot, accounts) = self
            .program_accounts_where(MARKET_ACCOUNT_DISC, Some((MARKET_STATUS_OFFSET, 0)))
            .await?;
        let mut out = Vec::new();
        for acc in accounts {
            if let Ok(m) = decode_market(&acc.data) {
                if m.status == 0 {
                    out.push(m); // MARKET_OPEN
                }
            }
        }
        Ok((slot, out))
    }

    async fn submit(&self, ixs: Vec<Instruction>) -> Result<String, GatewayError> {
        let blockhash = self.latest_blockhash().await?;
        let mut msg = Message::new(&ixs, Some(&self.keeper));
        msg.recent_blockhash = blockhash;
        let msg_bytes = msg.serialize();
        let sig = self.signing.sign(&msg_bytes);
        // Wire transaction: compact-array of signatures (one), then the message.
        let mut tx = Vec::with_capacity(1 + 64 + msg_bytes.len());
        tx.push(1u8);
        tx.extend_from_slice(&sig.to_bytes());
        tx.extend_from_slice(&msg_bytes);
        let b64 = base64::engine::general_purpose::STANDARD.encode(&tx);
        let res = self
            .rpc(
                &self.write_url,
                "sendTransaction",
                serde_json::json!([b64, { "encoding": "base64", "skipPreflight": false, "preflightCommitment": "confirmed" }]),
            )
            .await?;
        let sig = res.as_str().map(|s| s.to_string()).ok_or_else(|| {
            GatewayError::Rpc(format!("unexpected sendTransaction result: {res}"))
        })?;
        if let Some(db) = self.backlog.get().and_then(std::sync::Weak::upgrade) {
            if let Err(e) = db
                .client()
                .execute("INSERT INTO mirror_backlog (tx_sig, kind) VALUES ($1, 'engine') ON CONFLICT (tx_sig) DO NOTHING", &[&sig])
                .await
            {
                tracing::warn!(sig, error = %e, "mirror backlog: could not queue the signature");
            }
        }
        Ok(sig)
    }
}

#[cfg(test)]
mod rpc_tests {
    use super::*;

    #[test]
    fn keeper_pubkey_derives_from_the_secret_key() {
        // 64-byte Solana key = 32 seed || 32 pubkey; the derived pubkey must equal the tail.
        let seed = [7u8; 32];
        let signing = ed25519_dalek::SigningKey::from_bytes(&seed);
        let mut secret = [0u8; 64];
        secret[..32].copy_from_slice(&seed);
        secret[32..].copy_from_slice(&signing.verifying_key().to_bytes());
        let gw = RpcGateway::new("http://r".into(), "http://w".into(), &secret).unwrap();
        assert_eq!(
            gw.keeper_pubkey().to_bytes(),
            signing.verifying_key().to_bytes()
        );
    }

    #[test]
    fn rejects_a_wrong_length_key() {
        assert!(RpcGateway::new("http://r".into(), "http://w".into(), &[0u8; 10]).is_err());
    }

    /// An RPC host that accepts the connection and never answers: the call must end
    /// with an error at the request timeout, not hang the loop that awaits it.
    #[tokio::test(start_paused = true)]
    async fn a_silent_rpc_host_times_out_instead_of_hanging() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move {
            let mut held = Vec::new();
            while let Ok((sock, _)) = listener.accept().await {
                held.push(sock); // read nothing, answer nothing
            }
        });
        let mut secret = [0u8; 64];
        let seed = [9u8; 32];
        secret[..32].copy_from_slice(&seed);
        secret[32..].copy_from_slice(
            &ed25519_dalek::SigningKey::from_bytes(&seed)
                .verifying_key()
                .to_bytes(),
        );
        let gw = RpcGateway::new(url.clone(), url, &secret).unwrap();
        let started = tokio::time::Instant::now();
        // The outer limit turns a missing client timeout into a failure, not a hang.
        let res = tokio::time::timeout(RPC_TIMEOUT * 2, gw.get_config())
            .await
            .expect("the RPC call hung past twice its timeout");
        assert!(res.is_err(), "a silent host must fail the call");
        assert!(
            started.elapsed() <= RPC_TIMEOUT + std::time::Duration::from_secs(1),
            "ended after {:?}",
            started.elapsed()
        );
    }
}
