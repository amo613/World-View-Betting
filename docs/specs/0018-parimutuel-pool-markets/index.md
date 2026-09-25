# 0018. Parimutuel pool markets (replace the CPMM and the LP vault)

**Date**: 2026-09-24
**Status**: In Progress

## Summary

Every market becomes one pool: all stakes go into a single pot per market, a fixed formula moves the price with every buy and sell, and at resolution the winners split the pot (Pennock's dynamic parimutuel market). Nobody has to stand on the other side, so there is no LP vault, no market maker and no house. The platform seeds each pool with a small start share (10 shares per outcome, at most 4.14 tUSDC at risk on a yes/no market) from a reserve account that refills itself from the platform's fee share, so no admin work is needed. This lets the platform run markets from the very first trade, which the vault design could not.

## Requirements

**User stories**:
- As a trader, I can buy or sell any outcome at any moment while trading is open, even when nobody else trades, and I see the chance in percent and what one share would pay if the market ended now.
- As a winner, I get at least 1 tUSDC per winning share, exactly what the display promised, and the pot always pays out the money it holds.
- As the platform, I open any number of markets without LPs, a vault, market makers or manual admin work, risk at most a small known amount per market, and earn the fee.

**Acceptance criteria** (the contract):
- **AC-1**: Pool pricing, pinned integer math. A market holds an outcome share vector `q` (`n` = 2..8, shares in tUSDC base units, 1 share = 1,000,000). With `floor_C(q) = isqrt(sum q_i^2)` and `ceil_C(q) = isqrt(sum q_i^2 - 1) + 1` (0 for an empty sum): buying outcome `i` with net money `m` gives `x = isqrt((floor_C(q) + m)^2 - sum_{j != i} q_j^2) - q_i` shares; selling `x` shares of `i` returns gross `max(0, floor_C(q) - ceil_C(q - x e_i))`. All sizes are checked against `MAX_Q` (1e15) before any square is taken. Every rounding favors the pool, so a buy followed by selling the same shares never returns more than was paid.
- **AC-2**: Solvency. After every instruction each market has `pool_amount >= floor_C(q)`. `Config.total_booked` (the sum of `pool_amount + bonus_amount` over all live markets) is updated in every money instruction, and the program asserts `collateral_vault.amount >= total_booked`. The bond escrow of spec 0017 holds exactly its live bonds. The collateral vault's authority is the Config PDA. A property test runs thousands of random buy, sell, resolve, void and claim sequences against these checks.
- **AC-3**: Start share and reserve. `open_market` always seeds `s = Config.seed_shares_per_outcome` (default 10 tUSDC in base units, engine override within `[Config.seed_min, Config.seed_max]`) per outcome and draws `C0 = ceil_C(q0)` from the program owned `seed_reserve` token account (PDA, authority the Config PDA).
  - **Funding:** the deploy script funds the reserve once on devnet; on mainnet it is funded once from the treasury account.
  - **Refill:** the platform's fee share flows into the reserve until `Config.reserve_target` (default 500 tUSDC), and into `treasury_usdc` above it. Seed dues, returned bonds, bond winnings, dust and zero divisor remainders also flow back into it.
  - **Uses:** the program draws from it only for seeds (`open_market`) and proposer bonds (spec 0017).
  - **No admin work:** none is needed after the first funding. The admin console only warns when the reserve cannot cover the next seed plus the bonds of the optimistic markets that still await a proposal (the same sum the draft gate uses).
- **AC-4**: Fees. 150 bps of the gross of every buy and every sell (`Config.trading_fee_bps`, unchanged). Split: 50 % platform (to the reserve until its target, then to the treasury), 25 % into the market's `bonus_amount`, 25 % to the creator. With no creator, or on a self trade by the creator (spec 0011 rule), the creator's part goes to the platform (75 %). Fees are never refunded.
- **AC-5**: Display and chart. The chance of outcome `i` is `q_i^2 / sum_j q_j^2` (the DPM market probability, seed included) and is the main number. Under it: "payout per share if it ended now" `= (pool_amount + bonus_amount) / q_i`, which is exactly what a winner gets (AC-7). While no user holds shares on the other outcomes the panel shows "no counter bet yet". The `Traded` event carries `prices_bps_after[i] = floor(q_i^2 * 10000 / sum q^2)`, stored in `trades.prices_after` as spec 0016 AC-4 requires (no price ticks).
- **AC-6**: Trading halts.
  - **Open trading:** `buy` and `sell` succeed only while the market is `Open` and `now < trading_closes_at` (per kind close rules in spec 0017).
  - **Early halt:** the keeper's `suspend_market` records `hold_kind = early_halt` (the outcome is known early). Such a market still resolves normally at `resolve_at`.
  - **Admin halt:** only an admin suspension (`hold_kind = admin`) pauses the spec 0007 ladder.
  - **Reopening:** `unsuspend_market` is admin only; the spec 0017 dispute decision can also reopen trading.
  - **Tests:** a LiteSVM test per halt path proves that buy and sell are rejected after it.
- **AC-7**: Resolution payout. With winner `w`, pot `P = pool_amount + bonus_amount`, winning shares `q_w`, seed shares `s`, user winning shares `u = q_w - s`, total remaining user cost basis `T`, seed cost `C0`:
  - **User winner:** `floor(shares_w * P / q_w)` per position. This is the formula payout the display showed, so a winner always gets at least 1 tUSDC per winning share.
  - **Seed:** the seed's due is `min(floor(P * s / q_w), C0)`.
  - **Seed excess:** its excess `floor(P * s / q_w) - seed_due` goes back to all users pro rata to their remaining cost basis (winners and losers alike).
  - **No user winner (`u = 0`):** this is the limit case. The seed gets `min(P, C0)` and users share the rest pro rata to cost basis (their stakes back).
  - **Nobody staked (`T = 0`):** any remainder goes to the reserve.
- **AC-8**: Void. The seed keeps at least `s`, so its loss never exceeds `s * (sqrt(n) - 1)` (4.14 tUSDC on yes/no). The user pot is `P - s`.
  - **If `P - s >= T`:** users get their full remaining cost basis. The seed gets `s + min(L, C0 - s)` from the leftover `L = P - s - T`, and anything above that goes to users pro rata to cost basis (bonus money).
  - **Otherwise:** users get `floor(cost_basis * (P - s) / T)` and the seed gets `s`.
  - **Nobody staked (`T = 0`):** the rest goes to the reserve.
- **AC-9**: Up to 8 outcomes. Markets open with `n` = 2..8 outcomes, `s` shares each. The spec 0007 partition validator already supports 2..8; `FACTORY_MAX_OUTCOMES` (spec 0008 AC-9) and the community cap rise from 2 to 8.
- **AC-10**: No vault. `LpVault`, `LpAccount`, the liquidity and fee vaults, the exposure accounting (`e_max`, `house_paid`, `current_l`, depth decay), their instructions, engine jobs, database tables and UI are removed. The factory and community vault gate (spec 0008 AC-8, spec 0009) becomes the reserve gate: a draft is held while `seed_reserve` cannot fund its seed plus the pending bonds (same held path as today's `VaultUtilizationFull`).
- **AC-11**: Slippage and size. Every buy carries `min_shares_out`, every sell `min_proceeds`; no depth based trade cap; a minimum trade of 0.01 tUSDC on buys and on sell gross; each `q_i` capped at `MAX_Q`.
- **AC-12**: Byte exact mirror. The pool math lives once per language (`programs/market/src/utils/pool.rs`, `crates/shared/src/pool.rs`, `packages/domain/src/pricing/pool.ts`) and is cross tested with shared vectors (same discipline as `curve.rs` and `cpmm.ts`); web quote, engine mirror and program agree to the base unit.
- **AC-13**: Devnet reset. The pool program deploys under a fresh program id (`MARKET_PROGRAM_ID` changes); `Config` and `seed_reserve` are initialized fresh; every old market and everything that depends on it is deleted from the Railway database (no archive), and the vault tables are dropped. Web and engine read only the new program.
- **AC-14**: Honest testing. LiteSVM tests cover each of: AC-1 (rounding direction, the sell floor at 0), AC-2 (both invariants), AC-3 (reserve draws, returns, refill up to the target), AC-6 (every halt, admin only reopening), AC-7 (formula payouts, the seed cap, the dust bet case), and AC-8 (the void buffer cap). The random sequence property test of AC-2 runs in the local suite. The devnet acceptance run (spec 0017 acceptance script) trades on pools with the UI's own numbers, and the engineer clicks one pool market through buy, sell, resolve and claim.

## Decision

**Chosen option**: Dynamic parimutuel pool per market (share ratio form), seeded with a small platform start share from a self refilling program reserve, replacing the CPMM and the LP vault for every market.

**Implementation skills**: `solana-dev` (`solana-foundation/solana-dev-skill`, `.agents/skills/solana-dev/`) · `axum-web-framework` (`manutej/luxor-claude-marketplace`, `.agents/skills/axum-web-framework/`) · `drizzle-orm-patterns` (`giuseppe-trisciuoglio/developer-kit`, `.agents/skills/drizzle-orm-patterns/`) · `postgres` (`timescale/pg-aiguide`, `.agents/skills/postgres/`) · `privy` (`privy-io/privy-agentic-wallets-skill`, `.agents/skills/privy/`) · `karpathy-guidelines` (`szkocot/andrej-karpathy-skills`, `.agents/skills/karpathy-guidelines/`)

## Feature design

**Data model (target)**:
- `Config` (fresh account): `admin`, `keeper_authority`, `oracle_pubkey`, `usdc_mint`, `treasury_usdc`, `seed_reserve`, `reserve_target`, `total_booked`, `trading_fee_bps` (150), `fee_platform_bps` (5000), `fee_pool_bps` (2500), `fee_creator_bps` (2500), `seed_shares_per_outcome` (10e6), `seed_min`, `seed_max`, `max_staleness_secs`, `force_void_timeout_secs`, `paused`, plus the spec 0017 fields (`proposal_bond`, `bond_pot_bps` (100), `challenge_window_secs`, `dispute_timeout_secs`) and padding.
- `Market` (fresh layout):
  - **Identity and state:** `market_id`, `status` (Open, Suspended, Closed, Resolved, Void), `hold_kind` (none, early_halt, admin), `outcome_count`, `winning_outcome`, `resolution_mode`, `proposal_round`, `proposal_live`, `open_positions`.
  - **Pool:** `q: [u64; 8]`, `seed_shares`, `seed_cost`, `pool_amount`, `bonus_amount`, `cost_basis_total`.
  - **Times and binding:** `resolve_at`, `trading_closes_at`, `opened_ts`, `finalized_ts`, `void_reason`, `binding_hash`, map location, `observed_value`, `observed_at`, `creator`.
  - **Finalization:** `payout_mode` (winners or refunds), `win_pot`, `win_divisor`, `refund_pot`, `refund_divisor`, `seed_due`.
- `Position` (unchanged shape): `owner`, `market`, `shares[8]`, `cost_basis[8]`, `rent_payer`.
- The seed lives inside `Market` (`seed_shares` on every outcome), not as a `Position`.
- **Database:**
  - `markets` drops `liquidity_param`, `current_l`, `e_max`, `house_paid`, and gains `pool_amount`, `bonus_amount`, `seed_shares`, `seed_cost`, `hold_kind`, `payout_mode`, `win_pot`, `win_divisor`, `refund_pot`, `refund_divisor`.
  - `market_outcomes.shares_out` holds `q_i` (seed included), `current_price` holds the chance, and `pool_amount` is dropped.
  - Tables `lp_positions`, `lp_events`, `vault_snapshots` are dropped.

**State transitions**:
- Open → Suspended (early halt by the keeper, or an admin suspension) → Open (admin only, or the spec 0017 dispute decision).
- Open or Suspended → Closed (past `trading_closes_at`) → Resolved (direct resolve or optimistic finalize) or Void → claims → closed account.
- An `early_halt` market resolves at `resolve_at` like any other; an `admin` hold pauses the ladder until the admin acts.

**Claims** (all floors, fixed at finalization):
- A position's due is `floor(shares[w] * win_pot / win_divisor)` in winners mode (`win_pot = P`, `win_divisor = q_w`), plus `floor(position_cost_basis * refund_pot / refund_divisor)` when `refund_divisor > 0`.
- In winners mode `refund_pot` is the seed excess (AC-7). In refunds mode (void, and the `u = 0` case) it is the user pot of AC-7 or AC-8, and `refund_divisor = T`.
- The seed due moves to the reserve inside the finalizing instruction.
- `claim` decrements `open_positions` and closes the position.
- `close_market` requires `open_positions = 0` and no live proposal. It sends the residual dust to the reserve, closes the spec 0017 escrow and proposals, and reclaims rent.

**Program surface**:
| Instruction | Signer | Key inputs | Effect | Key errors |
|---|---|---|---|---|
| `init_config` / `update_config` | admin | the Config fields | fresh config, reserve PDA | NotAuthorized |
| `fund_reserve` | anyone | amount | moves tUSDC into `seed_reserve` (deploy script, top ups) | InvalidParam |
| `open_market` | keeper | n, seed override, times, binding hash, location, creator, resolution mode | seeds `q0`, draws `C0` from the reserve | ReserveLow, InvalidParam |
| `buy` | owner or session | outcome, amount, `min_shares_out` | AC-1, AC-4, `open_positions` on first buy | NotTradable, SharesBelowMinimum, QCap |
| `sell` | owner or session | outcome, shares, `min_proceeds` | AC-1, AC-4 | NotTradable, ProceedsBelowMinimum |
| `suspend_market` | keeper (early halt) or admin (admin hold) | | AC-6 | NotAuthorized |
| `unsuspend_market` | admin | | AC-6 | NotAuthorized |
| `resolve` | keeper with attestation | outcome, observed value | AC-7 finalization (direct markets) | AttestationStale |
| `void_market` / `force_void` | keeper / anyone after timeout | reason | AC-8 finalization; blocked while a spec 0017 proposal is live | InvalidVoidReason, ProposalLive |
| `claim` | anyone (crank) | position | pays the due, closes the position | NothingToClaim |
| `close_market` | anyone (crank) | market | dust to the reserve, escrow and proposals closed, rent back | PositionsOpen, ProposalLive |

**Value sourcing**:
| Action | Value | Source |
|---|---|---|
| Buy preview | shares out, average price, fee | `pool.ts` over mirrored `market_outcomes.shares_out` and the `Config` fee fields |
| Sell preview | proceeds, fee | same, with `positions.shares` |
| Market panel | chance per outcome | `q_i^2 / sum q^2` from `market_outcomes.shares_out` |
| Market panel | payout if it ended now | `(markets.pool_amount + markets.bonus_amount) / q_i` |
| Market panel | "no counter bet yet" | every other outcome's `q_j` equals `markets.seed_shares` |
| Chart | chance history | `trades.prices_after` from `Traded.prices_bps_after` |
| `open_market` | seed per outcome | `Config.seed_shares_per_outcome`, engine override within bounds |
| Fee split | platform, pool, creator parts | `Config.fee_*_bps`, `Config.reserve_target`, creator rule of spec 0011 |
| Draft gate | can the reserve fund it | `seed_reserve` balance against the next `C0` plus `max(proposal_bond, bond_pot_bps of P)` for each optimistic market awaiting a proposal |
| `claim` | amount | `Market.win_pot`, `win_divisor`, `refund_pot`, `refund_divisor`, the position's `shares[w]` and cost basis |
| Seed due | amount | AC-7 or AC-8, fixed at finalization |
| Halt | tradable or not | `Market.status`, `hold_kind`, `trading_closes_at` (per kind rules in spec 0017) |
| Portfolio | position value now; payout if it wins | sell value from `pool.ts`; `shares * (pool_amount + bonus_amount) / q_i` |

**Key invariants**:
- `pool_amount >= floor_C(q)` per market.
- `collateral_vault.amount >= Config.total_booked`.
- The escrow holds exactly the live bonds.
- A user winner gets at least 1 tUSDC per winning share.
- The seed never gets more than `C0`, and never less than `s` on void.
- Every payout rounds down, and the dust goes to the reserve at close.
- `buy` and `sell` are impossible outside `Open` and after `trading_closes_at`.

**Security model**:
- Users trade only their own positions, and session keys stay scoped to buy and sell (spec 0016).
- The keeper opens and early halts markets, and can draw reserve money only through `open_market` and the spec 0017 proposal (which also needs the oracle signature).
- The admin sets the config, holds markets and reopens them.
- The reserve balance bounds what any compromised key could draw.
- The seed cap means the platform never profits from wrong bets, only from fees.

**Configuration required**:
- `MARKET_PROGRAM_ID`: the fresh program id (value change).
- On chain `Config`: fee split, seed defaults and bounds, `reserve_target`.
- Deploy script: the initial `fund_reserve` on devnet.

**Critical test scenarios**:
- Happy path: open (seed from the reserve), Anna, Ben and Carla buy, Anna sells, resolve, all claim, close. Totals equal the pot exactly and the reserve gets the seed due, verifies **AC-1**, **AC-2**, **AC-3**, **AC-7**.
- Dust bet: 1,000 on yes, 0.01 on no, no wins. The dust bettor gets the formula payout (about 89.45), the seed at most `C0`, and the excess (about 910.56) goes back to all users pro rata, verifies **AC-7**.
- Seed cap with no user winner: users get their stakes back, verifies **AC-7**.
- Void buffer: a profitable early sell, then a void. Full refunds while the buffer lasts, pro rata beyond it, and the seed keeps `s`, verifies **AC-8**.
- Sell floor: `q = (3, 50)`, selling 1 base unit returns 0, never an underflow, verifies **AC-1**.
- Halts: buy and sell rejected after an early halt, an admin hold, a spec 0017 early proposal, and `trading_closes_at`. The keeper cannot reopen, verifies **AC-6**.
- Reserve: seeds and bonds draw, returns flow back, the fee share refills up to the target and then goes to the treasury, and a draft is held when the reserve is short, verifies **AC-3**, **AC-10**.
- Fee split with and without a creator, and on a self trade, verifies **AC-4**.
- Eight outcome market end to end, verifies **AC-9**.
- Cross vectors: program, Rust shared and TypeScript agree to the base unit, verifies **AC-12**.

## Build plan

This spec runs before spec 0017's slices: every later market trades on pools.

1. Pool math in `programs/market/src/utils/pool.rs`, `crates/shared/src/pool.rs` and `packages/domain/src/pricing/pool.ts` with shared vectors, the pinned rounding, and the random sequence property test, satisfies **AC-1**, **AC-2**, **AC-11**, **AC-12**.
2. Program: fresh `Config` and `Market`, the `seed_reserve` with `fund_reserve` and the fee refill, `open_market`, `buy`, `sell`, fee split, halts with `hold_kind`, `resolve` and void finalization with the claim fields, `claim`, `close_market`, and `total_booked`. Delete the vault, LP and CPMM code. LiteSVM tests per AC, satisfies **AC-2**, **AC-3**, **AC-4**, **AC-6**, **AC-7**, **AC-8**, **AC-9**, **AC-10**, **AC-14**.
3. Deploy under a fresh program id on devnet, init `Config`, and fund the reserve from the deploy script, satisfies **AC-3**, **AC-13**.
4. Database migration: delete every old market and its dependent rows (markets, outcomes, bindings, positions, trades, claims, price ticks, resolutions, refunds, resolution attempts, drafts, generation runs, market chat rooms and their messages, market reports, creator earnings, sessions, mirror backlog, sync cursors). Drop the vault tables and columns, and add the pool columns, satisfies **AC-10**, **AC-13**.
5. Engine: the indexer and mirror for pool events (including `prices_bps_after`), the vault jobs removed, publish opening pools with the seed, the reserve gate in factory and templates, the early halt watcher using `hold_kind`, and the outcome cap raised to 8, satisfies **AC-3**, **AC-5**, **AC-6**, **AC-9**, **AC-10**.
6. Web: the trade panel on `pool.ts` (chance, payout if now, "no counter bet yet", slippage), the chart from trades, portfolio values, creation up to 8 outcomes, the vault UI removed, and the admin reserve warning, satisfies **AC-3**, **AC-5**, **AC-9**, **AC-11**, **AC-12**.
7. Devnet acceptance on pools with the UI's own numbers, plus the engineer's click through, satisfies **AC-14**.

## Migration plan

**Strategy**: big bang reset on devnet (play money, the engineer's explicit decision).
**Phases**:
1. Build and test the pool program locally (LiteSVM) while the old program keeps running.
2. Deploy the fresh program id and fund the reserve. Stop the engine, run the database migration that deletes all old market data, switch `MARKET_PROGRAM_ID`, restart engine and web.
3. Run the acceptance script and the click through.
**Rollback**: the old program id stays deployed on devnet, but the deleted rows are gone (no archive, by decision), so a rollback means an empty old program. Accepted because it is play money.
**Risks**: a missed dependent table blocks the delete (the migration runs in one transaction and fails as a whole); open sessions become invalid (users create a new one).

## Consequences

**Positive**:
- No vault, no LPs, no market makers and no manual admin work: the chicken and egg problem is gone, and a market works from its first trade.
- The platform's risk per market is small and known: 4.14 tUSDC on yes/no and 18.28 with eight outcomes at `s` = 10. The seed can never profit from users' wrong bets.
- The display is exact: a winner gets exactly the "payout if it ended now" of the final state.
- Up to 8 outcomes at once, with one simple formula (a square root) on chain.

**Negative / tradeoffs**:
- The payout per share is only final at resolution; users see "payout if it ended now".
- Small pools swing hard on early trades. A market where only one side bets pays stakes back and nothing more.
- Trading must stop the moment an outcome is known, so there is no trading until resolution as on Polymarket. A late halt lets losers pull money from winners, though never from the platform.
- Void refunds can fall below 100 % once the seed buffer (4.14) is used up.
- Seed capital is tied up until the market finalizes, and the reserve must hold enough for the open markets.
- The DPM is less familiar than a fixed one dollar share, and its chance formula differs from a money ratio.
- A large program rewrite. The vault fee model of spec 0016 and the LP features are removed.

**Neutral**:
- Amends specs 0004 (trading core), 0010 (pricing: the CPMM is replaced, while the partition model and portfolio math stay), 0011 (fee split), 0016 (its vault fee model child is superseded; sessions, the mirror, the click model and the trade based chart stay), and 0008 AC-8/AC-9 and 0009 (the vault gate becomes the reserve gate, outcomes go up to 8).

## Follow-up

- [ ] Before mainnet: decide how the treasury, the reserve funding and the keeper key are held (multisig, time locked admin actions). The Drift exploit of April 2026 came through compromised multisig keys.
- [ ] Watch real early swing behavior, and consider a larger seed for featured markets.
- [ ] Later option: a peer to peer order book for pool shares (users trading shares with each other at their own prices), only if demand shows.
- [ ] License cleanup of the data sources stays a later topic (spec 0017).

## Rationale

Reasoning, options, evidence and the cross check: see [rationale.md](rationale.md).
