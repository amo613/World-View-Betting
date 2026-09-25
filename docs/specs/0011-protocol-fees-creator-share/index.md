# 0011. Protocol fees and creator revenue share

**Date**: 2026-09-20
**Status**: In Progress · AC-4 replaced and AC-11's devnet fee changed to 150 bps by [0016](../0016-db-first-platform-correction/0016-vault-fee-model.md) (LP fees are a separate claimable balance in a fee vault, TikTok Battle Bet model)

## Summary

This adds the money model: a trading fee, split three ways, and user provided liquidity. Every trade pays a fee taken inside the CPMM curve (a small spread on both buy and sell), and that fee splits into three parts: most of it (70%) to the liquidity providers who back the markets, a share (15%) to the human creator of the market, and a share (15%) to the protocol. Users can now deposit into the shared liquidity vault, earn their pro rata cut of the LP fees through the vault value, and withdraw. AI created markets pay the fee but have no creator, so their creator share goes to the protocol. The whole machinery is wired in from day one but set to zero on devnet, so turning it on for mainnet is one config change, not a rebuild. The fee mechanic, the LP share math, and the solvency guards are pinned precisely so the on chain code is exact and safe, and it reuses TikTok-Battle-Bet's fee vault, LP, and creator earnings.

## Requirements

**User stories**:
- As a liquidity provider, I want to deposit into the vault, earn my share of the trading fees while my capital backs the markets, and withdraw my capital plus earnings.
- As a market creator, I want a share of the fees my market generates, claimable when I want.
- As the team, I want a sustainable fee that funds the protocol and the LPs, wired in now at zero on devnet so mainnet is a value change, not a rebuild.

**Acceptance criteria** (the contract):
- **AC-1**: A total trading fee `Config.trading_fee_bps` (target 150, that is 1.5%, on mainnet; 0 on devnet) is taken inside the CPMM curve on both buy and sell. Flipping devnet 0 to mainnet 150 is a single config change, and at 0 the behavior is exactly spec 0010's (fee free).
- **AC-2**: The fee mechanic is pinned (byte identical Rust and TypeScript, spec 0010 AC-8). **Buy** outcome `i` with collateral `c`: `total_fee = floor(c * trading_fee_bps / 10000)`; `c_eff = c - total_fee` is what enters the spec 0010 ratio product buy (shares out computed on `c_eff`, floor rounded, vault favor); the reserves grow by `c_eff`; `min_shares_out` is checked against the shares out after the fee; the position's cost basis increases by `c_eff` (net of the fee, see AC-10). **Sell** `s` shares of outcome `i`: the spec 0010 sell solver returns gross proceeds `p`; `total_fee = floor(p * trading_fee_bps / 10000)`; the trader receives `p - total_fee`; `min_proceeds` is checked against `p - total_fee`; the reserves update per the solver. This is a normal buy and sell spread around the marginal price (the inverse form marginal price sums to 1 for any reserves, so that is not the guarantee; the guarantee is this pinned mechanic).
- **AC-3**: The fee splits by shares expressed in basis points of the fee: LP `lp_fee_share_bps` (7000), creator `creator_fee_share_bps` (1500), and the protocol takes the remainder `total_fee - lp_cut - creator_cut` (so rounding dust lands with the protocol, no leakage). `lp_cut = floor(total_fee * lp_fee_share_bps / 10000)`, `creator_cut = floor(total_fee * creator_fee_share_bps / 10000)`. `update_config` and any per market override validate `lp_fee_share_bps + creator_fee_share_bps <= 10000` and both `>= 0`, so the protocol remainder can never underflow. `protocol_fee_share_bps` is informational only (the protocol is always the remainder).
- **AC-4**: The LP cut is added to the vault's `owned_liquidity_usd`, which raises the vault net asset value. The vault value used for LP share pricing is `nav = owned_liquidity_usd - open_exposure_usd` (spec 0004); the LP cut raising `owned_liquidity_usd` therefore raises the NAV, so LPs earn pro rata through NAV growth with no separate payout.
- **AC-5**: The creator cut accrues to the market's creator only when `is_ai = false` AND the beneficial position owner (the delegator, see AC-15) is not the market creator (the self trade exclusion, anti wash farming, spec 0009 AC-14). Otherwise (an AI market, or a self trade) `trades.creator_fee = 0` and the creator cut is booked into `trades.protocol_fee` and goes to the treasury (the total fee is unchanged). Accrued creator fees are credited to the creator's `Creator` PDA / `creator_earnings`.
- **AC-6**: The protocol cut (plus any redirected creator cut) accrues to the treasury; an admin withdraws it with `withdraw_protocol`.
- **AC-7**: Any user can provide liquidity via `deposit_lp(amount)`, which mints LP shares. The FIRST deposit (which includes the project's initial seed, so the seed MUST go through this share minting path) mints shares one to one with `amount` and permanently locks a small dead shares amount to the vault (defeating the first depositor share inflation attack); later deposits mint `floor(amount * total_lp_shares / nav)`, and a deposit that would mint 0 shares is rejected. If `nav <= 0` (an impaired vault after house losses), a deposit is a recapitalization that mints at par (`shares = amount`), so the vault can never be permanently bricked; existing shares dilute accordingly. Each provider holds an on chain `LpAccount` (shares), mirrored to `lp_positions`.
- **AC-8**: `withdraw_lp(shares)` computes `payout = floor(shares * nav / total_lp_shares)` and **reverts** if `payout` exceeds the free liquidity (`owned_liquidity_usd - total_locked_usd`), if `nav <= 0`, or if it would breach the utilization cap (spec 0004); it never does a partial value burn that would cost the LP money. Because the NAV subtracts worst case `open_exposure_usd`, an LP cannot dodge a likely house loss by withdrawing just before settlement (the worst case is already priced in).
- **AC-9**: A creator pulls accrued earnings from the `Creator` PDA with `claim_creator` (idempotent, pull based); the keeper's `credit_creators` rolls per market accrued creator fees into the PDA and atomically zeros the rolled market amount, so a re run never double credits. An AI market never accrues a creator fee (spec 0002 AC-6).
- **AC-10**: A void refunds cost basis only, and cost basis is net of the fee (`c_eff`, AC-2), so the void refund (`cost_basis_total`, drawn from the vault per spec 0007) never over refunds and the already taken fee never leaks back out. Fees already taken are not refunded (they are in LP NAV, creators, and the protocol).
- **AC-11**: On devnet `trading_fee_bps = 0`, so no fee is taken and the loop is exactly spec 0010's; the whole fee, LP, and creator machinery is built and tested at zero, and mainnet is a single config change, never a rebuild.
- **AC-12**: Accounting is exact with no leakage: `trades` records `lp_fee`, `creator_fee`, and `protocol_fee` per trade (with `creator_fee = 0` and the redirected amount under `protocol_fee` on AI or self trades, so `creator_earnings` never double counts); the vault NAV growth, the `creator_earnings`, and the treasury reconcile to the sum of collected fees; LP plus creator plus protocol equals the total fee every trade (integer bps, floor, dust to protocol).
- **AC-13**: LP deposits, withdrawals, and the fee to NAV flow never break spec 0004 solvency: the vault never goes short, worst case exposure `e_max` and the utilization cap still hold, a withdraw respects locked exposure, and deposits or withdrawals around a settlement carry no edge (the worst case NAV already reflects open exposure).
- **AC-14**: Data model additions are additive to spec 0002 with an explicit old to new field map (AC below): new `Config.trading_fee_bps` and the share fields, new `LpVault.total_lp_shares` and `LpAccount` PDA, new `trades.lp_fee`, new `lp_positions` mirror; `creator_earnings` and the `Creator` PDA reused. No breaking change.
- **AC-15**: The self trade and creator identity check uses the beneficial position owner (the delegator behind a session key), not the transaction signer, so a creator cannot self accrue the creator fee by trading their own market through a session key (spec 0004 session keys).

## Options considered

Reasoning and alternatives: see [rationale.md](rationale.md).

## Decision

**Chosen option**: Option 1: a 1.5% in curve trading fee on buy and sell (mechanic pinned), split 70 LP / 15 creator / 15 protocol (basis points of the fee, protocol takes the remainder), with user provided liquidity (deposit and withdraw, earning via the vault NAV, with the first depositor and impaired vault cases handled), a self trade excluded creator share keyed on the beneficial owner (AI markets and self trades send it to the protocol), fees kept on a void, all wired at zero on devnet with a single mainnet switch, reusing TikTok-Battle-Bet's fee vault, LP, and creator earnings.

**Implementation skills**: `solana-dev` (`solana-foundation/solana-dev-skill`, `.agents/skills/solana-dev/`) · `drizzle-orm-patterns` (`giuseppe-trisciuoglio/developer-kit`, `.agents/skills/drizzle-orm-patterns/`) · `postgres` (`timescale/pg-aiguide`, `.agents/skills/postgres/`) · `axum-web-framework` (`manutej/luxor-claude-marketplace`, `.agents/skills/axum-web-framework/`) · `privy` (`privy-io/privy-agentic-wallets-skill`, `.agents/skills/privy/`)

## Rationale

Reasoning: see [rationale.md](rationale.md).

## Feature design

**Boundary**: this spec owns the trading fee, its three way split, user provided liquidity (deposit and withdraw with LP shares), and creator and protocol payout. It reuses spec 0010's CPMM buy and sell (the fee is taken inside that pinned curve), spec 0004's shared vault, `e_max`, solvency, utilization cap, seed liquidity, and session keys, spec 0002's `creator_earnings`, `Creator` PDA, and fee columns, and specs 0008 and 0009 for which markets have a creator. Resolution, void, and refund are specs 0006 and 0007 (unchanged; fees are not refunded).

**The fee mechanic (pinned, this is the crux)**:
- **Buy** outcome `i`, collateral `c`: `total_fee = floor(c * trading_fee_bps / 10000)`; `c_eff = c - total_fee`. Run the spec 0010 ratio product buy on `c_eff` (so reserves grow by `c_eff`, `shares_out` floor rounded in the vault favor). Split `total_fee` (below). `min_shares_out` is checked against `shares_out`. Cost basis for the position increases by `c_eff` (net of fee).
- **Sell** `s` shares of outcome `i`: run the spec 0010 sell solver → gross proceeds `p`. `total_fee = floor(p * trading_fee_bps / 10000)`. The trader receives `p - total_fee`; `min_proceeds` is checked against `p - total_fee`. Reserves update per the solver. Split `total_fee`.
- The fee to curve rounding order is fixed (compute `total_fee` first, then run the curve on the net amount); `curve.rs` and `cpmm.ts` implement this identically. At `trading_fee_bps = 0`, `total_fee = 0` and both reduce exactly to spec 0010.

**The three way split** (basis points of the fee, sum 10000, protocol is the remainder):
- `lp_cut = floor(total_fee * lp_fee_share_bps / 10000)` → added to `owned_liquidity_usd` (raising NAV; LPs earn pro rata).
- `creator_cut = floor(total_fee * creator_fee_share_bps / 10000)` → to the market creator if `is_ai == false` and the beneficial owner is not the creator; else booked to the protocol.
- `protocol_cut = total_fee - lp_cut - creator_cut` (holds the rounding dust) → treasury.
- `update_config` and any per market override validate `lp_fee_share_bps + creator_fee_share_bps <= 10000` and `>= 0`.

**User provided liquidity** (`nav = owned_liquidity_usd - open_exposure_usd`, spec 0004):
- `deposit_lp(amount)`: if `total_lp_shares == 0` (the very first deposit, including the project seed), mint `shares = amount` and permanently lock a small dead shares amount to the vault; if `nav > 0`, mint `shares = floor(amount * total_lp_shares / nav)` and reject if that is 0; if `nav <= 0` (impaired), mint `shares = amount` as a recapitalization at par (old shares dilute). Raise `owned_liquidity_usd += amount`, `total_lp_shares += shares`; the provider gets an `LpAccount`.
- `withdraw_lp(shares)`: `payout = floor(shares * nav / total_lp_shares)`; revert if `payout > owned_liquidity_usd - total_locked_usd` (free liquidity), or `nav <= 0`, or the utilization cap would break; else burn the shares, reduce the vault, pay the collateral (deposit plus earned fees, via NAV). So an LP cannot pull capital backing open exposure, and cannot lose value to a partial burn.
- The project still seeds initial liquidity on devnet (spec 0004), but now through this share minting path so `total_lp_shares` reflects the seed.

**Creator and protocol payout**: the creator pulls with `claim_creator` (idempotent, from the `Creator` PDA); `credit_creators` (keeper) rolls per market accrued creator fees into the PDA and atomically zeros the market's accrued amount. The admin withdraws the treasury with `withdraw_protocol`.

**Data model** (additive to spec 0002, no breaking change; old to new field map):
- On chain: `Config` adds `trading_fee_bps` (bps of the trade). Spec 0002's `Config.protocol_fee_bps` and `creator_fee_bps` are reinterpreted as the fee split: `creator_fee_bps` becomes `creator_fee_share_bps` (bps of the fee), and the LP share is the remainder after creator and protocol; `protocol_fee_share_bps` is informational (protocol takes the remainder). `LpVault` adds `total_lp_shares`. New `LpAccount` PDA (`b"lp", owner`) holds shares. `Market` per market `protocol_fee_bps`/`creator_fee_bps` overrides (spec 0002) become per market share overrides, validated per AC-3.
- Off chain: new `lp_positions` (`id` BIGINT PK, `user_id` TEXT FK, `lp_shares` NUMERIC(20,0), `deposited_amount` NUMERIC(20,0), `position_pubkey` TEXT, `updated_at`, UNIQUE `(user_id)`); `trades` adds `lp_fee` NUMERIC(20,0) beside the existing `protocol_fee` and `creator_fee`; `creator_earnings` reused; a small `lp_events` log for deposit and withdraw history (optional).

**On chain instruction surface** (extends specs 0004 and 0010):
| Instruction | Who | Purpose |
|---|---|---|
| `buy` / `sell` (spec 0010) | user | take the in curve fee (AC-2) and split it (LP to NAV, creator accrual, protocol treasury) |
| `deposit_lp(amount)` | any user | mint LP shares (first deposit, normal, or recap cases per AC-7) |
| `withdraw_lp(shares)` | LP | burn shares, return NAV share of collateral, revert if over free liquidity or impaired |
| `credit_creators()` | keeper | roll accrued per market creator fees into the `Creator` PDAs, atomically zeroing the market amount |
| `claim_creator()` | creator | pull accrued creator earnings (idempotent) |
| `withdraw_protocol(amount)` | admin | withdraw the protocol treasury |
| `update_config(...)` | admin | set `trading_fee_bps` and the share fields, validated (the mainnet switch) |

**API surface**:
| Endpoint | Method | Key inputs | Key outputs | Auth | Key errors |
|---|---|---|---|---|---|
| `/api/tx/build` + `/api/tx/execute` (spec 0004) | POST | `deposit_lp`/`withdraw_lp`/`claim_creator` | unsigned tx / sig | Privy session | 409 insufficient free liquidity |
| `/api/lp` | GET | user (session) | LP shares, current value (incl. fees), share of vault | Privy session | 401 |
| `/api/creator/earnings` | GET | user (session) | accrued and claimable creator earnings | Privy session | 401 |
| `/api/admin/treasury` | GET/POST | admin | treasury balance / withdraw | admin | 401 |

**Value sourcing**:
| Action | Value produced | Source |
|---|---|---|
| Fee on a buy | `total_fee`, `c_eff` | `floor(c * trading_fee_bps / 10000)`; `c_eff = c - total_fee` enters the spec 0010 curve |
| Fee on a sell | `total_fee`, net proceeds | `floor(p * trading_fee_bps / 10000)` on the spec 0010 solver's gross `p`; trader gets `p - total_fee` |
| LP cut | to NAV | `floor(total_fee * lp_fee_share_bps / 10000)` added to `owned_liquidity_usd` |
| Creator cut | to creator or protocol | `floor(total_fee * creator_fee_share_bps / 10000)`, to creator if `is_ai=false` and beneficial owner != creator, else to protocol |
| Protocol cut | to treasury | `total_fee - lp_cut - creator_cut` (remainder, holds the dust) |
| LP shares on deposit | minted shares | first: `amount`; normal: `floor(amount * total_lp_shares / nav)`; impaired (`nav<=0`): `amount` (recap); `nav = owned_liquidity_usd - open_exposure_usd` |
| LP payout on withdraw | collateral out | `floor(shares * nav / total_lp_shares)`, revert if over free liquidity |
| Beneficial owner | who trades | the delegator behind a session key (spec 0004), not the signer |
| Creator claimable | earnings | `creator_earnings` / the `Creator` PDA (spec 0002) |
| Fee on void | none refunded | cost basis only, and cost basis is net of fee (`c_eff`) |

**Key invariants**:
- LP plus creator plus protocol equals the total fee exactly, every trade (integer bps, floor, dust to protocol); no leakage; `lp_share + creator_share <= 10000` enforced.
- The fee mechanic is the pinned subtractive one (buy on `c_eff`, sell on gross `p`), byte identical Rust and TypeScript, reducing to spec 0010 at fee 0.
- LP earns only through NAV = `owned_liquidity_usd - open_exposure_usd`; the first deposit mints one to one and locks dead shares; a `nav<=0` deposit recapitalizes; a withdraw reverts rather than lose the LP value, and never breaks spec 0004 solvency.
- Cost basis is net of the fee (`c_eff`), so a void refunds exactly and no fee leaks.
- The creator share accrues only on human markets and only when the beneficial owner is not the creator; AI markets and self trades send it to the protocol, with `trades.creator_fee = 0`.
- Fees are 0 on devnet; the whole machinery works at zero; mainnet is one config change.

**Security model**: `deposit_lp`, `withdraw_lp`, `claim_creator` act on the user's own account; the user is their own fee payer; the self trade check uses the beneficial owner, so a session key cannot be used to self accrue. `withdraw_protocol` and `update_config` (the fee switch) are admin only and guarded. The fee split, share bounds, and solvency are enforced on chain, so a client cannot alter shares, over withdraw, or dodge the self trade rule. No real money on devnet (`trading_fee_bps = 0`).

**Configuration required**:
- `Config.trading_fee_bps` (0 devnet, target 150 mainnet), `Config.creator_fee_share_bps` (1500), `Config.lp_fee_share_bps` (7000), `Config.protocol_fee_share_bps` (1500, informational), the treasury account, and the dead shares constant.
- Reuses spec 0004: the shared vault, `e_max`, the utilization cap, the keeper, the seed liquidity, and the session keys.

**Critical test scenarios**:
- Fee mechanic and fee 0: a buy takes `c_eff = c - fee` into the curve and a sell nets `p - fee`, `min_*` checked after the fee; at `trading_fee_bps = 0` both match spec 0010 exactly and `curve.rs` equals `cpmm.ts`, verifies AC-1, AC-2, AC-11.
- Split exactness: a 1.5% trade splits LP + creator + protocol with no lost basis point, dust to protocol; an override summing over 10000 is rejected, verifies AC-3, AC-12.
- First depositor: the project seed mints shares and locks dead shares, so the first user cannot capture the seed; a 0 share deposit is rejected, verifies AC-7.
- Impaired vault recap: with `nav <= 0`, a deposit recapitalizes at par rather than dividing by zero, verifies AC-7.
- LP earns and exits: two LPs deposit, fees raise the NAV, each withdraws deposit plus its pro rata fee share; a withdraw over free liquidity reverts and the vault stays solvent, verifies AC-4, AC-8, AC-13.
- Creator share and self trade: a non creator trading a human market accrues 15% to the creator; the creator trading their own market via a session key accrues 0 (booked to protocol, checked on the beneficial owner), verifies AC-5, AC-15.
- AI market: the fee is charged, `trades.creator_fee = 0`, the creator cut goes to protocol, verifies AC-5, AC-12.
- Void keeps fees, no leak: a voided market refunds cost basis (net of fee) only, and the taken fee stays distributed, verifies AC-10.

## Build plan

Ordered as a thickening Tracer Bullet slice on the spec 0010 trading core, all built at fee 0 first, then the mainnet switch proven.

1. Data model migration (additive to spec 0002): `lp_positions`, `trades.lp_fee`, the `Config` fee and share fields with the old to new map, the on chain LP share fields; regenerate Drizzle and sqlx types. Satisfies **AC-14**.
2. Program: the pinned in curve fee in `buy`/`sell` (spec 0010 extended: `c_eff` on buy, gross `p` on sell, `min_*` after fee, cost basis net) and the split (LP to NAV, creator with the self trade and AI exclusion on the beneficial owner, protocol remainder with the dust and validated shares), with LiteSVM tests for the mechanic, fee 0 equivalence to 0010, split exactness, and self trade. Satisfies **AC-1**, **AC-2**, **AC-3**, **AC-4**, **AC-5**, **AC-10**, **AC-11**, **AC-12**, **AC-15**.
3. Program: `deposit_lp` (first, normal, recap cases; dead shares; reject 0 share) and `withdraw_lp` (revert on over free liquidity or impaired), with a solvency invariant test. Satisfies **AC-7**, **AC-8**, **AC-13**.
4. Program: `claim_creator`, `credit_creators` (atomic zero), `withdraw_protocol`, and the validated `update_config` fee switch. Satisfies **AC-6**, **AC-9**.
5. Engine: mirror LP positions, per trade fees (`lp_fee`/`protocol_fee`/`creator_fee`), creator earnings, and the treasury at finalized commitment. Satisfies **AC-12**, **AC-14**.
6. Web: the LP deposit and withdraw flow with earnings, the creator claim, the portfolio extension (LP value and creator claimable), and the fee shown as a spread in the trade ticket. Satisfies **AC-7**, **AC-8**, **AC-9**.
7. Verify fee free at 0 (exactly spec 0010) and the single mainnet switch to 150. Satisfies **AC-1**, **AC-11**.

## Consequences

**Positive**:
- A sustainable money model with a precisely pinned fee mechanic, an exact leakage free split, and user provided liquidity from day one, all reusing TikTok-Battle-Bet's proven vault, fee shares, LP, and creator earnings.
- The dangerous edges are handled: first depositor share inflation (dead shares plus seed minting), an impaired vault (recap at par), a withdraw that would lose value (revert), and self accrual via a session key (beneficial owner check).
- Wired at zero on devnet, so mainnet is a single config change and every path is tested fee free first, exactly reducing to spec 0010.

**Negative / tradeoffs**:
- User LP plus a three way split plus the fee mechanic is real on chain complexity that must be exact, solvency preserving, and byte identical across Rust and TypeScript, which needs the cross tests.
- An LP cannot always withdraw fully: capital backing open exposure is locked until it frees, which must be clear in the UI.
- Wash farming of the creator fee is only partly closed by the self trade (beneficial owner) exclusion; a farmer using a second wallet still pays the LP and protocol 85% to move volume, so it is unprofitable, but a stricter distinct trader threshold is a later option.
- A position opened at fee 0 pays the sell side fee after the mainnet switch; harmless but worth a note.

**Neutral**:
- Fees are 0 on devnet; nothing is charged until the mainnet switch.
- The pm-AMM deeper liquidity upgrade stays a later option (spec 0010); this fee model rides on the current CPMM.
- Live push of LP and earnings values is spec 0012 (feature 13, realtime); this spec mirrors by polling like spec 0004.

## Follow-up

- [ ] Tune `trading_fee_bps` and the shares against real volume before mainnet; confirm real LP capital is seeded through the share minting path.
- [ ] Consider a stricter anti wash rule for the creator fee (a minimum distinct trader or volume threshold) if self dealing via second wallets appears.
- [ ] Document the LP withdraw constraint (capital backing open exposure is locked until it frees) and the mid life fee switch (positions opened at 0 pay the sell fee after the switch) in the UI and the mainnet checklist.
- [ ] Numbering: this is spec 0011 (feature 12). Other specs (0004, 0007, 0008, 0009, 0010) forward reference fees as "spec 0012"; those pointers should be corrected to 0011 (the same drift already fixed for multi outcome pricing).

## Rationale

Reasoning, options, and references: see [rationale.md](rationale.md).
