# 0010. Trading, pricing and positions

**Date**: 2026-09-20
**Status**: In Progress

## Summary

This is the full trading core. Spec 0004 proved a binary market with a trade driven constant product market maker (a CPMM, run as a complete set share market), a mark to market sell with real profit and loss, and one shared liquidity vault. This spec extends that exact curve to markets with 2 to 8 outcomes, pins the trade math so a developer can build it and it stays byte identical across Rust and TypeScript, and adds a max slippage guard and a full portfolio (open positions, unrealized and realized profit and loss, what is claimable, and history). Buying and selling move the price, selling is marked to market with a real gain or loss, and the shared vault stays solvent across all outcomes. It reuses TikTok-Battle-Bet's proven curve and vault, generalized to many outcomes. This is also the spec that specs 0004, 0007, 0008 and 0009 call "spec 0011": shipping it unblocks multi outcome markets everywhere. Limit orders, the deeper liquidity pm-AMM upgrade, and user provided liquidity are deliberately out of scope.

## Requirements

**User stories**:
- As a trader, I want to buy and sell any outcome of a market before it resolves, at a price the crowd sets, with a real gain or loss on a sell and protection from a bad fill, and a portfolio that shows what I hold, its value, what I can claim, my history, and my realized results.
- As the team, I want multi outcome pricing to reuse the proven binary CPMM, be pinned precisely enough to implement and cross test, and stay solvent through the shared vault.

**Acceptance criteria** (the contract):
- **AC-1**: Pricing is a complete set constant product market maker over 2 to 8 outcome reserves `r_0..r_{n-1}` with the invariant `k = product of all r_j`. The marginal price of outcome `i` is computed in the inverse reserve form `price_i = (1/r_i) / sum_k (1/r_k)` (the equivalent product form must never be computed, it overflows u128 at about 5 outcomes); prices sum to 1, each is the outcome's probability, and for `n = 2` this is exactly spec 0004's `r_other / (r_yes + r_no)`.
- **AC-2**: Buying outcome `i` with collateral `c` mints a complete set and swaps the unwanted sides: `shares_out = r_i + c - r_i * product_{j != i} ( r_j / (r_j + c) )`, computed as a ratio product (each factor `r_j/(r_j+c)` is in `(0,1]`, so no overflow), floor rounded in the vault's favor. Reserves update to `r_i <- r_i + c - shares_out` and `r_j <- r_j + c` for `j != i`, which preserves `k`. Buying raises `price_i` and lowers the others; each buy is capped at a fraction of current depth (spec 0004).
- **AC-3**: Selling `s` shares of outcome `i` returns proceeds `p` solved from `(r_i + s - p) * product_{j != i} (r_j - p) = k` by a deterministic fixed point solver (a fixed iteration count, floor rounded in the vault's favor), under the hard constraint `p < min_{j != i} r_j`. Proceeds come from this sell curve, never `spot_price * shares`. The sell is marked to market with real profit and loss (spec 0004); per outcome cost basis is reduced pro rata with floor rounding and is used only for void refunds and exposure. A sell whose proceeds exceed the market's collected collateral draws the shortfall from the shared vault.
- **AC-4**: Every buy and sell carries a max slippage guard: the user submits `min_shares_out` (buy) or `min_proceeds` (sell), and the on chain instruction fails if the realized result is worse, so a thin book or a front run cannot fill at a bad price. This is in addition to the depth fraction cap. The guard is enforced on chain.
- **AC-5**: Solvency over `n`: the worst case obligation of a market is `max( max_i(total_shares_i), cost_basis_total ) - collateral_in`, where `max_i(total_shares_i)` is the largest 1 for 1 payout any single winning outcome could owe. `e_max` reserves this at open; every trade recomputes it across all `n` outcomes from user held shares (not pool reserves) and keeps it within `e_max` or not increasing; the shared vault covers any settle or sell shortfall and keeps any surplus (spec 0004, generalized). The vault never goes short.
- **AC-6**: Numerical safety: every reserve is floored at a minimum epsilon and every division is guarded, so a reserve driven toward 0 (an outcome heading to certainty) never causes a divide by zero or a u128 underflow; the sell constraint `p < min_{j != i} r_j` is enforced with margin so `r_j - p` never underflows.
- **AC-7**: The only non trade price influence is a depth that decays toward `resolve_at`: a uniform scale of all `n` reserves `r_j <- lambda * r_j` (spec 0004's `L(tau)`, floored), which is price preserving (the marginal prices are unchanged because `lambda` cancels), so AC-1's sum to 1 and "purely trade driven" hold. There is no score based re anchoring. `e_max` is computed from user held shares, so decay cannot breach it.
- **AC-8**: All CPMM math is u128 fixed point at a single pinned scale, with a pinned operation order (outcomes iterated `0..n-1`, `j != i`) and a pinned rounding direction (`shares_out`, sell `proceeds`, and `cost_basis_removed` all round down, in the vault's favor). `curve.rs` (Rust) and `cpmm.ts` (TypeScript, with u128 clamped BigInt) are byte identical and cross tested, including the binary reduction and an `n = 8` case near the overflow boundary.
- **AC-9**: The mirrored and displayed prices sum to exactly 1 (10000 basis points) via largest remainder assignment (the leftover least unit goes to the largest outcome); the raw marginal prices may differ by up to `n-1` least units, and the mirror normalizes them.
- **AC-10**: A portfolio view shows, per user: each open position (outcome, shares, cost basis) from the mirrored on chain `Position`, its current value `shares * current_price`, unrealized profit or loss `shares * current_price - cost_basis`, and what is claimable (a resolved winning payout or a voided cost basis refund). Derived at read time, never stored (spec 0002).
- **AC-11**: Realized profit and loss is exact: the on chain `sell` emits `cost_basis_removed`, mirrored into a new nullable `trades.cost_basis_removed` column (additive to spec 0002); realized profit and loss is `sum over sells (proceeds - cost_basis_removed)` plus settled payouts and refunds, with a simple win rate, all derived at read time. The portfolio also shows the full trade history per market and position.
- **AC-12**: Resolution and payout are the multi outcome case of specs 0004 and 0007: `resolve` sets the winning outcome `0..n-1`, `claim` pays that outcome's shares one for one, a void refunds cost basis; the vault reconciles. The on chain `Position` account carries `n` slots (`shares[n]`, `cost_basis[n]`) sized to `outcome_count` (spec 0002), mirrored one row per `(market, user, outcome)`. There is no pre resolution complete set redemption; the only one for one collateral path is the post resolution `claim`.
- **AC-13**: A new market's seed liquidity (`FACTORY_SEED_LIQUIDITY`, spec 0008; `COMMUNITY_SEED_LIQUIDITY`, spec 0009) is split equally across the `n` reserves (a uniform `1/n` starting price), which sets the initial `e_max`. Per outcome depth is thinner at higher `n`, an accepted noise tradeoff.
- **AC-14**: This spec delivers the multi outcome pricing that specs 0004, 0007, 0008 and 0009 forward reference as "spec 0011" (feature 11 is spec 0010, an earlier numbering drift). Shipping it unblocks raising `FACTORY_MAX_OUTCOMES` above 2 (spec 0008) and activating `range` and `category` community templates (spec 0009); a `range` market's contiguous buckets map to the `n` reserves directly. `fee_bps` stays 0 here; when spec 0011 adds fees they are taken in curve, so the marginal price still sums to 1 while the tradeable buy and sell prices straddle it.
- **AC-15**: No buy or sell is accepted on a market that is closed, suspended, resolved, or voided, or past `trading_closes_at` (spec 0004); the user is their own fee payer for trades, and trades are popup free through a Privy session key scoped to buy and sell (spec 0004). Limit orders, the pm-AMM upgrade, and user provided liquidity are out of scope (later steps and spec 0011).

## Options considered

Reasoning and alternatives: see [rationale.md](rationale.md).

## Decision

**Chosen option**: Option 1: extend the proven binary complete set CPMM (reused from TikTok-Battle-Bet) to 2 to 8 outcomes with pinned, overflow safe, byte identical trade math, keep mark to market selling and the one shared vault, add a max slippage guard and a full portfolio, and defer limit orders, pm-AMM, and user liquidity.

**Implementation skills**: `solana-dev` (`solana-foundation/solana-dev-skill`, `.agents/skills/solana-dev/`) · `privy` (`privy-io/privy-agentic-wallets-skill`, `.agents/skills/privy/`) · `drizzle-orm-patterns` (`giuseppe-trisciuoglio/developer-kit`, `.agents/skills/drizzle-orm-patterns/`) · `postgres` (`timescale/pg-aiguide`, `.agents/skills/postgres/`) · `axum-web-framework` (`manutej/luxor-claude-marketplace`, `.agents/skills/axum-web-framework/`)

## Rationale

Reasoning: see [rationale.md](rationale.md).

## Feature design

**Boundary**: this spec owns multi outcome pricing (the full trade math), the buy and sell surface with slippage protection, and the portfolio. It reuses spec 0004's CPMM, mark to market sell, cost basis, shared vault, session keys, and mirror; specs 0006 and 0007 for resolution, void and refund (here for `n`); spec 0002 for `positions`, `trades`, `price_ticks`, `market_outcomes`. Fees, the creator share, and user provided liquidity are spec 0011; live push is spec 0012.

**Pricing math (pinned, this is the crux)**. The market is a complete set CPMM (the Gnosis fixed product market maker generalized to `n`), which spec 0004's binary curve is the `n = 2` case of.
- **Invariant**: `k = product_{j=0..n-1} r_j`, preserved by every trade.
- **Marginal price** (compute in inverse form, never the product): `price_i = (1/r_i) / sum_k (1/r_k)`. Sums to 1; `n = 2` gives `r_other/(r_yes+r_no)`.
- **Buy** outcome `i` with collateral `c`: `shares_out = r_i + c - r_i * product_{j != i} ( r_j / (r_j + c) )`. Each factor is in `(0,1]`, multiplied sequentially in fixed point (no overflow); `shares_out` rounds down. Update `r_j <- r_j + c` for all `j`, then `r_i <- r_i - shares_out` (net: `r_i + c - shares_out`), preserving `k`.
- **Sell** `s` shares of outcome `i`: solve `p` from `(r_i + s - p) * product_{j != i} (r_j - p) = k` by a deterministic fixed point solver (fixed iteration count, floor rounding), with `p < min_{j != i} r_j`. Update `r_i <- r_i + s - p`, `r_j <- r_j - p` for `j != i`, preserving `k`.
- **Cost basis** on a partial sell: `cost_basis_removed = floor(cost_basis_before * shares_sold / shares_before)`, emitted on chain (AC-11).
- **Depth decay**: `L(tau)` scales all reserves uniformly `r_j <- lambda * r_j`, price preserving.
- **Rounding**: `shares_out`, `proceeds`, `cost_basis_removed` round down (vault favor); the operation order is outcomes `0..n-1`. `curve.rs` and `cpmm.ts` implement this identically (u128 fixed point; TS clamps BigInt to u128).

**Solvency over n**: worst case obligation `= max( max_i(total_shares_i), cost_basis_total ) - collateral_in`; `e_max` reserves it at open (from the equal split seed, AC-13) and every trade rechecks it across all `n` outcomes from user held shares; the vault covers a shortfall and keeps a surplus and never goes short (spec 0004 generalized).

**Numerical safety**: reserves floored at epsilon, all divisions guarded, the sell `p < min_{j != i} r_j` margin enforced, so an outcome nearing certainty cannot divide by zero or underflow.

**Portfolio (read time)**: open positions (shares, cost basis, current value, unrealized profit and loss), claimable (winning payout or void refund), full trade history (`trades`), and realized profit and loss analytics from `trades.cost_basis_removed` plus settled payouts and refunds, and a win rate. Nothing derived is stored (spec 0002), except the mirrored `current_price`.

**Data model** (additive to spec 0002, no breaking change): add `trades.cost_basis_removed` NUMERIC(20,0) NULL (mirrored from the on chain `sell`, enables exact realized profit and loss). Everything else reuses spec 0002: `market_outcomes` (2 to 8, per outcome `current_price` and `pool_amount`), `positions` (per `(market, user, outcome)`), `price_ticks` (per `(market, outcome, slot)`), and the on chain `Position` with `n` slots.

**On chain instruction surface** (extends spec 0004's `buy`/`sell` to `n` outcomes and adds slippage params; wire format changes, the curve math generalizes):
| Instruction | Who | Purpose |
|---|---|---|
| `buy(outcome, collateral_in, min_shares_out)` | user | complete set buy against the `n` reserve CPMM; fail if `shares_out < min_shares_out` or the depth cap is exceeded |
| `sell(outcome, shares_in, min_proceeds)` | user | mark to market sell via the sell curve; emit `cost_basis_removed`; fail if `proceeds < min_proceeds`; draw a shortfall from the vault |
| `resolve` / `void` / `claim` (specs 0004, 0007) | keeper / anyone | multi outcome winner `0..n-1`, void refund, payout, unchanged in shape |

**API surface**:
| Endpoint | Method | Key inputs | Key outputs | Auth | Key errors |
|---|---|---|---|---|---|
| `/api/tx/build` (spec 0004) | POST | `buy`/`sell`, outcome, amount, `min_*` | unsigned tx | Privy session | 409 not tradeable |
| `/api/tx/execute` (spec 0004) | POST | user signed tx | submitted sig | Privy session | 422 slippage exceeded |
| `/api/markets/[id]` | GET | market id | per outcome odds (sum to 1) from the mirror, the user's positions and P and L | public; positions need session | 404 |
| `/api/portfolio` | GET | user (session) | positions, value, unrealized and realized P and L, claimable, trade history | Privy session | 401 |

**Value sourcing**:
| Action | Value produced | Source |
|---|---|---|
| Odds per outcome | price per outcome | on chain reserves, inverse form `(1/r_i)/sum(1/r_k)`, mirrored, largest remainder normalized to sum 1 |
| Buy | shares out | the ratio product buy formula (AC-2), floor rounded; fails below `min_shares_out` |
| Sell | proceeds, realized P and L | the sell curve solver (AC-3) versus cost basis; fails below `min_proceeds` |
| Cost basis removed | realized basis | on chain `sell`, mirrored to `trades.cost_basis_removed` |
| Unrealized P and L | value now minus cost | `positions.shares * current_price - cost_basis`, read time |
| Realized P and L | realized gains | `trades.cost_basis_removed` and proceeds plus `claims`/`refunds`, read time |
| Solvency | shortfall or surplus | the shared vault against `e_max` over `n` from user held shares (spec 0004) |
| Seed reserves | initial `r_j` and `e_max` | `FACTORY_SEED_LIQUIDITY`/`COMMUNITY_SEED_LIQUIDITY` split equally across `n` |

**Key invariants**:
- `k = product r_j` is preserved by every trade; the marginal prices sum to 1 (exactly, after largest remainder in the mirror) and each is the outcome's probability; `n = 2` is exactly spec 0004.
- The product of reserves is never computed directly (overflow); pricing uses the inverse form and trades use the ratio product form, u128 fixed point, floor rounding in the vault's favor, byte identical Rust and TypeScript.
- Selling uses the sell curve, not spot times shares; cost basis is only for refunds and exposure.
- The shared vault is the sole counterparty and never goes short; `e_max` bounds worst case exposure over all `n` outcomes, computed from user held shares.
- Reserves are floored and divisions guarded, so no divide by zero or underflow near certainty.
- Depth decay is a uniform, price preserving reserve scale; there is no non trade price movement.
- Portfolio values and analytics are read time only (except the mirrored `current_price`).

**Security model**: users trade only their own positions; session keys are scoped to buy and sell (spec 0004); the user is their own fee payer. The slippage guard and depth cap are enforced on chain, so a client cannot bypass them. `resolve` and `void` stay keeper and oracle gated (specs 0004, 0007). No real money on devnet; `fee_bps` is 0.

**Configuration required**:
- `MAX_TRADE_DEPTH_FRACTION` (spec 0004's per trade cap), `MAX_SLIPPAGE_BPS` (the client's default suggested `min_*`), `RESERVE_EPSILON` (the reserve floor), and the fixed point scale (from `curve.rs`).
- Reuses spec 0004: the keeper, the shared vault and its seed liquidity, session keys, `collateral_mint`. `fee_bps` 0 (spec 0011).

**Critical test scenarios**:
- Binary reduction: a 2 outcome market's buy, sell, and price are exactly spec 0004's (existing cross tests pass unchanged), verifies AC-1, AC-2, AC-3.
- Multi outcome: on a 3 outcome market, buying outcome 0 raises its price and lowers 1 and 2, and the mirrored prices sum to exactly 1, verifies AC-1, AC-2, AC-9.
- Sell curve: selling part of a position returns the sell curve proceeds (not spot times shares) with real profit or loss and pro rata cost basis, verifies AC-3, AC-11.
- Overflow and parity: an `n = 8` market with large reserves prices and trades without overflow, and `curve.rs` and `cpmm.ts` agree bit for bit, verifies AC-1, AC-8.
- Slippage: a buy that would fill worse than `min_shares_out` reverts, verifies AC-4.
- Solvency over n: a profitable early sell on a 3 outcome market draws from the vault, and the vault never goes short across settles, verifies AC-5.
- Near certainty: driving one outcome's reserve toward 0 never divides by zero or underflows a sell, verifies AC-6.
- Depth decay: a uniform scale toward `resolve_at` leaves the marginal prices unchanged, verifies AC-7.
- Portfolio: positions, unrealized and realized profit and loss, claimable, and history all compute at read time, verifies AC-10, AC-11.

## Build plan

Ordered as a thickening Tracer Bullet slice on spec 0004's binary loop.

1. Program: extend `curve.rs` to `n` reserves, the pinned FPMM math (inverse form price, ratio product buy, sell curve solver, invariant `k`, reserve epsilon floor, uniform depth decay, floor rounding), reusing and generalizing the TikTok-Battle-Bet curve; LiteSVM tests for the binary reduction, sum to 1, the `n = 8` overflow boundary, and the reserve to 0 guard. Satisfies **AC-1**, **AC-2**, **AC-3**, **AC-6**, **AC-7**, **AC-8**.
2. Program: `e_max` and per trade exposure over `n` from user held shares, with a solvency invariant test across outcomes and profitable early sells. Satisfies **AC-5**.
3. Program: the max slippage guards, the depth cap, the non tradeable checks, and `sell` emitting `cost_basis_removed`. Satisfies **AC-4**, **AC-11**, **AC-15**.
4. Program: `resolve`, `void`, `claim` on the `n` outcome market and the `n` slot `Position` (specs 0004, 0007). Satisfies **AC-12**.
5. Data and engine: add `trades.cost_basis_removed`; mirror the `n` reserves and `price_ticks` per outcome at finalized commitment, with the largest remainder sum to 1 normalization. Satisfies **AC-9**, **AC-10**, **AC-11**.
6. Web: the buy and sell ticket for `n` outcomes with live odds, price impact, the slippage control, and the session key flow. Satisfies **AC-2**, **AC-3**, **AC-4**, **AC-15**.
7. Web: the portfolio (positions, value, unrealized and realized P and L, claimable, history). Satisfies **AC-10**, **AC-11**.
8. `cpmm.ts`: byte mirror the `n` outcome math (u128 clamped) and cross test against `curve.rs`; then flip the multi outcome gates (`FACTORY_MAX_OUTCOMES`, community `range`/`category`). Satisfies **AC-8**, **AC-13**, **AC-14**.

## Consequences

**Positive**:
- Multi outcome markets price and trade like the proven binary one, on pinned, overflow safe, cross tested math, so the money core grows without new invention or a rewrite.
- The slippage guard and full portfolio make trading safe and legible: real gains and losses, protection from bad fills, and a clear view of positions, history, and results.
- Solvency holds across all outcomes through the one shared vault and a well defined `e_max`; shipping this unblocks multi outcome markets for the factory and templates.

**Negative / tradeoffs**:
- The `n` reserve FPMM math is genuinely new work versus the binary case (an `n-1` fold ratio product for buys, a fixed point solver for sells), and keeping it byte identical across Rust and TypeScript with pinned rounding and order is demanding and rests on the cross tests.
- A market with many thin outcomes has noisier prices and thinner per outcome depth at higher `n`; seeding and decay mitigate it but do not remove it.
- Worst case exposure over `n` ties up more vault liquidity per market, so the utilization cap limits how many multi outcome markets can be open.
- Limit orders and deeper liquidity are deferred, so early trading is pure AMM against the curve; a large trade moves the price more than an order book would.

**Neutral**:
- Fees, the creator share, and user provided liquidity are spec 0011; `fee_bps` is 0 here, and 0012 must keep the marginal price summing to 1 (tradeable prices straddle after in curve fees).
- The pm-AMM upgrade remains a later option (spec 0004 flagged it); this CPMM is the working base.
- Live push of odds is spec 0012; this spec mirrors by polling like spec 0004.

## Follow-up

- [ ] Verify TikTok-Battle-Bet's `curve.rs` binary curve is exactly this complete set FPMM before generalizing, and keep the binary reduction cross test green.
- [ ] Reconcile the forward references: specs 0004, 0007, 0008, 0009 say "spec 0011" for multi outcome pricing; it is this spec, 0010. `/sync` or the next edit should fix those pointers.
- [ ] Limit orders are deferred; revisit only if AMM only trading proves insufficient (not standard for an AMM prediction market).
- [ ] The pm-AMM deeper liquidity upgrade is a later option (spec 0004's flag); evaluate once real volume and thin market noise are measured.
- [ ] User provided liquidity (deposit and withdraw, LP depositors earn the majority of the fee) is spec 0011.
- [ ] Tune `MAX_SLIPPAGE_BPS`, `MAX_TRADE_DEPTH_FRACTION`, `RESERVE_EPSILON`, and the seed split against real devnet trading.

## Rationale

Reasoning, options, and references: see [rationale.md](rationale.md).
