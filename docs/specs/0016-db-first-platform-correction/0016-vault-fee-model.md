# 0016 child: LP vault fee model (TikTok Battle Bet parity)

## Summary

Liquidity providers earn trading fees as a separate, claimable balance, exactly as in TikTok Battle Bet: the LP share of every fee goes into a fee vault and is tracked by a per share accumulator (a running total of fee per share, scaled by 1e12) with a per provider checkpoint. NAV (net asset value, the worth of one share) moves only with house profit and loss. Providers see pending fees and claim them at any time; deposit and withdraw sweep pending fees first. The new account fields fit inside the existing padding, so no account relayout is needed. Devnet runs with a real fee so all of this is verifiable end to end. This replaces spec 0011 AC-4 and amends 0011 AC-11. Owns umbrella AC-8, AC-9, AC-10, AC-19.

## Requirements

- **AC-8**, **AC-9**, **AC-10**, **AC-19** as written in the umbrella `index.md`.
- Additional contract detail:
  - **AC-8a**: on a trade with `fee > 0`, `lp_cut` moves from the collateral vault to `fee_vault`; `acc_fee_per_share += lp_cut * 1e12 / total_shares`; `fee_pool_usd += lp_cut`; `cum_fees_usd += lp_cut`. If `total_shares == 0`, `lp_cut` goes to `owned_liquidity_usd` instead (no shares to credit).
  - **AC-9a**: `withdraw_lp` charges a 10 bps withdrawal fee that stays in the vault (`owned_liquidity_usd`), as TikTok Battle Bet does; the first deposit into an empty vault must be at least 100 tUSDC; `unlock_ts = now + lock_seconds` resets on every deposit.
  - **AC-9b**: `claim_lp_fees` with zero pending fees fails with `NothingToClaim`.
  - **AC-10a**: the seven day figure shown as APR is fee yield: `(acc_now - acc_7d) / 1e12 / nav_per_share_now * 365 / 7`; house performance is shown separately as "NAV change 7d" from NAV per share; when no snapshot lies in the window from 8 to 6 days ago, the oldest snapshot is used and the label reads "APR over N d"; with under 24 hours of history it reads "not enough data".

## Feature design

**On chain state changes** (`programs/market/src/state.rs`; new fields are declared after `bump`, in the padding, so `LEN` does not change and existing accounts read them as zero, which is the correct starting value):

| Account | Field | Type | Bytes | Meaning |
|---|---|---|---|---|
| `LpVault` | `fee_pool_usd` | u64 | 8 | unclaimed LP fees held in `fee_vault` |
| `LpVault` | `acc_fee_per_share` | u128 | 16 | accumulated fee per share, scale 1e12 (`FEE_ACC_SCALE`) |
| `LpVault` | `cum_fees_usd` | u64 | 8 | lifetime LP fees, info |
| `LpVault` | `_padding` | | 64 → 32 | |
| `LpAccount` | `unlock_ts` | i64 | 8 | replaces `deposited_ts` in place (same offset and size) |
| `LpAccount` | `principal_usd` | u64 | 8 | cumulative deposits net of withdrawals; existing providers start at 0 and are corrected on their next deposit or withdraw |
| `LpAccount` | `fee_checkpoint` | u128 | 16 | `acc_fee_per_share` at last settle |
| `LpAccount` | `fees_claimed_usd` | u64 | 8 | lifetime claimed |
| `LpAccount` | `_padding` | | 32 → 0 | |

`fee_vault` already exists as a token account on the vault; it becomes used.

**Instructions**:

| Instruction | Signer | Accounts | Effect |
|---|---|---|---|
| `deposit_lp(amount, min_shares_out)` | user | user, config, lp_vault, lp_account (init_if_needed), liquidity_vault, fee_vault, user_usdc, token, system | pays pending fees from `fee_vault` to `user_usdc`; then mints shares at NAV (rules from 0011 AC-7); sets `fee_checkpoint = acc`; `unlock_ts = now + lock_seconds`; `principal += amount`; rejects if `shares_out < min_shares_out` |
| `withdraw_lp(shares, min_amount_out)` | user | same set | pays pending fees; burns shares at NAV (0011 AC-8 guards); transfers `gross - gross * 10 / 10000` from `liquidity_vault`; the 10 bps stays in `owned_liquidity_usd`; `principal -= min(principal, gross)`; rejects if payout `< min_amount_out`, if locked (`now < unlock_ts`), or on the free liquidity and utilization guards |
| `claim_lp_fees()` | user | user, config, lp_vault, lp_account, fee_vault, user_usdc, token | transfers pending from `fee_vault`; `fee_checkpoint = acc`; `fees_claimed += pending`; `fee_pool -= pending`; requires `pending > 0` |
| `buy` / `sell` (existing) | user or session | plus `fee_vault` | the fee split routes the LP cut to `fee_vault` (AC-8a) |

**Config**: `Config.trading_fee_bps` on devnet is set to 150 by the bootstrap (AC-19); shares stay 7000 LP, 1500 creator, remainder protocol (0011 AC-3).

**Shared math** (`crates/shared/src/lp.rs` and `packages/domain/src/vault/lp.ts`, byte identical, both tested):
- `pending(shares, acc, checkpoint) = shares * (acc - checkpoint) / 1e12` (u128 math, floor).
- `acc_after(acc, lp_cut, total_shares) = acc + lp_cut * 1e12 / total_shares`.
- NAV unchanged: `owned_liquidity_usd - open_exposure_usd`.

**Events** (fields the mirror needs travel in the event): `Traded` gains `lp_fee`, `creator_fee`, `protocol_fee` (the program already computes them; `lp + creator + protocol == fee` is asserted on ingest), `LpDeposited { owner, amount, shares, fees_paid }`, `LpWithdrawn { owner, shares, amount, fee, fees_paid }`, `LpFeesClaimed { owner, amount }`. The submit path and the indexer write `lp_events` and update `lp_positions` from these.

**Mirror rows**: `lp_positions` (wallet_pubkey unique, shares, principal_e6, fee_checkpoint, fees_claimed_e6, unlock_ts, slot), `vault_snapshots` every 15 minutes (time, nav, owned, total_shares, fee_pool, acc, open_exposure, total_locked).

**API surface**:

| Endpoint | Method | Key inputs | Key outputs | Auth | Key errors |
|---|---|---|---|---|---|
| `/api/vault` | GET | `wallet?` | latest snapshot: nav per share, capital, reserved (`total_locked`), at risk (`open_exposure`), fee pool, fee APR 7d with its label, NAV change 7d; for the wallet: shares, value, pending fees, principal, unlock_ts, fees_claimed; one query | public | 503 |
| `/api/tx/build` | POST | `kind: deposit_lp | withdraw_lp | claim_lp_fees`, `amountE6` or `sharesE6`, `minOutE6` | unsigned tx | Privy | 400, 409 insufficient free liquidity, 409 locked |
| `/api/tx/execute` | POST | signed tx | signature; writes `lp_events`, `lp_positions` | Privy | 409 |

**Value sourcing**:
| Action | Value | Source |
|---|---|---|
| Pending fees shown | `shares * (acc - checkpoint) / 1e12` | `lp_positions.shares`, `lp_positions.fee_checkpoint`, latest `vault_snapshots.acc_fee_per_share` (at most 15 minutes stale; the submit path refreshes the snapshot after the wallet's own vault transaction) |
| Claim button enabled | pending `> 0` | same |
| Fee APR 7d and its label | AC-10a formula | `vault_snapshots` now and the window rule |
| NAV change 7d | `nav_per_share_now / nav_per_share_7d - 1` | `vault_snapshots` |
| Locked until | `unlock_ts` | `lp_positions.unlock_ts` |
| Solscan link | signature | `/api/tx/execute` response |

**Key invariants**:
- `fee_vault` token balance `== fee_pool_usd` at all times (LiteSVM solvency check extended).
- `sum(pending over providers) <= fee_pool_usd` (floor rounding leaves dust in the pool, never a shortfall).
- NAV per share never changes on a fee event, only on house P&L.
- Account sizes are unchanged; the program upgrade needs no account migration.

**Security model**: a provider acts only on their own `lp_account` (PDA from owner); claim is owner signed; no admin path touches `fee_vault`.

**Critical test scenarios** (LiteSVM, plus TS mirror cross tests):
- Two providers deposit before trading; fees accrue at 150 bps; each claims exactly `pending`; sum of claims plus dust `== fee_pool`; NAV per share unchanged by fees, verifies **AC-8**, **AC-9**, **AC-19**.
- A late provider deposits after fees accrued and can claim nothing from earlier fees, verifies **AC-9**.
- Deposit while fees pending pays them first (event `fees_paid > 0`), verifies **AC-9**.
- Withdraw charges 10 bps and the vault keeps it; withdraw while locked fails; claim while locked succeeds, verifies **AC-9a**, **AC-9**.
- Claim with zero pending fails with `NothingToClaim`, verifies **AC-9b**.
- Layout: an account written by the previous program build decodes under the new build with the new fields at zero and identical `LEN`, verifies **AC-8**.
- Vault panel renders all fields from rows, the APR label follows the window rule, the claim button disables at zero, verifies **AC-10**, **AC-10a**.

## Build notes

1. Program: fields in padding, constants (`FEE_ACC_SCALE = 1_000_000_000_000`, `WITHDRAW_FEE_BPS = 10`, `FIRST_DEPOSIT_MIN_USD = 100_000_000`), the three LP instructions, the fee routing in buy and sell, the event fields, errors (`NothingToClaim`; `LpLocked` exists).
2. Shared crate and TypeScript mirror; LiteSVM suite extended (money flow, vault fee split for all providers, claim paths, old layout decode); byte exact cross tests.
3. IDL sync; client builders `claimLpFeesIx`; tx build kinds; execute ingest for the LP events.
4. Bootstrap sets `trading_fee_bps = 150` on devnet (`update_config`), no vault re initialization.
5. Engine `vault_snapshots` job; `/api/vault` from rows; the panel per the UI child.

## Rationale (short)

The engineer wants what TikTok Battle Bet ships: fees as a visible, claimable balance. The accumulator with a checkpoint is exact, constant cost per trade, needs no per provider loop, and keeps NAV a clean measure of house performance. The cross check showed the new fields fit in the existing padding, which removes the relayout risk entirely; and a zero devnet fee would have made the whole child unverifiable, so devnet now charges the mainnet fee on play money.
