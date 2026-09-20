# 0010. Trading, pricing and positions, decision record

Reasoning for [index.md](index.md). This file is the why.

## Context

Spec 0004 proved the walking skeleton: a binary market with a trade driven constant product market maker, a mark to market sell with real profit and loss, one shared liquidity vault, and a signed data resolution. It deliberately left three things thin: pricing works only for two outcomes, there is no user facing slippage protection, and there is no real portfolio. This spec is the full trading core that closes those gaps.

Forces:
- **Reuse the proven money core.** TikTok-Battle-Bet's `curve.rs`, `cpmm.ts`, vault, cost basis, and mark to market sell are cross tested and already run in spec 0004. The multi outcome step should extend that curve, not replace it, so the dangerous money code stays on proven ground.
- **Multi outcome is required.** The data model (spec 0002) and resolution (specs 0002 AC-12, 0007) already support 2 to 8 outcomes, and both the AI factory (0008) and community templates (0009) will need multi outcome markets once pricing exists. Pricing is the missing piece.
- **Safety for the trader.** A pure AMM fills at the current curve price, so a thin market or a front run can give a bad fill; the user needs a max slippage guard.
- **Solvency across outcomes.** The one shared vault must stay solvent when the worst case payout is spread across `n` outcomes, not just two.
- **Legibility.** A trader needs to see positions, current value, unrealized and realized profit and loss, what is claimable, and their history.
- **Purely trade driven.** World events have no live model price, so pricing stays trade driven with only a depth decay toward resolution, never an oracle re anchoring (spec 0004).

Out of scope by decision: limit orders and the deeper liquidity pm-AMM upgrade (a later step, not standard for an AMM), and user provided liquidity (spec 0011).

## Options considered

### Option 1: extend the binary CPMM to n outcomes

Generalize spec 0004's constant product curve to 2 to 8 reserves, keep mark to market selling and the shared vault, add a max slippage guard and a full portfolio.

**Pros**:
- Reuses the proven, cross tested curve, vault, cost basis, and sell; the binary case is unchanged and its tests still hold.
- The price formula reduces exactly to the binary one, so there is one curve, not two.
- Keeps the single shared vault as the solvency mechanism.

**Cons**:
- The `n` reserve product price and the buy swap math are more work than the binary case and must stay byte identical across Rust and TypeScript.

### Option 2: LMSR for multi outcome (the WAGR pattern)

Use a log market scoring rule for `n` outcomes.

**Pros**:
- Natural for many outcomes, with a bounded loss the operator sets.

**Cons**:
- New code, not from TikTok-Battle-Bet, and a different solvency model than the shared vault, so it rewrites the proven money core and the vault accounting; the engineer chose the CPMM extension.

### Option 3: the pm-AMM upgrade now

Ship the deeper liquidity pm-AMM curve as the multi outcome step.

**Pros**:
- Deeper liquidity and a better curve shape.

**Cons**:
- The most new code and complexity, in a single GA feature; spec 0004 flagged pm-AMM as a later upgrade, and doing it now is premature before real volume shows it is needed.

### Option 4: stay binary, defer multi outcome

Keep only two outcome markets for now.

**Pros**:
- The least work.

**Cons**:
- The data model and resolution already support 2 to 8, and the AI factory and community templates need multi outcome markets; deferring blocks the product.

## Rationale

Option 1 extends the money core the engineer already trusts. The multi outcome price `price_i = (prod_{j != i} r_j) / sum_k (prod_{j != k} r_j)` is equivalently `price_i = (1/r_i) / sum_k (1/r_k)`, so each price is the outcome's probability, the prices sum to 1, and for two reserves it is exactly spec 0004's `r_other / (r_yes + r_no)`; the binary market and its cross tests are untouched. The shared vault stays the solvency mechanism, now reserving worst case exposure across all `n` outcomes, so the proven accounting generalizes rather than being replaced. The max slippage guard (a minimum shares out on a buy, a minimum proceeds on a sell, enforced on chain) answers the trader safety force cheaply, and the read time portfolio answers legibility without storing derived values (spec 0002). Option 2 (LMSR) is rejected because it rewrites the money core and changes the solvency model the vault is built on; Option 3 (pm-AMM) is premature complexity that spec 0004 already deferred; Option 4 blocks the multi outcome markets the factory and templates need. Limit orders are not standard for an AMM prediction market and are deferred, and user provided liquidity is spec 0011, keeping this feature the full standard AMM trading experience and nothing more.

The cross check surfaced that the first draft pinned only the marginal price, not the trade math, so the pricing section now pins the full complete set FPMM: the invariant `k = product of reserves`, the ratio product buy (each factor in `(0,1]`, so no u128 overflow, unlike the raw product which overflows at about five outcomes), the fixed point sell solver under `p < min reserve`, floor rounding in the vault's favor, and a single pinned scale and operation order so `curve.rs` and `cpmm.ts` stay byte identical. Solvency is the same shared vault, with `e_max` an explicit worst case over the `n` outcomes computed from user held shares, so a uniform, price preserving depth decay cannot breach it. Realized profit and loss needed an exact `cost_basis_removed` from the on chain sell (mirrored into `trades`), because it is not reconstructable from replayed trades (spec 0002 AC-14). A numbering note: this is feature 11, which is spec 0010, and it is what the earlier specs call "spec 0011" when they defer multi outcome pricing; shipping 0010 unblocks those gates.

## References

**Project sources** (verifiable):
- Your local `TikTok-Battle-Bet`: `curve.rs` and `cpmm.ts` (the constant product math to extend), the shared liquidity vault, per side cost basis, the mark to market sell, and the buy and sell session keys.
- [spec 0002](../0002-data-model/index.md): `positions`, `trades`, `price_ticks`, `market_outcomes` (2 to 8 outcomes, per outcome price and pool), all derived values computed at read time.
- [spec 0004](../0004-core-betting-loop/index.md): the binary trade driven CPMM, mark to market sell, the shared vault and `e_max`, the mirror at finalized commitment, the session keys, and the fee payer model.
- [spec 0007](../0007-resolution-refunds-failure-safety/index.md): resolve, void, claim and settle for the `n` outcome market.
- [spec 0011](../0012-...): fees, the creator share, and user provided liquidity (later).

**Practices and standards**:
- Constant product market maker pricing, generalized to `n` outcomes (price proportional to the inverse reserve, normalized).
- Mark to market selling with real profit and loss, like Polymarket.
- Slippage protection via an on chain minimum out, standard for AMM trading.
- Derived at read time portfolio and analytics, never stored (spec 0002 invariant).
