# 0007. Resolution, refunds and failure safety, decision record

Reasoning for [index.md](index.md). This file is the why.

## Context

The core betting loop (spec 0004) proved one binary market can resolve from a signed data attestation and refund on a keeper void, and the data feeds spec (spec 0006) proved the oracle can fetch a bound free source on demand, take a guarded median, and freeze an event snapshot. What neither pins down is the orchestration and the failure safety around settlement once there are many markets of many types resolving from flaky free feeds: how each market type settles, what happens across a day of retries when a free feed is down, and above all what stops a market from hanging open with a user's money locked when the keeper or engine dies.

Forces at play:
- **Liveness, no stuck funds.** The hard requirement is that no market ever stays open: a bettor always gets a payout or a full refund, even in the worst operational failure. Devnet is play money, but the design must hold for real money on mainnet, where locked funds are a breach of trust.
- **Free feed reality.** Free public feeds (GDELT, CoinGecko, Binance, DIA, USGS and the rest) glitch, rate limit and lag routinely. Settlement must be patient enough to ride out a transient outage and still resolve, yet bounded enough to give up and refund rather than wait forever.
- **Money correctness and solvency.** Refunds and payouts must be exact, and the shared liquidity vault must stay solvent through both a normal settle and a mass void.
- **Pure data determinism.** Resolution must come from free data with no model judge, and be reproducible, so a dispute is settled by re running the query, not by an opinion.
- **Reuse over invention.** A working settle, a void with cost basis refund, a permissionless claim and vault reconciliation already exist in TikTok-Battle-Bet; the dangerous money code should start from that proven base, not a rewrite.

A note on the baseline: TikTok-Battle-Bet's keeper voids stale markets on a 2 minute off chain sweep but has no on chain dead man switch; its resolve and void are both hard gated to the keeper. That is acceptable when one hosted keeper always restarts, but it does not meet the stronger no stuck market guarantee set here, so this spec adds a trustless backstop the baseline lacks.

Dependency: this spec's build assumes the spec 0004 program (resolve, void_market, claim, settle_market, cost basis, vault) and the spec 0006 oracle read path exist; both are specced (Proposed) and precede this in the Tracer Bullet order.

## Options considered

### Option 1: off chain ladder, reused on chain settle core, a new permissionless timeout void, and an orphan sweep

The engine runs a resolve then retry then void ladder that classifies failures (transient retries to a grace deadline, terminal voids at once). The on chain settle reuses TikTok-Battle-Bet's shared `settle_market`, `void_market` and `claim`. A new permissionless `force_void`, gated only on the on chain clock, plus a chain reading orphan sweep, provide liveness; a flagged price resolution gets a short admin hold before submit.

**Pros**:
- Three independent liveness layers (keeper grace, orphan sweep, permissionless 72h void), so nothing can stay stuck.
- Reuses proven, cross tested money code, so the risky path starts from working ground.
- Pure data, deterministic, reproducible, multi outcome ready, patient but bounded.

**Cons**:
- Adds a new permissionless on chain surface to audit, and more off chain machinery to operate.

### Option 2: keeper only void, no permissionless backstop (the TikTok-Battle-Bet baseline)

Reuse TikTok-Battle-Bet exactly: a keeper ladder plus a periodic sweep, with resolve and void both keeper gated, and no `force_void`.

**Pros**:
- Simplest, smallest on chain surface, matches the reused repo one to one.

**Cons**:
- A permanently dead keeper leaves markets open and funds locked forever, which fails the no stuck market guarantee; there is no trustless recovery.

### Option 3: an on chain optimistic dispute window (UMA style)

Add a bonded challenge window before payout, so a wrong resolution can be disputed and overturned.

**Pros**:
- Strongest guard against a single bad resolution.

**Cons**:
- Adds delay to every payout, a bonding and dispute mechanism to build and secure, and effectively a human or model judge in the loop, contrary to the pure data determinism required; unnecessary when resolution is already reproducible from a frozen snapshot.

### Option 4: void eagerly on any feed failure (no retry ladder)

One attempt at `resolve_at`; on any failure, void immediately.

**Pros**:
- Fastest refunds, simplest logic.

**Cons**:
- Free feeds glitch constantly, so eager voiding would void many markets that a few minutes of patience would resolve, wasting markets and frustrating bettors; it ignores the availability first resolution chosen in spec 0006.

## Rationale

Option 1 is the only one that satisfies all the forces. The patient exponential ladder to a 24h grace answers the free feed reality (ride out an outage, then bound the wait), while the terminal versus transient split voids a malformed market at once instead of wasting the window on a problem retries cannot fix. The reused shared settle core, cost basis refund and vault reconciliation answer money correctness and reuse, so the risky code starts proven. The new permissionless `force_void` answers the liveness force that the baseline (Option 2) cannot: a market cannot stay open past 72h even if the keeper and engine are gone, and because a void only refunds, and only after a deadline far past the keeper grace, opening it to the public is safe. Pure data determinism plus the frozen snapshot make Option 3's dispute machinery unnecessary and its judge in the loop unwanted. Option 4 is rejected because eager voiding fights the availability first resolution and would void resolvable markets.

On the flagged price resolution, the engineer chose auto resolve and mark flagged, expecting an admin could void afterward. The reused settle core makes a resolved market terminal (a second finalize is blocked to prevent a double payout), so an admin cannot void after resolve. To honor the intent (liveness by default, plus an admin brake on a bad print) within that invariant, a flagged resolution holds for a short 6h admin window before submit; unflagged resolutions submit at once. This keeps liveness for the common case and gives real recourse for the rare flagged case, all inside the 24h grace and the 72h backstop. The engineer can instead choose pure auto resolve with no hold, accepting that a flagged print is then irreversible.

Multi outcome settlement is made general from day one even though only binary markets trade until spec 0010 adds multi outcome pricing, because generalizing the evaluation and the winning obligation now is cheap and avoids reshaping the money path later, matching the domain agnostic ethos of specs 0002 and 0004.

## References

**Project sources** (verifiable):
- Your local `TikTok-Battle-Bet`: the shared `settle_market`, the `void_market` cost basis refund, the permissionless `claim`, the `LpVault` reconciliation, the `voidStaleMarkets` orphan sweep, and the absence of an on chain dead man switch that motivates `force_void`.
- Your local `Solana-Stock-Comparison`: `confirmByPolling` and `sendAndConfirmByPolling` with the persist signature before broadcast idempotency, and the exponential backoff BullMQ ladder plus the `FAUCET_STALE_MS` deadline void that model the retry ladder and the orphan expiry.
- [spec 0002](../0002-data-model/index.md): markets, outcomes with `win_comparator`, resolutions, refunds, claims, and the status set.
- [spec 0004](../0004-core-betting-loop/index.md): resolve, void_market, claim, settle_market, cost basis, and the shared liquidity vault.
- [spec 0006](../0006-data-feeds-pull-oracle/index.md): on demand fetch at `resolve_at`, the guarded price median, the frozen event snapshot, and the large spread flag.

**Practices and standards**:
- Idempotency keys for money operations (persist the signature before broadcast; a retry is a chain status check).
- A permissionless timeout void as a dead man switch for liveness.
- Pure data, deterministic, reproducible resolution over a model judge.
- Availability first resolution: resolve on whatever fresh data exists, void only when nothing does.
