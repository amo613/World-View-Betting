# 0004. Core betting loop

**Date**: 2026-09-19
**Status**: In Progress

## Summary

This is the walking skeleton, the first thin thread through every layer, proving the whole pipe works end to end for one real market. A user signs in with a Privy wallet, gets test funds from a faucet, buys and sells on a market on devnet, the market resolves purely from real data through a signed oracle attestation, and the winner claims. Pricing is a constant product market maker (CPMM), reused byte for byte from TikTok-Battle-Bet: the price of an outcome is its probability, set by the trades themselves, and a pre resolution sell is marked to market at the current price with real profit or loss, exactly like Polymarket. Solvency comes from one shared liquidity vault that is the counterparty to every market. The oracle is only in resolution, never in pricing. The first market is a real GDELT conflict market; the program and schema are domain agnostic, so every later domain is a new feed adapter plus a binding.

## Requirements

**User stories**:
- As a user, I want to sign in, get test funds, bet on a real world market, sell for a profit or loss before it ends, and claim my winnings, all on devnet.
- As the team, I want the first market to prove the architecture, to be solvent, and to be built so every future domain is just an adapter.

**Acceptance criteria** (the contract):
- **AC-1**: A user is their own fee payer for every trade; the only server paid action is the faucet.
- **AC-2**: A server side faucet route mints 1000 TestUSDC and transfers 0.25 devnet SOL to the user on one click, signed and paid by a server devnet keypair (an idempotent associated token account create in the same transaction), rate limited to 3 per 6 hours per account by our own limiter, a Postgres `faucet_grants` table read under an advisory lock. No Arcjet. The user never signs the faucet transaction, which solves the zero SOL bootstrap.
- **AC-3**: The keeper opens one market bound to a data source (the first is a real GDELT conflict binding), with two outcomes, seeded CPMM reserves, and `trading_closes_at` strictly before `resolve_at`.
- **AC-4**: Buying trades against the CPMM: the user pays collateral and receives shares, and the bought outcome's price rises; the price of an outcome is `r_other / (r_yes + r_no)` in basis points, which is its probability.
- **AC-5**: Selling before resolution is marked to market at the current CPMM price, so it realizes a real profit or loss, like Polymarket; per side cost basis is tracked (net paid in, reduced pro rata with floor rounding on a partial sell) and used for void refunds and exposure, not for sell proceeds.
- **AC-6**: `resolve` verifies an Ed25519 attestation over `domain_tag || program_id || market || winning_outcome || observed_value || observed_at` via the Ed25519 sysvar against `Config.oracle_pubkey`, only at or after `resolve_at` and within a staleness window; the oracle is only in resolution, never in pricing, and there are no signed price ticks; no language model is in the resolution path.
- **AC-7**: If the feed is unavailable, the keeper voids the market and every position is refunded its cost basis. For a binary market NO means not YES, so only an unavailable feed voids.
- **AC-8**: Winners redeem shares one for one from the pot and losers get zero; `settle` reconciles the liquidity vault (the LP covers any shortfall and keeps any surplus versus the market's collected collateral); claim is idempotent, the position closes, and rent returns. Claim is permissionless (anyone can crank).
- **AC-9**: Solvency comes from one shared liquidity vault that is the counterparty to all markets. Opening a market reserves worst case exposure (`e_max`) and respects a utilization cap on owned liquidity; every trade keeps exposure within `e_max` or not increasing; a sell whose proceeds exceed the market's collateral draws the shortfall from the liquidity vault. On devnet the project seeds the liquidity; user provided liquidity is a later feature.
- **AC-10**: The price is trade driven CPMM only. The single time influence is a depth that decays toward `resolve_at` (liquidity tightens near the end). There is no score based re anchoring, which is the deliberate difference from TikTok-Battle-Bet, whose price re anchors to a live model.
- **AC-11**: The program and schema are domain agnostic; a new domain is a new engine feed adapter plus a binding, no program or schema change. A mock adapter proves the interface in tests only; the v1 end to end loop and the final presentation run the real GDELT conflict adapter with real data.
- **AC-12**: The loop runs end to end on devnet for one real GDELT market: sign in, faucet, buy, sell for a gain or loss, resolve from real data, claim, with the app mirroring at finalized commitment by polling; live push is spec 0012.
- **AC-13**: No buy or sell is accepted on a market that is closed, suspended, resolved, or voided, or past `trading_closes_at`, and each trade is capped at a fraction of current depth.
- **AC-14**: Buys and sells are popup free through a Privy session key scoped to buy and sell only.
- **AC-15**: `fee_bps` is 0 in this skeleton (the field exists, unused on buy and sell); full fees and the creator share are spec 0011.

## Options considered

Reasoning and alternatives: see [rationale.md](rationale.md).

## Decision

**Chosen option**: Option 1: A domain agnostic Anchor market with a trade driven CPMM (reused from TikTok-Battle-Bet), mark to market sell with real profit and loss, one shared liquidity vault for solvency, an off chain server faucet, a signed data attestation for resolution, and a feed adapter interface with the real GDELT conflict adapter first (a mock only in tests).

**Implementation skills**: `solana-dev` (`solana-foundation/solana-dev-skill`, `.agents/skills/solana-dev/`) · `privy` (`privy-io/privy-agentic-wallets-skill`, `.agents/skills/privy/`) · `axum-web-framework` (`manutej/luxor-claude-marketplace`, `.agents/skills/axum-web-framework/`) · `drizzle-orm-patterns` (`giuseppe-trisciuoglio/developer-kit`, `.agents/skills/drizzle-orm-patterns/`)

## Rationale

Reasoning: see [rationale.md](rationale.md).

## Feature design

**Pricing, the CPMM (reused byte for byte from TikTok-Battle-Bet)**:
- A constant product market maker per market, reserves `r_yes` and `r_no` with `r_yes * r_no = k`, run as a complete set share market (pay collateral, mint a complete set, swap the unwanted side into the pool). The price of an outcome is `r_other / (r_yes + r_no)`, its probability.
- Buying pushes the bought outcome's price up; selling is marked to market at the current price, so a pre resolution sell realizes a real profit or loss. This is the Polymarket like behavior the user wants.
- The only time influence is a depth that decays toward `resolve_at` (`L(tau)` shrinks, floored), tightening liquidity near the end. There is no score based re anchoring, since world events have no live model price, so the price is purely trade driven, unlike TikTok-Battle-Bet.
- Each trade is capped at a fraction of current depth. The math is the hand rolled u128 fixed point in `curve.rs`, byte mirrored in `cpmm.ts`, reused directly.
- The oracle is not in this path. There are no signed price ticks; buy and sell trade against on chain reserves directly.

**Solvency and the liquidity vault (reused)**:
- One shared liquidity vault (a PDA with a liquidity account, a collateral account, and a fee account) is the counterparty to all markets.
- Opening a market reserves worst case exposure `e_max` and cannot exceed a utilization cap of owned liquidity. Exposure is tracked per market and per vault; every trade keeps exposure within `e_max` or not increasing.
- A sell whose proceeds exceed the market's collected collateral draws the shortfall from the liquidity vault (a house loss); on `settle` the winning obligation versus collected collateral is reconciled, the LP covering a shortfall and keeping a surplus. On devnet the project seeds the liquidity; letting users provide liquidity and earn fees is a later feature.

**Cost basis (reused)**: per side, net paid in, reduced pro rata with floor rounding on a partial sell; used for void refunds and for the vault's worst case exposure, never for sell proceeds (those are the CPMM mark to market).

**Resolution and trust boundary**:
- The signed bytes are `domain_tag ("GEVATT1") || program_id || market_pubkey || winning_outcome (u8) || observed_value (i64) || observed_at (i64)`, verified by an Ed25519 verify instruction before `resolve`, introspected through the instructions sysvar, matched against `Config.oracle_pubkey`. `resolve` is callable only at or after `resolve_at`, and `observed_at` must fall within `[resolve_at, resolve_at + max_staleness]`.
- The engine decides the winner off chain (it evaluates the binding's win conditions), and the program trusts the signed `winning_outcome`, checking only the signature and that the outcome is valid for the market. `void` needs keeper authority but no oracle signature (a keeper can void); acceptable at devnet scale.

**Faucet (off chain server route, reused)**:
- A Next.js route mints 1000 TestUSDC and transfers 0.25 SOL to the user on one click, signed and paid by a server devnet keypair (the mint authority), with an idempotent associated token account create in the same transaction. The user's wallet never signs.
- Rate limit is our own: a Postgres `faucet_grants` table read under a `pg_advisory_xact_lock`, counting grants in the trailing 6 hour window and rejecting at 3. No Arcjet, and no on chain faucet instruction.
- For every other action the user is their own fee payer, using the SOL the faucet sent.

**Data model**: reuses spec 0002; two outcomes for the loop. Mirrors `markets`, `market_outcomes`, `oracle_bindings`, `positions` (with per side cost basis and shares), `trades`, `resolutions`, `claims`, `refunds`, `price_ticks`, at finalized commitment.

**On chain instruction surface**:
| Instruction | Who | Purpose |
|---|---|---|
| `init_config` | admin | oracle pubkey, keeper authority, `fee_bps` (0 now), treasury, collateral_mint (TestUSDC on devnet) |
| `deposit_lp` / `withdraw_lp` | admin or LP | seed and manage the liquidity vault (project seeds on devnet) |
| `open_market` | keeper | create a market, seed CPMM reserves, `binding_hash`, two outcomes, `trading_closes_at < resolve_at`, reserve `e_max` |
| `buy` | user | trade collateral for shares against the CPMM |
| `sell` | user | sell shares at the current CPMM price, mark to market |
| `resolve` | keeper | verify the Ed25519 attestation, set the winner, settle the vault |
| `void` | keeper | void so positions refund cost basis, settle the vault |
| `claim` | anyone | pay a winner one for one, or refund a voided position; close the position |
| `create_session` / `revoke_session` | user | a session key scoped to buy and sell |

**Web and API surface**:
| Surface | Method | Purpose | Auth |
|---|---|---|---|
| `/api/faucet` | POST | server signs and pays: mint TestUSDC and send 0.25 SOL, rate limited | Privy session |
| `/api/tx/build` | POST | build the unsigned buy, sell, or claim instruction | Privy session |
| `/api/tx/execute` | POST | submit the user signed transaction (user is fee payer) | Privy session |
| `/api/markets` and `/api/markets/[id]` | GET | market list and detail, odds from reserves, the user's position and P and L | public, position needs session |

Engine: the feed adapter interface, a mock adapter for tests and the real GDELT adapter, the keeper (open, resolve, void), and the mirror indexer of CPMM reserves at finalized commitment (polling; live push is spec 0012).

**Value sourcing**:
| Action | Value | Source |
|---|---|---|
| Odds | price per outcome | the on chain CPMM reserves, `r_other / (r_yes + r_no)`, mirrored |
| Sell | proceeds and P and L | the CPMM sell curve against current reserves, versus the position's cost basis |
| Resolve | winning outcome | the adapter's win condition evaluation, signed by the oracle key |
| Claim | payout | winning shares one for one from the pot, settled against the LP vault |
| Faucet | funds | the server keypair mints TestUSDC and transfers SOL |
| Any trade | fee payer | the user's wallet |

**Key invariants**:
- The program and schema are domain agnostic; a domain is an adapter plus a binding.
- Price is trade driven CPMM; the oracle is resolution only; no signed price ticks.
- The liquidity vault is the sole counterparty and backstops solvency via exposure limits.
- Sell is mark to market; cost basis is only for refunds and exposure.
- The user is fee payer for trades; only the faucet is server paid.
- Mirroring and claim are idempotent, at finalized commitment.

**Security model**: `init_config`, `open_market`, `resolve`, and `void` require keeper or admin authority; `resolve` also requires a valid, fresh oracle signature. Users buy, sell, and claim only their own positions; session keys are scoped to buy and sell. The faucet is server signed and rate limited off chain (not a Sybil drain control; devnet only). No real money on devnet; the mainnet switch changes `collateral_mint` to real USDC and turns the faucet off.

**Configuration required**:
- `SOLANA_PAYER_SECRET_KEY`: the server faucet keypair (mint authority and fee payer for the faucet), devnet only.
- `TESTUSDC_MINT`: the devnet TestUSDC mint.
- `ORACLE_MAX_STALENESS_SECS`: the resolution freshness window.
- Reuses from spec 0001: the oracle Ed25519 key, the keeper keypairs, the Helius keys, and the Privy app secret. The faucet rate limit is our own Postgres limiter, no Arcjet. GDELT needs no key.

**Critical test scenarios**:
- Happy path: sign in, faucet, buy yes, the price moves, sell part for a profit, resolve yes from real GDELT data, claim, verifies AC-1, AC-2, AC-4, AC-5, AC-8, AC-12.
- Solvency: a profitable sell draws from the liquidity vault, and on settle the vault reconciles, and the vault never goes short, verifies AC-8, AC-9.
- Pricing: buying yes raises the yes price and lowers no, and the two sum to one, verifies AC-4, AC-10.
- Attestation: a forged or stale attestation fails `resolve`, verifies AC-6.
- Faucet: a fourth mint within 6 hours is rejected by the Postgres source of truth even under concurrent clicks, verifies AC-2.
- Real data: the v1 loop resolves from the real GDELT adapter, not a mock, verifies AC-11.

## Build plan

Ordered as the thin end to end thread (Tracer Bullet).

1. Program: `init_config`, the liquidity vault and `deposit_lp` and `withdraw_lp`, the market and position accounts with CPMM reserves and per side cost basis, `open_market` (seed reserves, reserve `e_max`), `buy`, `sell` (mark to market), exposure tracking, with LiteSVM tests including the solvency invariant, reusing the `curve.rs` and `cpmm.ts` math from TikTok-Battle-Bet, satisfies **AC-3**, **AC-4**, **AC-5**, **AC-9**, **AC-10**, **AC-13**.
2. Program: `resolve` (Ed25519 sysvar attestation, freshness), `void`, `claim` (settle the vault, redeem or refund, idempotent), satisfies **AC-6**, **AC-7**, **AC-8**.
3. Program: `create_session` and `revoke_session`, satisfies **AC-14**.
4. Faucet: the server route (mint TestUSDC and transfer 0.25 SOL, server signed) with the Arcjet plus Postgres `faucet_grants` rate limit, satisfies **AC-1**, **AC-2**.
5. Engine: the feed adapter interface, a mock adapter for tests and the real GDELT adapter, the keeper, and the mirror indexer of reserves at finalized commitment, satisfies **AC-6**, **AC-11**, **AC-12**.
6. Web: Privy login (user as fee payer for trades), the market view (odds from reserves, buy and sell ticket with P and L), the faucet button, the portfolio, and claim, satisfies **AC-1**, **AC-4**, **AC-5**, **AC-8**, **AC-14**.
7. Wire the loop end to end for one real GDELT market on devnet, satisfies **AC-12**.

## Consequences

**Positive**:
- A real Polymarket like market from day one: the price is the crowd's probability, and selling has true profit and loss, which is what the user wants.
- Solvent by construction through the shared liquidity vault, and it reuses TikTok-Battle-Bet's proven, cross tested CPMM, vault, cost basis, settle, claim, and faucet code, so the dangerous money parts start from working ground.
- Domain agnostic, so every future domain is an adapter, not a rebuild.

**Negative / tradeoffs**:
- The project must seed and risk LP capital; the LP is the counterparty and can take a loss.
- The CPMM math is hand rolled u128 fixed point and must stay byte identical across Rust and TypeScript, which needs the cross tests TikTok-Battle-Bet already has.
- Price is purely trade driven, so a brand new market with thin trading has noisy odds until real volume arrives; the depth decay and seeding mitigate this.
- A single keeper and engine is a single point of failure for resolution, and a keeper can void a market; acceptable at devnet scale.

**Neutral**:
- Fees are off in the skeleton; the fee field and ramp come with spec 0011.
- User provided liquidity is a later feature; the project seeds LP on devnet.
- The loop is binary; multi outcome CPMM is a later program change.

## Follow-up

- [ ] Spec 0010 becomes advanced trading: the planned pm-AMM upgrade that TikTok-Battle-Bet flags, multi outcome CPMM for more than two outcomes, deeper liquidity, and order limits; the CPMM here is the working base, not a placeholder.
- [ ] Spec 0011 adds the fee split: most of the trading fee to the LP vault depositors (like TikTok-Battle-Bet), a creator share (none for AI markets), and a protocol share, with the near end ramp; the skeleton runs at zero fee.
- [ ] Let users provide liquidity (deposit and withdraw); the LP depositors earn the majority of the trading fee, exactly like TikTok-Battle-Bet's vault (spec 0011). The skeleton seeds LP from the project.
- [ ] More feed adapters as the domain grows (crypto, stocks, energy, commodities, trade routes, weather); each is an adapter plus a binding (spec 0006).
- [ ] Reuse the exact `curve.rs`, `cpmm.ts`, liquidity vault, settle, claim, cost basis, and faucet code from TikTok-Battle-Bet; the parameters here (1000 TestUSDC, 0.25 SOL, 3 per 6 hours) are the target.
- [ ] Correct the pull oracle framing in spec 0001: for world event markets the price is trade driven CPMM and the oracle is resolution only; the RPC efficiency comes from the mirror, batched reads, the due queue scheduler, and viewer aware polling, not from signed price ticks.
- [ ] Mainnet switch: change `collateral_mint` to real USDC, turn the faucet off, and remove the server faucet key.

## Rationale

Reasoning, options, and references: see [rationale.md](rationale.md).
