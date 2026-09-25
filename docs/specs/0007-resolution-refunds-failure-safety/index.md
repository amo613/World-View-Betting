# 0007. Resolution, refunds and failure safety

**Date**: 2026-09-19
**Status**: In Progress

## Summary

This is the settlement and safety layer that sits on top of the program from spec 0004 and the oracle read path from spec 0006. It defines how a market of any type settles from its bound free feed (exactly one outcome wins, or the market voids), and what happens when a free feed is flaky or the keeper dies. When resolution fails for a transient reason it retries on a patient schedule for a day, then voids and refunds; when it fails for a terminal reason (the value matches no outcome or several, or a past data gap cannot be backfilled) it voids at once. Refunds return each position its net cost basis, reconciled against the shared liquidity vault exactly like a normal settle. The core guarantee is that no market ever stays open: the keeper resolves or voids within a day, a single background sweep drives any market it missed, and past a hard 72 hour on chain deadline anyone at all can permissionlessly void and refund a stuck market, straight from the program, even if the whole engine is dead.

## Requirements

**User stories**:
- As a bettor, I want every market to settle correctly from real data, and if it cannot, I want my money back in full, never locked in a market that hangs open.
- As the team, I want settlement to be deterministic, reproducible and solvent, and I want a market to be impossible to leave stuck open even if a free feed stays down or the keeper process never comes back.

**Acceptance criteria** (the contract):
- **AC-1**: At `resolve_at` the engine evaluates the on demand fetched value or category (spec 0006) against each outcome's `win_comparator` (`gt`, `gte`, `lt`, `lte`, `range`, `category`, spec 0002). Exactly one matching outcome wins; zero or more than one match voids the market (`ambiguous_resolution`). A categorical catch all outcome matches only when no enumerated category matched. The same algorithm covers binary, multi outcome (2 to 8), threshold, contiguous range and categorical markets.
- **AC-2**: Outcome win conditions are validated at market creation to partition the observable space, in one canonical form: a numeric market uses contiguous half open `range` buckets `[win_lo, win_hi)` with a null `win_lo` for the open low end and a null `win_hi` for the open high end, adjacent buckets sharing the boundary (bucket `[a, b)` then `[b, c)`), no `gt`/`gte`/`lt`/`lte` mixed in (they are normalized to two range buckets); a categorical market enumerates a closed set of `category` outcomes plus exactly one catch all outcome. A market that does not partition the space (a gap or an overlap at a boundary) is rejected and not opened. A zero or multi match at resolve therefore means data or binding corruption, not normal operation, and voids.
- **AC-3**: The resolve then retry then void ladder classifies failures. A transient failure (the bound source is unreachable, or no price source is fresh so there is no quorum, spec 0006 AC-6) retries on exponential backoff (about 1m, 5m, 15m, 1h, then hourly) until `resolve_at + RESOLUTION_GRACE_SECS` (24h), then voids (`void_non_resolvable`). A terminal failure voids immediately with no retries: zero or multi match (`ambiguous_resolution`), an invalid binding, or a WebSocket ingestion gap over the resolution window that a single REST backfill cannot repair (`feed_gap`, per spec 0006 AC-9, since waiting cannot un gap a past window). A successful resolve ends the ladder.
- **AC-4**: A resolve carries the Ed25519 attestation from spec 0004 (`GEVATT1` domain over `domain_tag || program_id || market || winning_outcome || observed_value || observed_at`), verified on chain against `Config.oracle_pubkey`, callable only at or after `resolve_at`, with `observed_at` inside the inherited staleness window. `observed_at` is anchored to `resolve_at` (the value is fetched as of `resolve_at`, per spec 0006 AC-4: historical or close endpoints for prices, the frozen cutoff for events), so a resolve that succeeds late in the grace window still carries a valid `observed_at` and is not rejected as stale; `ORACLE_MAX_STALENESS_SECS` therefore bounds anchor and clock skew, and operators keep it at or above the grace so a late resolve is always admissible. `observed_value` is a fixed point `i64` at the binding's declared scale (`oracle_bindings.params.scale`), and `win_lo`/`win_hi` compare at that same scale; a categorical resolve sets `observed_value` to the winning category ordinal and is trusted through `winning_outcome` plus the frozen snapshot, not the integer. `winning_outcome` may be any valid index `0..outcome_count-1`. No language model is ever in the resolution path.
- **AC-5**: A void refunds each position its net cost basis (per outcome, net of fees, reduced pro rata with floor rounding by any prior sells, spec 0004). The shared settle core reconciles the liquidity vault with obligation equal to the on chain `Market.cost_basis_total` aggregate (maintained on every buy, sell and void, reused from TikTok-Battle-Bet): the market pot covers what it can, the vault covers any shortfall and keeps any surplus, identical to a resolve settle, and the worst case exposure reserved at open already provisions the void case. No position is refunded more than its cost basis. A resolve with zero winning shares outstanding is a valid case: obligation is 0, the whole pot is surplus to the vault, and losing positions still close through `claim`. Fees already paid are not refunded (fees are 0 on devnet; the fee on void rule is spec 0011).
- **AC-6**: A winner payout (winning outcome shares one for one from the pot) and a void refund (net cost basis) are both pulled through the permissionless `claim`: anyone may crank it, funds always go to the fixed position owner and rent to the fixed rent payer, and it is idempotent (a repeat crank is a no op). A winner payout mirrors to `claims`, a void refund mirrors to `refunds`, split on whether the market is `resolved` or `voided`. There is no cranker bounty on devnet.
- **AC-7**: Once `now >= resolve_at + Config.force_void_timeout_secs` (72h) on the on chain Clock, anyone may call the permissionless `force_void`, which voids and refunds the market with no keeper authority and no oracle signature (`timeout_void`). The program enforces a minimum on `force_void_timeout_secs`, and the engine verifies at startup that `force_void_timeout_secs > RESOLUTION_GRACE_SECS`, so a public void can never open during the keeper's legitimate retry window and a healthy keeper always finishes first. The path is trustless: anyone can build and submit `force_void` (and `claim`) directly against the published program and IDL with any wallet and any RPC, so the guarantee does not depend on the team's web app, Privy or engine being alive.
- **AC-8**: A single keeper sweep on a fixed cadence is the one driver of the settlement path. It reads market state from chain and finds every market past `resolve_at` not yet `resolved` or `voided`, including markets this process never tracked (crash or redeploy safe), and hands each to exactly one ladder worker under a per market lease; a market with a live lease, a future `next_retry_at`, or an active hold is skipped, so the sweep never races the ladder nor bypasses a hold. The ladder is the sole submitter of `resolve` and `void` for a market. After a resolve or void the engine cranks the outstanding cost basis refunds so no collateral is stranded, and a bounded watchdog re cranks unclaimed winner payouts up to `CRANK_MAX_ATTEMPTS`. The permissionless `force_void` is the trustless backstop if the whole engine is down.
- **AC-9**: A price resolution flagged for a large source spread (spec 0006 AC-6) is not submitted at once; the market enters a persisted hold (`markets.hold_until` = now + `FLAGGED_REVIEW_SECS` (6h), `markets.hold_kind = flagged_review`, the flagged attempt recorded in `resolution_attempts` with `result = held`), crash safe and visible to the sweep and the admin UI. During the hold an admin may void the market (`admin_void`); an admin void that lands before the deadline deterministically wins over the expiry auto resolve. If the admin approves or the window elapses with no action, the engine resolves on the median (re evaluated deterministically) and records `resolutions.flagged = true` with the reason. All unflagged resolutions submit immediately. A resolved market is terminal, so admin recourse for a flagged print exists only inside this hold, before submit.
- **AC-10**: A `suspended` market does not auto resolve or auto void, whether it was suspended before `resolve_at` or mid ladder: suspending pauses the ladder (stops retries and any pending submit or auto resolve) and holds for an admin decision (resolve, void or un suspend), recorded as `markets.hold_kind = suspended`. The permissionless `force_void` timeout still applies, so even an abandoned suspended market cannot stay open past `resolve_at + force_void_timeout_secs`.
- **AC-11**: Every resolve, void, force_void and claim submission persists its signature before broadcast and confirms by polling at confirmed or finalized commitment (never `signatureSubscribe`), so a retry is a chain status check, never a double action. A `MarketFinalized` class error is treated as a prior attempt that already landed: the engine reconciles the actual reason and outcome from the transaction that landed (not from local intent), because a keeper void and a permissionless `force_void` can race. The on chain double finalize guard makes resolve and void terminal and mutually exclusive.
- **AC-12**: Every resolution attempt (success, transient failure, terminal failure, held) is recorded in `resolution_attempts` with its attempt number, time, failure kind and next retry time. The final resolve or void writes the `resolutions` row (winning outcome or null, observed value or category, the frozen snapshot reference, and the oracle signature only for a signed resolve; the attestation columns are nullable so a signature less void can write its audit row) with a `void_reason` on a void, and each affected position gets one `refunds` row, made idempotent by a unique `tx_sig`. A resolution is reproducible: a disputer re running the frozen query gets the same winner (spec 0006 AC-7).
- **AC-13**: Void reasons have a fixed `u8` encoding and a per caller allowlist the program enforces: `1 void_non_resolvable`, `2 ambiguous_resolution`, `3 admin_void`, `4 timeout_void`, `5 feed_gap`. The keeper `void` may set 1, 2, 3 or 5; `force_void` hardcodes 4 and takes no reason argument; the program rejects any out of range or disallowed code. (`oracle_failure` from spec 0002 is deprecated in favor of `void_non_resolvable` and is never emitted.)
- **AC-14**: The market account rent is reclaimed by a permissionless `close` once every position is cleared (all shares redeemed or refunded), with the rent sent to a fixed recipient (the treasury), so a dead keeper never strands the market account. User funds are always recoverable independently through the permissionless `claim`.

## Options considered

Reasoning and alternatives: see [rationale.md](rationale.md).

## Decision

**Chosen option**: Option 1: an off chain resolve then retry then void ladder with failure classification, driven by a single sweep with a per market lease, on top of the on chain shared settle core reused from TikTok-Battle-Bet (`resolve`, `void`, `claim`), extended with a new permissionless Clock gated `force_void`, a permissionless `close` for rent, and a short persisted admin hold for flagged price resolutions.

**Implementation skills**: `solana-dev` (`solana-foundation/solana-dev-skill`, `.agents/skills/solana-dev/`) · `axum-web-framework` (`manutej/luxor-claude-marketplace`, `.agents/skills/axum-web-framework/`) · `drizzle-orm-patterns` (`giuseppe-trisciuoglio/developer-kit`, `.agents/skills/drizzle-orm-patterns/`) · `postgres` (`timescale/pg-aiguide`, `.agents/skills/postgres/`)

## Rationale

Reasoning: see [rationale.md](rationale.md).

## Feature design

**Boundary with specs 0004 and 0006** (so this spec adds, never repeats):
- Spec 0004 owns the on chain `resolve` (Ed25519 attestation verify), `void`, `claim` and the shared `settle_market` vault reconciliation, plus per outcome cost basis, proven for one binary market.
- Spec 0006 owns the oracle read path: the on demand fetch anchored to `resolve_at`, the guarded price median, the frozen event snapshot, and signing the attestation.
- Spec 0007 (here) owns the orchestration and safety on top: the settle evaluation across every market type, the single driver retry then void ladder with deadlines, the permissionless timeout void and rent close, the orphan sweep, the flagged and suspended holds, the reason encoding, and the attempt and refund audit trail.

**Resolution evaluation (settle rules for every market type)**: fetch the observed value or category on demand, anchored to `resolve_at` (spec 0006). Encode a numeric value as a fixed point `i64` at the binding's `params.scale`. For each outcome apply its `win_comparator`: a numeric market is a set of contiguous half open `range` buckets (AC-2), so exactly one bucket contains the value; a categorical market matches the value against each `category`, and the single catch all outcome matches only when none did. Collect the matches: exactly one is the winner (`resolve` with that index), zero or more than one is a terminal ambiguity (`void`). Because AC-2 forces a well formed market to partition the space, a well formed market always yields exactly one match on a real value; ambiguity means corruption. Multi outcome settlement (2 to 8) works from day one; multi outcome CPMM pricing is spec 0010, so only binary markets trade until then, but the settlement path is already general.

**The ladder (failure classification, single driver)**:
- One sweep is the sole driver. It reads chain state, finds markets past `resolve_at` not yet terminal, and leases each to one ladder worker; it skips any market with a live lease, a future `next_retry_at`, or an active hold. This single writer model stops the sweep and the ladder from both driving a market, which would race on `resolution_attempts` and could bypass the flagged hold.
- At `resolve_at`, the leased worker attempts: fetch anchored to `resolve_at`, evaluate, sign, submit `resolve`.
- Transient failure (source unreachable, no fresh price quorum): retry on exponential backoff, capped hourly, until `resolve_at + RESOLUTION_GRACE_SECS` (24h). On expiry, submit keeper `void` (`void_non_resolvable`).
- Terminal failure (zero or multi match, invalid binding, or an unbackfillable ingestion gap over the window): submit keeper `void` at once (`ambiguous_resolution` or `feed_gap`), no retries. A gap gets one REST backfill attempt first (spec 0006 AC-9); waiting cannot recover a missed past window.
- The ladder reuses the exponential backoff, the persist signature before broadcast, and the confirm by polling patterns from Solana-Stock-Comparison, and writes one `resolution_attempts` row per attempt.

**Liveness (no market stuck open), three layers**:
1. The keeper's own ladder resolves or voids within the 24h grace.
2. The single sweep reads chain state, catches any market past `resolve_at` not yet terminal (including markets this process never tracked), and drives it; after settling it cranks refunds and re cranks unclaimed payouts (bounded).
3. The permissionless `force_void`: any wallet may void and refund once `now >= resolve_at + force_void_timeout_secs` (72h) on chain, no authority, no signature, straight from the program and IDL with any RPC. The program floors the timeout and the engine checks `force_void_timeout_secs > RESOLUTION_GRACE_SECS`, so a healthy keeper always finishes first, and a void only refunds (no one is mis paid), so opening it to the public is safe.

**Flagged and suspended holds (persisted, crash safe)**:
- A flagged price resolution (large spread, spec 0006 AC-6) sets `markets.hold_until` and `hold_kind = flagged_review` and records a `held` attempt, then holds `FLAGGED_REVIEW_SECS` (6h) before submit. In the hold an admin may `void` (`admin_void`), which wins over the expiry auto resolve. On approval or timeout, resolve on the re evaluated median, marking `resolutions.flagged`. This is the only admin recourse for a flagged print, because once resolved the market is terminal.
- Suspending a market (before `resolve_at` or mid ladder) pauses the ladder and sets `hold_kind = suspended`; it holds for an admin decision; the 72h permissionless timeout still backstops it.

**Data model** (additive to spec 0002, no breaking change, honors 0002 AC-10):
- New table `resolution_attempts`: `id` BIGINT PK, `market_id` BIGINT FK, `attempt_no` INT, `attempted_at` TIMESTAMPTZ, `result` enum(`resolved`, `transient_failure`, `terminal_failure`, `held`, `voided`), `failure_kind` TEXT NULL (`feed_unreachable`, `no_quorum`, `ws_gap`, `ambiguous`, `invalid_binding`), `observed_value` NUMERIC NULL, `observed_category` TEXT NULL, `detail` JSONB NULL, `next_retry_at` TIMESTAMPTZ NULL. UNIQUE `(market_id, attempt_no)`.
- `refunds`: add `timeout_void` and `feed_gap` to `reason` (`oracle_failure` kept for compatibility, deprecated, never emitted); add a UNIQUE constraint on `tx_sig` so re cranks and races mirror one row per claim tx.
- `resolutions`: relax `oracle_pubkey`, `oracle_signature`, `signed_payload` and `observed_at` to NULLABLE (a signature less void writes an audit row); add `flagged` BOOL default false, `flag_reason` TEXT NULL, `void_reason` TEXT NULL. This extends spec 0002 AC-5: a void may now write a `resolutions` audit row (winner and attestation null) alongside its `refunds` rows.
- `markets`: add `voided_at` TIMESTAMPTZ NULL, `hold_until` TIMESTAMPTZ NULL, `hold_kind` enum(`flagged_review`, `suspended`) NULL, and mirror `cost_basis_total` NUMERIC(20,0) from the on chain aggregate.

**State transitions** (market lifecycle over the on chain terminal states; the ladder's progress is an off chain condition in `resolution_attempts` and `markets.hold_*`, not a new stored on chain status):
- `closed` (trading stopped at `trading_closes_at`) and `now >= resolve_at`: the leased ladder runs.
  - exactly one match → `resolved` (winner set, terminal).
  - transient failure past grace → `voided` (`void_non_resolvable`).
  - terminal ambiguity or unbackfillable gap → `voided` (`ambiguous_resolution` / `feed_gap`).
  - flagged price resolution → persisted hold 6h → `resolved` (auto on median, flagged) or `voided` (`admin_void`).
- `suspended` (before or during the ladder): paused, held for admin → `resolved` / `voided`, or `force_void` at the 72h timeout.
- any non terminal market past `resolve_at + force_void_timeout_secs`: `voided` (`timeout_void`, permissionless).
- `resolved` or `voided` → permissionless `claim` settles each position (payout or refund) → permissionless `close` reclaims the market rent to the treasury once all positions are cleared.

**On chain instruction surface** (extends spec 0004; the shared `settle_market` core and the `void`/`claim` names are reused as in 0004):
| Instruction | Who | Purpose |
|---|---|---|
| `resolve(winning_outcome, observed_value, observed_at)` | keeper (Ed25519 attestation) | verify the signature, set the winning outcome `0..n`, run the shared settle core; only at or after `resolve_at`, `observed_at` in the staleness window |
| `void(reason: u8)` | keeper | run the shared settle core with obligation = `Market.cost_basis_total`, store the reason code (allowlist 1, 2, 3, 5), mark voided |
| `force_void()` | anyone (permissionless) | gated only on `Clock >= resolve_at + config.force_void_timeout_secs` (floored); same settle core, reason `4 timeout_void`; no authority, no signature |
| `claim()` | anyone (permissionless crank) | pay a winner one for one, or refund a voided position its cost basis; idempotent; funds to the fixed owner |
| `close()` | anyone (permissionless) | reclaim the market account rent to the treasury once every position is cleared |
| `update_config(...)` | admin | set `force_void_timeout_secs` (respecting the floor) and the oracle pubkey; the Config update instruction this spec relies on (owned by specs 0001/0004, referenced here) |

New `Config` field `force_void_timeout_secs` (admin updatable, program floored). New `Market` field `cost_basis_total` (maintained on buy/sell/void, from TikTok-Battle-Bet).

**API surface**:
| Endpoint | Method | Key inputs | Key outputs | Auth | Key errors |
|---|---|---|---|---|---|
| `/api/markets/[id]/resolution` | GET | market id | winning outcome or void reason, observed value, frozen snapshot ref, flagged, hold state, attempts | public | 404 |
| `/api/admin/markets/[id]/void` | POST | market id, reason | tx signature | admin (Privy session, `users.is_admin`) | 401, 409 already finalized |
| `/api/tx/build` and `/api/tx/execute` (spec 0004) | POST | instruction (`claim`, `force_void`, `close`) | unsigned tx / submitted sig | Privy session (a convenience path; the same instructions are submittable trustlessly without it) | 409 not yet eligible |

The engine's ladder and sweep are internal jobs, not public endpoints. The permissionless `claim`, `force_void` and `close` reach the chain through the spec 0004 build and execute routes as a convenience, but AC-7 requires they also be submittable directly from the program and IDL with no team infrastructure.

**Value sourcing**:
| Action | Value produced | Source |
|---|---|---|
| Resolve any market | winning outcome index | the oracle evaluation: the value fetched as of `resolve_at` (spec 0006), encoded fixed point at `oracle_bindings.params.scale`, matched against each outcome's `win_comparator` (spec 0002); exactly one match |
| Resolve | `observed_at` | anchored to `resolve_at` (spec 0006 AC-4), so late retries stay inside the staleness window |
| Void (any reason) | refund per position | `positions.cost_basis` per outcome (on chain `Position`, spec 0004), net of fees, pro rata reduced by prior sells |
| Void obligation and solvency | shortfall or surplus | the shared settle core against the liquidity vault with obligation = on chain `Market.cost_basis_total` (spec 0004, from TikTok-Battle-Bet); market pot first, vault covers the rest |
| Claim | payout or refund | winning outcome shares one for one from the pot, or the cost basis refund; from the collateral vault; mirrors to `claims` (resolve) or `refunds` (void) keyed on the claim tx |
| Force void eligibility | may anyone void now | on chain `Clock.unix_timestamp` vs `market.resolve_at + config.force_void_timeout_secs` |
| Void reason | the `u8` code | the fixed encoding table (AC-13); caller allowlist enforced on chain |
| Ladder ownership | who drives this market | the per market lease held by one sweep leased worker (no live lease and no future `next_retry_at` and no hold means the sweep may claim it) |
| Ladder state | next retry, give up | `resolution_attempts` (attempt_no, next_retry_at, result) and `resolve_at + RESOLUTION_GRACE_SECS` |
| Flagged hold | resolve or wait | `resolutions.flagged` from spec 0006, `markets.hold_until`/`hold_kind`, and `FLAGGED_REVIEW_SECS` |

**Key invariants**:
- Exactly one outcome wins or the market voids; a resolution is never partial or wrong by construction (AC-1, AC-2).
- A void refunds exactly cost basis, with obligation = `Market.cost_basis_total`; the vault covers the delta; no position is ever over refunded; obligation 0 is a valid case.
- `resolve` and `void` are terminal and mutually exclusive (double finalize guard); every submission is idempotent (signature persisted before broadcast; `MarketFinalized` reconciles the landed reason and outcome from chain).
- Exactly one driver acts on a market at a time (the leased ladder worker); the sweep never races the ladder nor bypasses a hold.
- No market stays open past `resolve_at + force_void_timeout_secs`, and `force_void_timeout_secs > RESOLUTION_GRACE_SECS` always holds (program floor plus engine startup check); the permissionless path needs no team infrastructure.
- Resolution is reproducible from the frozen snapshot (spec 0006); the ingestion cache is never a settlement input; `observed_value` is fixed point at the binding scale so two engines agree.
- No language model resolves; only a signed data attestation, or a data driven void.

**Security model**: `resolve` and `void` require `keeper_authority` (Config), and `resolve` additionally a valid, fresh oracle signature. `force_void` is permissionless but gated only on the on chain clock (past a floored deadline larger than the grace) and can only refund, never pay a chosen winner. `claim` and `close` are permissionless with fixed destinations (the position owner, and the treasury). Admin void (`/api/admin/...`) requires `users.is_admin` (spec 0002) and writes a `moderation_actions` row. The engine runs the ladder and sweep under a service role; only the keeper signs resolve and void. Devnet uses play money, so a griefer calling `force_void` late only forces an overdue market to refund, which is the intended behavior.

**Configuration required**:
- `RESOLUTION_GRACE_SECS`: keeper retry window before it voids (target 86400, 24h); the engine asserts it is strictly less than `force_void_timeout_secs` at startup.
- `RESOLUTION_RETRY_SCHEDULE`: the exponential backoff steps, target `[60, 300, 900, 3600]` then hourly to the grace.
- `FLAGGED_REVIEW_SECS`: admin hold for a flagged price resolution (target 21600, 6h).
- `STALE_SWEEP_INTERVAL_SECS`: sweep cadence (target 60 to 120).
- `CRANK_MAX_ATTEMPTS`: bound on re cranking an unclaimed payout (target 3).
- On chain `Config.force_void_timeout_secs`: the permissionless void deadline (target 259200, 72h), program floored above the grace.
- Reuses from earlier specs: the oracle Ed25519 key and keeper keypairs (spec 0001), `ORACLE_MAX_STALENESS_SECS` set at or above the grace (spec 0004), the `oracle_bindings.params.scale` per binding (spec 0002/0006), the Helius keeper lanes (spec 0001).

**Critical test scenarios**:
- Happy path: a binary GDELT market resolves on demand at `resolve_at`, the winner is paid through a permissionless `claim`, verifies AC-1, AC-4, AC-6.
- Transient then resolve: the feed is down at `resolve_at`, the ladder retries on backoff and resolves once it recovers inside 24h, with `observed_at` anchored to `resolve_at` so the late resolve is not stale, verifies AC-3, AC-4.
- Grace exhausted: the feed stays down past 24h, the keeper voids, positions refund cost basis and the vault reconciles, verifies AC-3, AC-5.
- Terminal void: a value matching zero or two outcomes voids immediately with no retry, verifies AC-1, AC-2.
- Gap void: a WebSocket gap over the window fails one REST backfill then voids `feed_gap` at once, not a 24h retry, verifies AC-3.
- Dead man switch: with the keeper offline, after `resolve_at + 72h` a wallet builds and submits `force_void` directly from the IDL and everyone is refunded, verifies AC-7.
- Orphan sweep and single driver: a market this process never tracked is found from chain and driven once (the sweep does not double drive a market the ladder already holds), verifies AC-8.
- Flagged hold: a large spread price resolution enters a persisted 6h hold; an admin void inside it refunds and wins over the expiry, admin silence auto resolves on the median and marks it flagged, verifies AC-9.
- Suspend mid ladder: suspending a market mid retry pauses it until an admin acts, backstopped by the 72h timeout, verifies AC-10.
- Idempotency and race: a resolve retried after its tx landed reconciles from chain, a keeper void racing a `force_void` yields one void whose reason is read from the landed tx, and a repeat `claim` is a no op, verifies AC-11.
- Config safety: setting `force_void_timeout_secs` below the floor is rejected, and the engine refuses to start if the grace is not smaller, verifies AC-7, AC-13.
- Multi outcome and zero winners: a 3 outcome market resolves to the single matching outcome and pays it one for one; a resolve where no one holds the winner settles with obligation 0, verifies AC-1, AC-5, AC-6.
- Audit rows: a void writes a `resolutions` audit row with null attestation columns and one idempotent `refunds` row per position, verifies AC-12.

## Build plan

Ordered as a thickening Tracer Bullet slice: stand up the substrate and the on chain settle, prove the thin resolution thread end to end on the one binary GDELT market, then thicken to validation, the permissionless backstops, the single driver sweep, and the holds.

1. Data model migration (additive to spec 0002): `resolution_attempts`; `refunds` (`+timeout_void`, `+feed_gap`, `tx_sig` UNIQUE); `resolutions` (attestation columns nullable, `+flagged`, `+flag_reason`, `+void_reason`); `markets` (`+voided_at`, `+hold_until`, `+hold_kind`, mirror `+cost_basis_total`); regenerate Drizzle and sqlx types. Satisfies **AC-12**.
2. Program: maintain `Market.cost_basis_total`, generalize `resolve` to a `0..n` winning outcome with fixed point `observed_value` anchored `observed_at`, reuse the shared `settle_market` core and `void` (with the reason `u8` allowlist), generalize `claim` to winner payout or cost basis refund (permissionless, idempotent), handle obligation 0, with LiteSVM tests for void solvency, the double finalize guard and the reason allowlist. Satisfies **AC-4**, **AC-5**, **AC-6**, **AC-11**, **AC-13**.
3. Engine: the resolve then retry then void ladder with failure classification (transient vs terminal, the gap backfill then void rule), exponential backoff to `RESOLUTION_GRACE_SECS`, persist signature before broadcast and confirm by polling, writing `resolution_attempts`; proven end to end on the one binary GDELT market. Satisfies **AC-1**, **AC-3**, **AC-11**, **AC-12**.
4. Shared crate: the win condition partition validator (canonical range buckets and the categorical catch all), applied at market creation (spec 0004 `open_market`, later the factory and templates), so a market cannot open without partitioning the observable space. Satisfies **AC-2**.
5. Program: `force_void` (permissionless, Clock gated, floored) and `close` (permissionless rent to treasury) and the new `Config.force_void_timeout_secs`, with tests for the timeout gate, the floor, and the refund. Satisfies **AC-7**, **AC-14**.
6. Engine: the single driver orphan sweep (chain read stale detection, per market lease so it never races the ladder or a hold, drive the ladder, crank refunds, bounded re crank of unclaimed payouts), plus the startup assertion that the grace is below the on chain timeout. Satisfies **AC-8**.
7. Engine and web: the persisted flagged resolution admin hold, the admin void path (with deterministic precedence over the expiry), the suspended and mid ladder hold, and the public resolution read endpoint. Satisfies **AC-9**, **AC-10**, **AC-12**.

## Consequences

**Positive**:
- No market can stay open: three independent liveness layers (keeper grace, single driver sweep, permissionless 72h void submittable straight from the program) mean a bettor always gets a payout or a full refund.
- Settlement is pure data, deterministic, reproducible and solvent, and it reuses TikTok-Battle-Bet's proven, cross tested settle core, cost basis refund and vault reconciliation, so the dangerous money code starts from working ground.
- Multi outcome settlement, the fixed point value encoding, the reason allowlist and the idempotent audit trail are all defined up front, so later domains and market types need no reshape and two engines agree on every number.

**Negative / tradeoffs**:
- `force_void` and `close` are new permissionless on chain surfaces to audit; mitigated because `force_void` can only refund (never choose a winner) and only after a floored deadline past the keeper grace, and `close` only reclaims rent after every position is cleared.
- At the 72h edge a `force_void` can land just before an in flight legitimate `resolve` confirms, so winners get a cost basis refund instead of their payout; there is no insolvency, only lost upside, and it is consciously accepted because a healthy keeper resolves long before 72h.
- A flagged price resolution can auto resolve on a thin or single source after the admin hold, an availability first tradeoff carried over from spec 0006.
- Fees paid are not refunded on a void in this spec; the fee on void rule is deferred to spec 0011 (fees are 0 on devnet, so nothing is lost yet).
- More off chain machinery to operate: the single driver ladder, the leased sweep, the attempt log and the persisted holds all add moving parts, and `ORACLE_MAX_STALENESS_SECS` must be kept at or above the grace or late price resolves are rejected.
- A mass simultaneous void event stresses the shared liquidity vault; the project seeds enough on devnet, but this is a systemic risk to model before mainnet.

**Neutral**:
- The ladder's progress and the holds are off chain state (`resolution_attempts`, `markets.hold_*`), not a new on chain market status, so the chain stays at the spec 0002 status set.
- The ladder and sweep reuse the Solana-Stock-Comparison scheduler, backoff and confirm by polling patterns; the admin UI that drives the hold and void is spec 0016.
- Multi outcome CPMM pricing (needed before multi outcome markets trade) is spec 0010; the settlement path here is already general.

## Follow-up

- [ ] Reflect the on chain `Market.cost_basis_total` field and the mirror column in spec 0002's `Market` sketch and spec 0004's program surface, so the data model and the core loop stay in step (this spec relies on the aggregate TikTok-Battle-Bet already maintains).
- [ ] Confirm `update_config` exists in the spec 0004 / spec 0001 program surface (admin sets `force_void_timeout_secs` and the oracle pubkey); add it there if missing.
- [ ] Define the `oracle_bindings.params.scale` fixed point convention once, shared by spec 0006's fetch and this spec's on chain comparison, so the `i64 observed_value` scale is authoritative in one place.
- [ ] Tune `RESOLUTION_GRACE_SECS`, the backoff, `force_void_timeout_secs` and `FLAGGED_REVIEW_SECS` against real devnet feed behavior; keep `ORACLE_MAX_STALENESS_SECS` at or above the grace.
- [ ] Consider flagging thin or single source price resolutions for the admin hold too, not only large spread ones (spec 0006 notes a single source loses outlier protection); a config toggle, off by default to preserve the availability first stance.
- [ ] Fee on void policy is spec 0011: recommend refunding fees on a void (the market never happened); spec 0011 should honor this when fees switch on.
- [ ] Mainnet: consider a small crank bounty to incentivize permissionless `claim`, `force_void` and `close` once gas is real; devnet needs none.
- [ ] Model the worst case simultaneous void load against the liquidity vault size before mainnet.
- [ ] An on chain optimistic dispute or challenge window is deliberately deferred: pure data determinism, the frozen snapshot and the admin before submit void make it unnecessary for v1; revisit only if real resolution disputes appear.
- [ ] Cross reference fixes applied with this spec: spec 0002 and spec 0006 pointed to "spec 0008" for the refund ladder (it is this spec, 0007); spec 0004 pointed to "spec 0007" for feed adapters (that is spec 0006). Later specs (advanced trading, fees) are still referenced by guessed numbers in earlier specs; `/sync` or the next `/architect` run will set the real pointers.

## Rationale

Reasoning, options, and references: see [rationale.md](rationale.md).
