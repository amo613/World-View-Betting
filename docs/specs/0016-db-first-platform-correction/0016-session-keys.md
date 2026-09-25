# 0016 child: session keys (24 hours of popup free trading, no cap)

## Summary

One wallet approval creates a session: a keypair generated in the browser is registered on chain as allowed to buy and sell for the user for 24 hours (up to the program's 7 day maximum), with no spend cap. While the session is active, trades are signed locally by that key and sent with no wallet popup. The account panel starts and ends sessions; the status bar shows the remaining time and the amount spent. Rent for positions opened through a session belongs to the owner. This completes spec 0004 AC-14 and mirrors TikTok Battle Bet's flow. Owns umbrella AC-11, AC-12, AC-13.

## Requirements

- **AC-11**, **AC-12**, **AC-13** as written in the umbrella `index.md`.
- **AC-11a**: the on chain `max_spend_usd` for a session is `i64::MAX` (9,223,372,036,854,775,807; the program requires a positive cap and adds spend with `saturating_add`, so no overflow is possible). The UI shows no cap. The trade path never rejects on the cap.
- **AC-11b**: one active session per owner. The create transaction bundles the revoke of the previous session key (if the browser holds one) before the new create; `revoke_session` is the only instruction that calls the SPL `revoke`; every create re approves the delegate with `u64::MAX`.
- **AC-12a**: a session key is funded with 0.02 SOL on creation (enough for about seven new positions plus fees at the current rent); revoke sweeps the remaining lamports back to the owner; when the mirrored `sessions.sol_lamports` falls under 0.005 SOL the UI shows a "top up" notice and the next trade falls back to the wallet popup.
- **AC-12b**: when a session key signs `buy` or `sell` and a `Position` account is created, the program sets `Position.rent_payer` to the session's owner, so the rent returns to the user on `claim`, never to a revoked key.

## Feature design

**On chain** (small change): `Session` PDA `[b"session", owner, session_key]` with `expires_ts`, `max_spend_usd`, `spent_usd`; `create_session(expires_ts, max_spend_usd)` requires `expires_ts <= now + 7 days` and `max_spend_usd > 0`; `revoke_session` closes to owner; buy and sell accept `authority = session_key` with the SPL delegate on the owner's ATA to the session PDA. Changes: `spent_usd = spent_usd.saturating_add(spend)`; `Position.rent_payer = session.owner` whenever the authority is a session (the owner is read from the session account).

**Browser key** (`apps/web/features/account/session-key.ts`, ported from TikTok Battle Bet `lib/session-key.ts`): `createSessionKey(address)`, `loadSessionKey(address)` (drops expired), `clearSessionKey(address)`; stored in `localStorage` under `gev.session.<address>` as base64 secret plus `expiresTs` and `sessionPubkey`; a file comment marks the pre mainnet upgrade (non extractable WebCrypto key or passkey bound).

**Transactions** (`apps/web/lib/tx.ts`):
- `buildCreateSession(owner, sessionKey, expiresTs, previousSessionKey?)`: if a previous key is given, `revoke_session(previous)` plus the sweep of its lamports; then idempotent owner ATA, `create_session(expiresTs, i64::MAX)`, SPL `approve(ownerAta, sessionPda, u64::MAX)`, `SystemProgram.transfer(owner → sessionKey, 0.02 SOL)`. Owner signs once (the one popup); the previous session key co signs locally for its sweep.
- `buildRevokeSession(owner, sessionKey)`: `revoke_session`, SPL `revoke(ownerAta)`, sweep of the session key's lamports to the owner; owner signs, the session key co signs locally.
- Buy and sell: when a valid local key exists, the build body carries `sessionPubkey`; the server sets `authority = sessionPda`, fee payer `= sessionKey`; the response says `signer: "session"`; the client partial signs with the local key and posts to execute; no Privy call. The execute route ingests the `Traded` event with the session authority and adds `amount` to `sessions.spent_e6`.

**Mirror rows**: `sessions` (session_pubkey, wallet_pubkey, expires_ts, max_spend_e6, spent_e6, sol_lamports, revoked_at, created_tx_sig, slot). The submit path writes on create and revoke and increments `spent_e6` per session trade; the indexer sweep refreshes `spent_e6` and `sol_lamports` from the chain every 5 minutes.

**UI**:
- Account panel section "Trading session": state `none` → button "Allow trading for 24 hours" with a duration select (24 h default, 3 d, 7 d); state `active` → session public key (short), "expires in", "spent", "SOL for fees", "End session"; state `expired` → notice and the start button; low SOL → the top up notice.
- Trade ticket: a line "popup free until HH:MM" when a session is active; on fallback (expired, revoked, low SOL) a one line notice explaining why the wallet popup appeared.
- Status bar: "session 23h 12m · spent 41.20" from `/api/session`, or "no session".

**API surface**:

| Endpoint | Method | Key inputs | Key outputs | Auth | Key errors |
|---|---|---|---|---|---|
| `/api/tx/build` | POST | `kind: create_session`, `sessionPubkey`, `expiresTs`, `previousSessionPubkey?`; `kind: revoke_session`, `sessionPubkey`; `kind: buy | sell` with optional `sessionPubkey` | unsigned tx, `signer: owner | session` | Privy | 400 expiresTs beyond 7 days, 403 |
| `/api/tx/execute` | POST | signed tx | signature; writes `sessions` | Privy | 409 |
| `/api/session` | GET | `wallet` | the active session row or null | public read | 400 |

**Value sourcing**:
| Action | Value | Source |
|---|---|---|
| Expires in | `expires_ts - now` | `sessions.expires_ts` (and the local key's `expiresTs` before the row lands) |
| Spent | `spent_e6` | `sessions.spent_e6` (submit path per session trade; indexer sweep as truth) |
| SOL for fees, top up notice | `sol_lamports` | `sessions.sol_lamports` from the indexer sweep (at most 5 minutes stale) |
| Fallback reason | expired, revoked, low SOL | local key state, `sessions.revoked_at`, `sessions.sol_lamports` |
| Max spend shown | none | decided here: the UI never shows a cap |
| Rent recipient on claim | the owner | `Position.rent_payer` set by the program (AC-12b) |

**Key invariants**:
- A session key can only sign `buy` and `sell` (program scope); create, revoke, claim, deposit and withdraw stay owner signed.
- The self trade and creator checks use the beneficial owner (spec 0011 AC-15), never the session key.
- One active session per owner, enforced by the create transaction bundling the previous revoke; the delegate is re approved on every create.
- `spent_usd` never overflows (saturating add).

**Security model**: the key lives in the user's browser storage; anyone with that storage can trade the owner's tUSDC for the session's lifetime (no cap by the engineer's decision). Devnet holds no real money. The UI child's security headers (strict content security policy, feed text rendered as text, `noopener` links) are the zero cost mitigations. Before mainnet: non extractable key storage and a cap option (umbrella Follow-up).

**Critical test scenarios**:
- LiteSVM: session with `max_spend = i64::MAX` buys repeatedly without `SessionSpendExceeded`; `spent_usd` never overflows; expired session fails `SessionExpired`; revoke closes and sweeps, verifies **AC-11**, **AC-11a**, **AC-12**.
- LiteSVM: a session buy that creates a `Position` sets `rent_payer` to the owner; `claim` returns the rent to the owner, verifies **AC-12b**.
- LiteSVM: creating a second session in one transaction with the first's revoke leaves exactly one session and a fresh delegate, verifies **AC-11b**.
- Web: create session once (one popup), then two buys with zero Privy calls (mocked provider asserts no `signTransaction`), verifies **AC-12**.
- Status bar shows remaining time and spent after a session trade, verifies **AC-13**.
- Low SOL (mirrored `sol_lamports` under the threshold) shows the notice and uses the wallet, verifies **AC-12a**.

## Rationale (short)

The program and the build route already support sessions; only the browser key, the local signing path, the rent rule and the UI are missing. TikTok Battle Bet's flow is proven and the engineer asked for it. No cap is a product decision; `i64::MAX` with saturating arithmetic makes it safe on chain, and the spec records the mainnet follow up rather than overriding the decision.
