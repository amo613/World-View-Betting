# 0008. LLM market factory

**Date**: 2026-09-19
**Status**: In Progress

## Summary

This is the market supply engine. A cheap, swappable language model reads the live free feeds and drafts prediction markets at scale, each one anchored to a real data source and a threshold. The model only authors the human readable parts (the question, the description, the outcome labels, and a proposed threshold value); it never resolves anything, never picks a winner, and never sets the settlement parameters, which code derives deterministically. Every draft is checked by deterministic code, not the model: the binding must be real, the outcomes must partition the space (spec 0007), the market must not already be decided by today's value, and it must not duplicate an existing one. A draft that passes is published automatically as an AI market, with no human approval in the path, because a market that is data bound, undecided today, and covered by spec 0007's automatic void and refund cannot get stuck or lock funds. An admin is only an after the fact brake (feature 16). AI markets pay the protocol fee but no creator share.

## Requirements

**User stories**:
- As the product, I want a steady stream of fresh, undecided, resolvable markets without a human writing or approving each one, so the map is always full of things to bet on.
- As the team, I want automatic publishing to be safe by construction: every published market is data bound, not already decided, within the vault's capacity, and covered by the automatic void and refund guarantee, so no human gate is needed and nothing gets stuck.

**Acceptance criteria** (the contract):
- **AC-1**: A scheduled engine job seeds market ideas from real data (the `feeds` catalog plus recent `feed_samples`, `news_items`, events and the country instability index), selects and ranks them deterministically, and excludes ideas already covered by an open market or a recent draft **before** any model call, so budget is never spent drafting duplicates. Every seed is anchored to a real feed source and metric.
- **AC-2**: A cheap, swappable model (OpenRouter, `FACTORY_MODEL`, spec 0001) authors **only** the question, description, outcome labels and a proposed threshold value, into a strict JSON shape. The settlement parameters (`resolve_at`, `trading_closes_at`, `resolution_window_secs`, and the fixed point `scale`) are derived deterministically in code from the seed's feed cadence and config, never by the model. The model never resolves, never sets a winner, and its output is untrusted data.
- **AC-3**: Every draft is validated by deterministic code: the binding names a real `feeds` row with a metric and params the spec 0006 read path understands; the outcomes partition the observable space via the **shared spec 0007 partition validator** (contiguous half open numeric ranges, or a categorical closed set plus one catch all); the outcome count is within `FACTORY_MAX_OUTCOMES`; and code derived timing satisfies `FACTORY_MIN_HORIZON_SECS <= resolve_at - now <= FACTORY_MAX_HORIZON_SECS` with `trading_closes_at < resolve_at` and a minimum trading window. A failing draft is stored `invalid` with its errors and never published.
- **AC-4**: A resolvability probe runs at draft time (current time, since `resolve_at` is future): the binding is structurally valid and a probe of the spec 0006 read path returns a well formed value for the source and metric that maps into the outcome space. Empty or zero is a well formed value (a future event count legitimately starts at 0). The probe proves the source is reachable and mappable, **not** that the market is already decided; genuine future resolvability is guaranteed at settle time by spec 0007, not claimed here.
- **AC-5**: An undecidedness gate rejects any draft the current value already settles: for a numeric market, the current observed value must not sit on a deciding side outside a configured band (`FACTORY_UNCERTAINTY_BAND`) around the threshold; for an event market, the resolve window must be genuinely in the future with a count that has not yet accrued. A trivially decided market is never published.
- **AC-6**: Near duplicate drafts are rejected by a `dedup_hash` with defined bucketing (a numeric threshold bucket granularity, the resolve window rounded to a defined unit, and the named key `params`), compared against existing open markets and drafts within `FACTORY_DEDUP_LOOKBACK_SECS`, applied both before the model call (AC-1) and again before publish.
- **AC-7**: A draft that passes AC-3 to AC-6 is published automatically on chain with the spec 0007 AC-11 discipline: the keeper computes the canonical binding payload and `binding_hash`, writes the `oracle_bindings` row (with `resolution_window_secs` and `scale`), persists the intended market pubkey before broadcast as an idempotency key, calls `open_market` (spec 0004, `is_ai = true`, no creator, deterministic seed reserves), and confirms by polling; a `MarketFinalized` or already opened result reconciles from chain rather than opening a second market. A failed publish moves to a `publish_failed` retry state, never a silent stuck `valid`. `published_by = system`.
- **AC-8**: Before publishing, the factory checks a vault exposure gate: live LP vault utilization (spec 0004 `e_max` and the utilization cap) and a cap on concurrent open AI markets (`FACTORY_MAX_OPEN_MARKETS`). If either would be exceeded the draft is held (not published, not failed) so automatic AI opens can never starve community or tracer market creation.
- **AC-9**: The factory drafts only outcome counts it can currently trade: binary (2 outcome) markets now (`FACTORY_MAX_OUTCOMES = 2`), because multi outcome pricing is spec 0010. The partition model (spec 0007) already supports 2 to 8, so richer sets switch on by raising the config with no reshape; the factory never drafts a count it cannot yet trade.
- **AC-10**: The factory holds cost and rate control: `gen_cost` comes from OpenRouter's own usage and cost stats (not a local price table, so it survives a model swap), a per run draft cap and both a per run and a rolling `FACTORY_COST_BUDGET` stop spending, a single run advisory lock prevents overlapping runs, and a `market_generation_runs` row records the model, the seed, draft, valid, published and reject counts, the reject reasons, and the total cost.
- **AC-11**: An auto published market inherits spec 0007's automatic liveness guarantee: if it turns out unresolvable at `resolve_at` it voids and refunds automatically (the spec 0007 ladder and `force_void`), so a probe false positive costs a refund, never a stuck market or locked funds. The admin suspend and void (feature 16) is an additional brake, not the only one.
- **AC-12**: Model input is untrusted: `news_items`, feed text and existing market text can carry prompt injection, so the deterministic validator (AC-3 to AC-6) is the resolvability boundary and generated free text is not fed back as a seed. A lightweight content check (a deny list) runs before publish; unmoderated question text is a conscious devnet and Beta acceptance backed by the admin brake, flagged for a real content filter before mainnet.
- **AC-13**: Every draft is auditable: it stores the model, the resolved provider and model version, the sampling parameters (temperature, top_p, seed), the data seed, and the raw prompt and response. This is auditability, not bit exact reproducibility (an OpenRouter alias may re route across providers).

## Options considered

Reasoning and alternatives: see [rationale.md](rationale.md).

## Decision

**Chosen option**: Option 1: a scheduled engine job that seeds ideas from real data, drafts the human readable parts with a cheap swappable OpenRouter model while code owns the settlement parameters, validates, probes, undecidedness checks, dedups and vault gates every draft deterministically, and publishes the ones that pass automatically as AI markets with the spec 0007 AC-11 on chain discipline, backed by spec 0007's automatic void and refund and the admin brake.

**Implementation skills**: `axum-web-framework` (`manutej/luxor-claude-marketplace`, `.agents/skills/axum-web-framework/`) · `drizzle-orm-patterns` (`giuseppe-trisciuoglio/developer-kit`, `.agents/skills/drizzle-orm-patterns/`) · `postgres` (`timescale/pg-aiguide`, `.agents/skills/postgres/`) · `solana-dev` (`solana-foundation/solana-dev-skill`, `.agents/skills/solana-dev/`)

## Rationale

Reasoning: see [rationale.md](rationale.md).

## Feature design

**Boundary**: this spec owns the drafting and auto publish pipeline only. Resolution, refunds and the automatic void backstop are specs 0006 and 0007; the on chain `open_market`, `is_ai`, `e_max` and seed reserves are spec 0004; the shared partition validator is spec 0007; the admin suspend and void brake is feature 16 plus the spec 0007 admin void; the fee split for AI markets is spec 0011; multi outcome pricing is spec 0010. The factory writes `market_drafts` and, for a passing draft, drives the existing publish path with idempotency.

**Pipeline (engine job, Rust, under a single run advisory lock)**:
1. **Seed and pre dedup.** Sample the `feeds` catalog and recent `feed_samples`, `news_items`, events and CII, rank and select seeds deterministically, and drop any idea whose `dedup_hash` already matches an open market or a recent draft, before any model call (AC-1, AC-6).
2. **Draft.** Prompt the swappable OpenRouter model with a seed and the strict JSON contract; it authors the question, description, outcome labels and a proposed threshold only (AC-2).
3. **Derive settlement params in code.** From the seed's feed cadence and config, set `resolve_at`, `trading_closes_at`, `resolution_window_secs` and the fixed point `scale`; the model never sets these (AC-2).
4. **Validate + probe + undecidedness (deterministic).** Run the shared spec 0007 partition validator, the binding schema check, the outcome count and timing checks (AC-3); probe the spec 0006 read path for a well formed current value (AC-4); reject a draft the current value already settles (AC-5). Fail closed: an invalid draft is stored, never published.
5. **Dedup again + vault gate.** Re check the dedup hash (AC-6) and the vault exposure gate (AC-8) just before publish.
6. **Publish automatically with discipline.** Compute the canonical payload and `binding_hash`, write `oracle_bindings`, persist the intended market pubkey, call `open_market` (`is_ai = true`, deterministic seed reserves), confirm by polling, reconcile a `MarketFinalized`; on failure move to `publish_failed` and retry (AC-7). `published_by = system`.
7. **Backstops (not in the publish path).** A mis published market voids and refunds automatically via spec 0007 (AC-11); an admin can suspend or void a live market (feature 16).

**Data model** (additive to spec 0002, no breaking change):
- `market_drafts`: add `validation_status` enum(`unvalidated`, `valid`, `invalid`) default `unvalidated`, `validation_errors` JSONB NULL, `dedup_hash` TEXT (indexed), `source_seed` JSONB NULL, `raw_prompt` TEXT NULL, `raw_response` TEXT NULL, `model_version` TEXT NULL, `sampling_params` JSONB NULL, `gen_run_id` BIGINT FK NULL, `published_by` enum(`system`, `admin`) NULL, `intended_market_pubkey` TEXT NULL (publish idempotency key), `publish_attempts` INT default 0, `publish_error` TEXT NULL. Status model (AC-8 of the cross check, clarified): `validation_status` is the validation axis; the reused `status` (`pending`, `approved`, `rejected`, `published`, spec 0002) is the lifecycle axis. An AI draft goes `validation_status` `unvalidated` to `valid` or `invalid`; a `valid` draft's `status` goes `pending` to `published` on a successful auto open (skipping `approved`, which stays for the human path in feature 10); an `invalid` draft's `status` is `rejected`. `publish_error` and `publish_attempts` track a failed open without adding a status value.
- New table `market_generation_runs`: `id` BIGINT PK, `started_at` TIMESTAMPTZ, `finished_at` TIMESTAMPTZ NULL, `model` TEXT, `seed_count` INT, `drafted_count` INT, `valid_count` INT, `published_count` INT, `rejected_count` INT, `reject_reasons` JSONB NULL, `total_cost` NUMERIC NULL, `status` enum(`running`, `done`, `stopped_budget`, `error`).

**State transitions** (a draft): `unvalidated` → `valid` (passes AC-3 to AC-6) → publishing (intended pubkey persisted) → `published` (`status`, `published_by = system`) or `publish_failed` (retry); or `unvalidated` → `invalid` (`status = rejected`, kept for audit). The admin brake acts on the resulting live market, not the draft.

**API surface**:
| Endpoint | Method | Key inputs | Key outputs | Auth | Key errors |
|---|---|---|---|---|---|
| `/api/admin/drafts` | GET | filter (validation_status, status, run) | draft list with validation, probe and publish result | admin | 401 |
| `/api/admin/generation-runs` | GET | paging | run list with counts and cost | admin | 401 |

The factory job and auto publish are internal engine work, not public endpoints; the read endpoints serve transparency and the feature 16 brake. There is no approve endpoint (publishing is automatic).

**Value sourcing**:
| Action | Value produced | Source |
|---|---|---|
| Seed and rank | data anchored candidates | the `feeds` catalog + recent `feed_samples`/`news_items`/events/CII (spec 0002/0006), ranked deterministically |
| Author | question, labels, proposed threshold | the OpenRouter model, constrained to the seed's real source (authors only) |
| Settlement params | `resolve_at`, `trading_closes_at`, `resolution_window_secs`, `scale` | derived in code from the feed cadence + config, never the model |
| Validate + probe | valid, resolvable, undecided | the shared spec 0007 partition validator + a spec 0006 read path probe + the uncertainty band (AC-3, AC-4, AC-5) |
| Dedup | duplicate or not | `dedup_hash` over binding + threshold bucket + resolve window vs open markets and recent drafts |
| Vault gate | may publish now | live LP vault utilization and `FACTORY_MAX_OPEN_MARKETS` (spec 0004 `e_max`) |
| Publish | on chain market + binding | the keeper computes `binding_hash`, writes `oracle_bindings`, calls `open_market` (`is_ai = true`, deterministic seed reserves), idempotent per intended pubkey |
| Cost | `gen_cost`, run total | OpenRouter usage and cost stats per call |
| Safety net | void + refund | inherited automatically from spec 0007 |

**Key invariants**:
- The model authors only; it never resolves, never sets a winner, and never sets a settlement parameter; its output is validated as untrusted data before any on chain action.
- No draft publishes unless it is data bound, partition valid, currently probeable, not already decided, not a duplicate, and within the vault gate.
- Auto publish is safe because a mis published market voids and refunds automatically (spec 0007), so no human pre approval is needed and nothing gets stuck.
- An AI market has `is_ai = true`, no creator user and no creator fee (spec 0002 AC-6, spec 0011).
- Publishing is idempotent: a draft never opens two markets (intended pubkey persisted before broadcast, `MarketFinalized` reconciled).
- The factory only drafts a tradeable outcome count, stays within its cost budget and vault gate, and runs one instance at a time (advisory lock).

**Security model**: the engine runs the factory and auto publish under a service role; `OPENROUTER_API_KEY` lives in the engine environment, never in the database or code. Model input is untrusted (prompt injection via feed and news text is possible), so deterministic validation, not the model, is the resolvability gate, and generated free text is never fed back as a seed. Model output is untrusted and validated before it becomes a market. A lightweight content deny list runs before publish; unmoderated question text is a conscious devnet acceptance backed by the admin brake (feature 16). The keeper (not a user) signs `open_market`. Admins do not gate publishing; they suspend or void live markets, writing a `moderation_actions` row.

**Configuration required**:
- `OPENROUTER_API_KEY` (spec 0001, engine only); `FACTORY_MODEL` (swappable cheap model id).
- `FACTORY_RUN_INTERVAL_SECS`, `FACTORY_DRAFTS_PER_RUN`, `FACTORY_RATE_LIMIT`; `FACTORY_COST_BUDGET` (per run) and a rolling ceiling.
- `FACTORY_MIN_HORIZON_SECS`, `FACTORY_MAX_HORIZON_SECS` and a minimum trading window.
- `FACTORY_UNCERTAINTY_BAND` (the undecidedness band around a numeric threshold), `FACTORY_DEDUP_LOOKBACK_SECS`, and the numeric threshold bucket granularity.
- `FACTORY_MAX_OUTCOMES` (2 now), `FACTORY_MAX_OPEN_MARKETS`, `FACTORY_SEED_LIQUIDITY` (deterministic per market seed reserves feeding `e_max`).

**Critical test scenarios**:
- Happy path (the tracer market): a run seeds a GDELT conflict region, drafts a binary YES/NO market, code sets a future `resolve_at`, it validates and probes to a well formed current count of 0, is undecided and not a duplicate and within the vault gate, and publishes automatically on chain as an AI market with no admin step, verifies AC-1, AC-2, AC-3, AC-4, AC-7.
- Already decided rejected: a price threshold whose current value is far past the threshold is rejected by the undecidedness gate, verifies AC-5.
- Unresolvable or non partitioning rejected: a binding to a non existent metric, or outcomes that overlap or leave a gap, are marked `invalid` and never published, verifies AC-3.
- Dedup before spend: a re seeded idea already covered is dropped before the model call, verifies AC-1, AC-6.
- Vault gate: with the vault near its utilization cap the next draft is held, not published, and community market creation is unaffected, verifies AC-8.
- Idempotent publish: an `open_market` whose confirmation is missed does not open a second market on retry, verifies AC-7.
- Budget and lock: a run hitting the rolling budget stops, and a second run cannot start while one holds the lock, verifies AC-10.
- Mis published backstop: a market that later cannot resolve voids and refunds automatically via spec 0007, verifies AC-11.
- Auditability: a draft stores the model version, sampling params, seed and raw prompt and response, verifies AC-13.

## Build plan

Ordered as a thickening Tracer Bullet slice: land the audit substrate, prove one GDELT binary seed to one auto published AI market end to end, then add the guardrails.

1. Data model migration (additive to spec 0002): the `market_drafts` fields and `market_generation_runs`; regenerate Drizzle and sqlx types. Satisfies **AC-10**, **AC-13**.
2. Engine: the seed and pre dedup stage (deterministic ranking, exclude covered ideas before the model call). Satisfies **AC-1**, **AC-6**.
3. Engine: the draft stage (OpenRouter, swappable model, strict contract, authors only) and the code owned settlement parameter derivation. Satisfies **AC-2**.
4. Engine: deterministic validation via the shared spec 0007 partition validator, the spec 0006 probe, and the undecidedness gate, handling empty and zero values. Satisfies **AC-3**, **AC-4**, **AC-5**, **AC-9**.
5. Engine: the vault exposure gate and the disciplined idempotent auto publish (canonical payload and `binding_hash`, `oracle_bindings` row, persist intended pubkey, `open_market`, confirm by polling, reconcile, `publish_failed` retry). Satisfies **AC-7**, **AC-8**.
6. Engine: cost and rate control (OpenRouter usage cost, per run and rolling budget, single run advisory lock), the `market_generation_runs` audit, the lightweight content deny list, and the admin read endpoints. Satisfies **AC-10**, **AC-12**.

Spec 0007's automatic void and refund (AC-11) is inherited, so no new settle code is built here.

## Consequences

**Positive**:
- Supply scales with no human in the path, and every published market is data bound, not already decided, within vault capacity, and covered by automatic void and refund, so automatic publishing is safe by construction.
- The model only authors and never touches settlement, resolution or the safety gate, so pure data resolution is never at a model's mercy.
- Idempotent, disciplined publishing and the vault gate mean the factory cannot double open markets or starve community and tracer creation.

**Negative / tradeoffs**:
- The deterministic validator, the probe and the undecidedness band carry the full safety weight in place of a human; they must be strict and well tested, and the band needs tuning against real data.
- A cheap model drafts lower quality questions, so the reject rate can be high, and unmoderated valid text can still go live on devnet until the admin brake or a later content filter catches it.
- The vault gate bounds how many AI markets can be open at once, so supply is capped by seeded liquidity, not just by the model.
- Only binary markets publish until spec 0010, so outcome variety is limited at first.
- The draft time probe cannot prove future resolvability; it proves reachability and undecidedness, and leans on spec 0007 for the settle time guarantee, an honest limit rather than an overclaim.

**Neutral**:
- The admin suspend and void brake and the content filter hardening are feature 16 and a follow up; this spec produces markets, the audit trail and the read endpoints.
- Community template markets (feature 10) reuse the same binding, validation, dedup and publish path with a human choosing the market and a creator share.
- Raising `FACTORY_MAX_OUTCOMES` after spec 0010 turns on multi outcome drafting with no reshape.

## Follow-up

- [ ] Tune `FACTORY_MODEL`, the per run and rolling budgets, the horizons, the uncertainty band and the dedup buckets against real cost and quality data.
- [ ] Add a real content moderation filter before mainnet; devnet relies on the lightweight deny list plus the admin brake.
- [ ] Feed reject reasons back into the prompt over time to raise the valid rate (without feeding free market text back as seeds, per the injection guard).
- [ ] Raise `FACTORY_MAX_OUTCOMES` and extend the seed templates to multi outcome markets once spec 0010 adds multi outcome pricing.
- [ ] Revisit the vault gate thresholds once real open and settle rates and the seeded liquidity size are known (ties to the spec 0007 vault sizing follow up).

## Rationale

Reasoning, options, and references: see [rationale.md](rationale.md).
