# 0009. Community markets from templates

**Date**: 2026-09-20
**Status**: In Progress

## Summary

This lets people create their own markets, safely, by filling in a curated template instead of writing a binding from scratch. A template is a ready made, resolvable market shape bound to a real free feed, and the user only fills the parts that are safe to choose: the threshold, the direction, the resolve time, and a place from an allowed list where the template is geographic. There is no free text: the question comes from an admin authored template. The system derives everything settlement critical (the exact binding, the value scale, the resolution window, the aggregation, the trading window) from the template, checks the result with the same deterministic gate as the AI factory (spec 0008) plus a genuine uncertainty check, and publishes it automatically as a human market that carries a creator share. Resolution is exactly specs 0006 and 0007, so a community market can never be unresolvable or get stuck. The data all comes from the feeds already present in the cloned repos (WorldMonitor, Osiris, God's Eye View); this spec is about how a person creates a market and how it resolves, not about finding new data.

## Requirements

**User stories**:
- As a user, I want to open my own market on something I care about (an oil price on a date, ships through the Red Sea, a heat record, a quake count) by filling a simple form, and have it trade and resolve like any other market.
- As the team, I want every user created market to be resolvable by construction and safe to auto publish, because it is built from a curated, feed bound template with only safe params, not from anything free text a user typed.

**Acceptance criteria** (the contract):
- **AC-1**: The template MECHANISM: a team curated `market_templates` catalog, each template bound to a real feed in the spec 0006 catalog. A template is offered only when its feed's engine adapter is live (AC-9); the catalog grows across the palette (crypto, energy, commodities, FX and indices, weather, quakes, fires, flights, maritime chokepoint transit, conflict event counts, macro) as adapters are ported. Each live template declares its bound `feed_source` and `metric`, its aggregation and comparator, the user fillable params with their constraints, and the code derived fixed params. (The full palette is a roadmap in the Build plan and Follow-up, not a day one claim.)
- **AC-2**: A template's win condition is `(aggregation, win_comparator, threshold)`: `aggregation` is one of `latest`, `count`, `min`, `max`, `avg` over the resolution window (spec 0006 `oracle_bindings.params` set), and `win_comparator` is one of `gt`, `gte`, `lt`, `lte`, `range` (spec 0002). v1 templates use `latest` (a price "value at the resolve time") and `count` (events in a region over the window), both reproducible; `min`/`max`/`avg` over a window are used only for a source with a reproducible historical series. There is no temporal "crosses ever": "reaches X by date" is modelled as `latest` at `resolve_at` or `max` over the window, never as a live crossing spec 0006 cannot reproduce. A design table maps `(aggregation, win_comparator, threshold, direction)` deterministically to the two `win_lo`/`win_hi` buckets and the fixed point `scale`.
- **AC-3**: Guided creation: a signed in user fills only typed params validated against the template's `user_params` schema (a numeric threshold within min/max/step, a direction from an enum, a resolve time within `[min_horizon, max_horizon]`, and a region from an allowed set where geographic). There is NO free text field. The server (not the client) validates every field; the settlement params (`scale`, `resolution_window_secs`, `aggregation`, and the derived `trading_closes_at` with a minimum trading window) come from the template and code, never the user.
- **AC-4**: Every community draft passes the SAME deterministic gate as the AI factory (spec 0008: the shared spec 0007 partition validator, a spec 0006 read path probe, the undecidedness gate, and dedup), PLUS a genuine uncertainty check for `count` and event templates (the current run rate must leave the threshold materially in doubt over the horizon, not a near certain "at least one event" market). A draft that fails is rejected with its specific reasons and is not published.
- **AC-5**: A geographic template resolves the chosen region label through a curated `regions` catalog (label to geometry) into the binding's `params`; the resolved geometry is frozen into `canonical_payload` and `binding_hash` at publish, so the resolution is reproducible (spec 0006 AC-7).
- **AC-6**: Auto publish reuses spec 0008's disciplined idempotent path, extended to carry a creator: `open_market` gains a creator parameter (a program surface change to specs 0004 and 0008, not a pure reuse); the engine resolves `creator_user_id` to `users.wallet_pubkey`, the keeper initializes the `Creator` PDA (keeper paid rent) on the creator's first market, and `open_market` stays keeper signed and keeper paid. A community market has `is_ai = false` and `creator_user_id` set, so it carries a creator share (spec 0011), unlike an AI market. The creator pays nothing on chain at creation and there is no creation fee.
- **AC-7**: `/api/markets/create-from-template` is asynchronous: it returns a draft id plus a status (`valid`, `held`, `publishing`, `published`, `rejected`) and the client polls. A draft `held` by the vault gate (AC-9) waits and publishes when capacity frees, or expires. `is_active` is re checked atomically at submit, so a just deactivated template cannot be used. A community dedup hit returns the existing market ("this already exists, trade it"), not an error.
- **AC-8**: Cost and anti spam: the creator pays no creation fee and no on chain creation transaction (keeper paid, like AI markets); creation is rate limited per user by our own Postgres limiter (a `market_creation_grants` table read under a `pg_advisory_xact_lock`, like the faucet, spec 0004), capped at `COMMUNITY_MAX_CREATES` per window, a grant consumed only on a successful publish. A `users.is_banned` creator is rejected. Per user rate limiting is not Sybil resistant; the real backstop is the shared vault gate (AC-9).
- **AC-9**: A feed is "live" when its adapter is registered in the engine and surfaced to the web via a `feeds.adapter_status`; a binding to an absent or broken adapter fails the spec 0006 probe closed (a 422 at create, never a partial publish). Community and AI markets share the vault exposure gate and a global concurrent open cap, with per source floors (a reserved slice for AI and the tracer, and one for community), so neither source starves the other against the shared liquidity vault (spec 0004 `e_max`). (This refines spec 0008 AC-8's cap, which was worded AI only; see Follow-up.)
- **AC-10**: Resolution is exactly specs 0006 and 0007: the on demand fetch or window aggregation at `resolve_at`, the win condition evaluation, the signed attestation, and the ladder with void, refund and the permissionless `force_void` backstop. A community market is resolvable by construction; a binding that cannot reproduce at `resolve_at` voids and refunds via spec 0007. The `latest` and `count` aggregations are already supported by spec 0006 (the price median at `resolve_at`; the GDELT frozen count snapshot).
- **AC-11**: All data sources already in the repos are eligible as template bindings regardless of license (the engineer's decision; this explicitly overrides spec 0006's follow up that ACLED and UCDP are license restricted). Settlement still prefers reproducible sources (GDELT frozen snapshot, IMF PortWatch and the AIS chokepoint counter, USGS, FIRMS, Open-Meteo, the price median), with spec 0007 void and refund as the backstop. Legal is a later cleanup (spec 0017 and a follow up).
- **AC-12**: Because the user supplies no free text, the market question comes from the admin authored `title_template` with typed blanks, so market text is curated, not user written. The content concern is scoped to admin template authoring (trusted), and the admin brake (feature 16, spec 0007 admin void) can still suspend or void a bad live market. An optional deny list is kept for the day a free text field is ever added.
- **AC-13**: Templates are team curated: admins create, version (in place) and deactivate templates. A draft snapshots its resolved binding and `derived_params` at creation, so a later template edit cannot change an in flight or held draft; settlement reproducibility is anchored by the frozen `oracle_bindings`/`binding_hash`. Deactivating a template blocks new creates (atomic re check at submit) but does not affect markets already created. The catalog hides `range` and `category` (multi outcome) templates until spec 0010; community markets are binary until then.
- **AC-14**: Creator share wash farming (self trading to farm the creator fee) is handed to spec 0011: exclude self trades from creator fee accrual (or require a minimum distinct trader or volume threshold), and set creator fee on void to none. Flagged as a mainnet gate; devnet is play money.

## Options considered

Reasoning and alternatives: see [rationale.md](rationale.md).

## Decision

**Chosen option**: Option 1: a team curated, feed bound template catalog plus a guided form where the user fills only safe typed params, reusing the spec 0008 gate and disciplined publish (extended to carry a creator), auto publishing every market that passes, resolved by specs 0006 and 0007 like any other, with a creator share for the human creator.

**Implementation skills**: `drizzle-orm-patterns` (`giuseppe-trisciuoglio/developer-kit`, `.agents/skills/drizzle-orm-patterns/`) · `postgres` (`timescale/pg-aiguide`, `.agents/skills/postgres/`) · `axum-web-framework` (`manutej/luxor-claude-marketplace`, `.agents/skills/axum-web-framework/`) · `solana-dev` (`solana-foundation/solana-dev-skill`, `.agents/skills/solana-dev/`) · `privy` (`privy-io/privy-agentic-wallets-skill`, `.agents/skills/privy/`)

## Rationale

Reasoning: see [rationale.md](rationale.md).

## Feature design

**Boundary**: this spec owns the template catalog, the regions catalog, the guided creation flow, and the human creator wiring. It reuses the spec 0008 gate and disciplined publish, extended once for a creator (a shared change to specs 0004 and 0008); resolution, void and refund from specs 0006 and 0007; the shared vault from spec 0004; the creator share split from spec 0011; the admin brake from feature 16. The broad feed palette comes from porting the WorldMonitor and Osiris adapters into the spec 0006 framework (their code is in the cloned repos); each template activates once its feed adapter is live.

**The comparator model (the settlement critical mapping)**: a template's win condition is `(aggregation, win_comparator, threshold, direction)`, resolved at `resolve_at`:

| Template intent | aggregation | win_comparator + buckets | v1? |
|---|---|---|---|
| Price at the date is above X | `latest` | YES: `gte X`, NO: `lt X` (two half open buckets) | yes |
| Price at the date is below X | `latest` | YES: `lt X`, NO: `gte X` | yes |
| Price in a band [X, Y) | `latest` | `range [X, Y)` vs the complement (two buckets) | yes |
| Event count in region over window is over N | `count` | YES: `gt N`, NO: `lte N` | yes |
| Reading reaches at least X during the window | `max` | YES: `gte X`, NO: `lt X` (needs a reproducible historical series) | later |

`aggregation` is the spec 0006 `oracle_bindings.params` aggregation; `win_comparator` and the two half open buckets are the spec 0002/0007 partition form, so a filled template always partitions the value space. The `scale` is the single fixed point convention from spec 0007's follow up, taken from the binding. There is no temporal "crosses ever" comparator, because spec 0006 resolves an anchored value or a frozen window aggregation, not a live crossing.

**Guided creation flow**:
1. The user browses the catalog (filtered by category and by which feeds are live), picks a template, and sees the question with blanks.
2. The user fills only the typed params; the form and the server enforce the template's `user_params` schema (threshold in range, direction from the enum, resolve time in `[min_horizon, max_horizon]`, region from the allowed set). No free text.
3. The server resolves the region to geometry (AC-5), derives the settlement params (aggregation, scale, `resolution_window_secs`, `trading_closes_at` with a minimum trading window), builds a `market_drafts` row (`is_ai = false`, `template_id`, `creator_user_id`, `filled_params`, snapshotting the resolved binding), and runs the spec 0008 gate plus the genuine uncertainty check.
4. On pass, the keeper auto publishes via the spec 0008 disciplined path, extended to set the creator; the API returns the draft id and status for the client to poll. On fail, the user sees the specific reason and adjusts.

**Data model** (additive to specs 0002 and 0008, no breaking change):
- New `market_templates`: `id` BIGINT PK, `slug` TEXT UNIQUE, `category` TEXT, `title_template` TEXT (typed blanks, no free text), `description` TEXT, `feed_source` TEXT FK feeds, `metric` TEXT, `aggregation` enum(`latest`, `count`, `min`, `max`, `avg`), `win_comparator` enum(`gt`, `gte`, `lt`, `lte`, `range`), `user_params` JSONB (typed field list plus constraints: threshold min/max/step, direction options, region set ref, horizon bounds), `derived_params` JSONB (`scale`, `resolution_window_secs`, aggregation window), `min_horizon_secs` INT, `max_horizon_secs` INT, `min_trading_window_secs` INT, `is_active` BOOL default true, `version` INT default 1, `created_by` TEXT FK users, `created_at`, `updated_at`.
- New `regions`: `id` BIGINT PK, `slug` TEXT UNIQUE, `label` TEXT, `geometry` JSONB (bbox or polygon), `applies_to` TEXT (feed or metric scope). The curated label to geometry catalog (AC-5).
- `feeds` (spec 0002): add `adapter_status` enum(`live`, `planned`, `broken`) default `planned`, set by the engine, read by the web catalog filter (AC-9).
- `market_drafts` (specs 0002, 0008): add `template_id` BIGINT FK NULL, `filled_params` JSONB NULL, `creator_user_id` TEXT FK users NULL, and a `resolved_binding` JSONB NULL snapshot; `published_by` gains a `community` value (spec 0008 had `system`/`admin`).
- New `market_creation_grants`: `id` BIGINT PK, `user_id` TEXT FK users, `market_id` BIGINT FK NULL, `created_at`. Read under `pg_advisory_xact_lock`, a grant consumed only on a successful publish.

**On chain change (shared with specs 0004 and 0008)**: `open_market` gains an optional `creator` pubkey. When set: the market records the creator, and the `Creator` PDA (`b"creator", creator_id`, spec 0002) is initialized on the creator's first market with keeper paid rent. The engine maps `creator_user_id` (a Privy DID) to `users.wallet_pubkey` to that pubkey. AI markets pass no creator (unchanged).

**API surface**:
| Endpoint | Method | Key inputs | Key outputs | Auth | Key errors |
|---|---|---|---|---|---|
| `/api/templates` | GET | category filter | active templates whose feed is live, with their fillable params | public | none |
| `/api/markets/create-from-template` | POST | `template_id`, `filled_params` | draft id + status (`valid`/`held`/`publishing`/`published`/`rejected`); or the existing market on a dedup hit | Privy session (creator; rejected if `is_banned`) | 401, 409 rate limited, 422 invalid params or gate failure |
| `/api/drafts/[id]` | GET | draft id | current status and, when published, the market id | Privy session (owner) | 401, 404 |
| `/api/admin/templates` | POST/PATCH | template definition, `is_active`, `version` | template id | admin (`users.is_admin`) | 401 |

**Value sourcing**:
| Action | Value produced | Source |
|---|---|---|
| Offer a template | the market shape | a `market_templates` row (team curated), bound to a live `feeds` source (`adapter_status = live`) |
| Fill a market | threshold, direction, resolve time, region | the user, constrained by the template `user_params` schema; no free text |
| Resolve a region | binding geometry | the curated `regions` catalog, frozen into `binding_hash` (AC-5) |
| Derive settlement | binding, `scale`, `resolution_window_secs`, `aggregation`, `trading_closes_at` | the template `derived_params` and code, never the user |
| Validate | valid, resolvable, undecided, uncertain, unique | the spec 0007 partition validator + a spec 0006 probe + the undecidedness gate + the genuine uncertainty check + dedup |
| Publish | on chain market + binding + creator | the keeper computes `binding_hash`, writes `oracle_bindings`, calls `open_market` with the resolved creator pubkey, keeper signed and paid, idempotent (spec 0008 AC-7) |
| Creator identity | on chain creator | `creator_user_id` to `users.wallet_pubkey` to the `Creator` PDA |
| Anti spam | may this user create now | `market_creation_grants` under an advisory lock, not `is_banned` |
| Vault gate | may publish now | the shared vault utilization and the global cap with per source floors |
| Creator share | who earns the fee | `creator_user_id` on the market (spec 0002 AC-6, split in spec 0011, self trades excluded) |
| Resolution | winner or void | specs 0006 and 0007, unchanged |

**Key invariants**:
- A user only fills safe typed params; the binding, scale, window, aggregation and timing come from the curated template, so a user cannot create an unresolvable, mis scaled or malformed market, and there is no free text to inject.
- Every community draft passes the same deterministic gate as AI markets plus a genuine uncertainty check before it publishes.
- A community market has `is_ai = false` and a resolved `creator_user_id` to `Creator` pubkey, so it carries a creator share; an AI market never does.
- Community and AI markets share the vault gate and a global open cap with per source floors, so neither starves the other or the tracer.
- Publishing is keeper signed, keeper paid and idempotent; the creator pays nothing on chain at creation.
- Resolution and the no stuck market guarantee are exactly specs 0006 and 0007; this spec adds no settlement path.

**Security model**: a signed in, not banned user (Privy) creates from a template; the server, not the client, enforces the schema, the gate and the uncertainty check, so a tampered request cannot bypass validation. The keeper signs and pays `open_market`. Creation is rate limited under an advisory lock (not Sybil proof; the vault gate is the real backstop). Template and region catalogs are admin only, each change writing a `moderation_actions` row. There is no user free text, so market text is admin curated; the admin brake handles a bad live market. All repo sources are eligible bindings regardless of license (the engineer's call, overriding spec 0006's ACLED/UCDP note); legal is deferred.

**Configuration required**:
- `COMMUNITY_MAX_CREATES` and the window length (per user creation limit).
- `COMMUNITY_SEED_LIQUIDITY` (deterministic per market seed reserves, feeds `e_max`).
- The shared open cap and its per source floors (AI/tracer reserve, community reserve).
- The genuine uncertainty parameters for count and event templates (the run rate doubt band).
- Reuses: the spec 0008 gate config (uncertainty band, dedup buckets), the spec 0006 adapters and their keys (many keyless; some keyed, ported from the repos, e.g. `EIA_API_KEY`, `AISSTREAM_API_KEY`, `ALPHA_VANTAGE_API_KEY`, `ACLED_*`), the spec 0004 keeper and vault.

**Critical test scenarios**:
- Happy path, price: a user picks the WTI oil template, fills "value above 90 USD on Dec 31" (`latest`, `gte`), it validates, probes to a fresh value, is undecided and unique, and auto publishes as a human market with a creator share, verifies AC-1, AC-2, AC-3, AC-6.
- Happy path, chokepoint: "ships near Bab el Mandeb under 40 per day on a date" (`count`, region resolved to geometry) resolves from the AIS counter, verifies AC-2, AC-5, AC-10.
- Guided validation: a resolve time past `max_horizon` or a threshold out of range is rejected server side with the reason, verifies AC-3.
- Genuine uncertainty: a `count over 0` in an active region on a short horizon is rejected as near certain, verifies AC-4.
- Region freeze: the resolved geometry is written into the binding and hashed, and a re run resolves identically, verifies AC-5, AC-10.
- Creator on chain: publishing sets the market creator and initializes the `Creator` PDA on the first market, keeper paid, verifies AC-6.
- Async and held: a create returns a draft id and status; a vault gate hold shows `held` and later `published`, verifies AC-7, AC-9.
- Anti spam and ban: a user past `COMMUNITY_MAX_CREATES` is rate limited under concurrent requests, and a banned user is rejected, verifies AC-8.
- Dedup UX: a second identical create returns the existing market, not an error, verifies AC-7.
- Deactivation: deactivating a template blocks new creates atomically but existing markets keep trading and resolving, verifies AC-13.

## Build plan

Ordered as a thickening Tracer Bullet slice: prove one template type end to end for a human creator, then broaden as adapters land.

1. Data model migration (additive to specs 0002 and 0008): `market_templates`, `regions`, `market_drafts` additions (`template_id`, `filled_params`, `creator_user_id`, `resolved_binding`, `published_by = community`), `market_creation_grants`, `feeds.adapter_status`; regenerate Drizzle and sqlx types. Satisfies **AC-1**, **AC-5**, **AC-8**, **AC-13**.
2. Program: extend `open_market` to carry an optional creator, initialize the `Creator` PDA (keeper paid) on the first market, keeper signed; AI path unchanged. Satisfies **AC-6**.
3. Seed the template shape and comparator mapping, plus a first template on an existing feed (a price `latest` threshold on the spec 0006 median, and a GDELT `count`), reusing the WorldMonitor bet template pattern. Satisfies **AC-1**, **AC-2**.
4. Guided creation API and server validation (typed schema, region resolve, code derived settlement params) then the spec 0008 gate plus the genuine uncertainty check; the async draft status contract. Satisfies **AC-3**, **AC-4**, **AC-7**.
5. Auto publish reusing the spec 0008 disciplined path with the creator, the shared vault gate with per source floors, and the `adapter_status` live check. Satisfies **AC-6**, **AC-9**, **AC-10**.
6. Anti spam (`market_creation_grants` under an advisory lock, ban check, grant on success) and the deterministic project seeded liquidity. Satisfies **AC-8**.
7. The creation UI (catalog plus guided form with live validation, dedup redirect) and admin template and region management; catalog hides multi outcome templates until spec 0010. Satisfies **AC-3**, **AC-12**, **AC-13**.
8. Broaden the catalog to the full palette (energy, commodities, maritime chokepoints, conflict, weather, macro) as their WorldMonitor and Osiris adapters are ported into the spec 0006 framework; each is a template row once its feed is `live`. Satisfies **AC-1**, **AC-11**.

Resolution (specs 0006, 0007) is inherited; the creator fee split and wash farming mitigation are spec 0011. No new settlement code here.

## Consequences

**Positive**:
- The crowd adds markets at scale without breaking pure data resolution: a template can only produce a feed bound, partitioned, resolvable, genuinely uncertain market, and the same gate as the AI factory checks every one.
- Human markets carry a creator share for incentive, while safety comes from the curated template plus the deterministic gate, not a human reviewer.
- The full data palette already exists in the repos, so breadth is catalog rows and ported adapters, not new invention, and there is no user free text to moderate.

**Negative / tradeoffs**:
- The comparator model excludes true "crosses ever during the window" markets unless the source has a reproducible historical series, so v1 is "value at the date" and "count over the window"; this is an honest limit of pure data resolution.
- Carrying a creator forces a real program change to `open_market` and a Privy DID to pubkey mapping plus `Creator` PDA rent, so this is not a pure reuse of the AI publish path.
- The broad palette depends on porting many repo adapters; templates activate only as feeds go `live`.
- The shared vault cap with per source floors bounds how many community markets can be open at once; a Sybil creator can still spam within the floor, so the vault cap, not the per user limit, is the real brake.
- Creator share farming and self dealing are real economic vectors deferred to spec 0011 and flagged as mainnet gates; devnet play money makes them non blocking now.
- Including license unclear and scraped sources defers a real legal question (the engineer's choice); reproducibility, not license, is the settlement criterion for now.

**Neutral**:
- Community markets are binary until spec 0010, like AI markets; the catalog hides multi outcome templates until then.
- The creation UI and admin catalog management overlap with feature 16 and the design system (spec 0003); this spec owns the template, region and creation logic, those own the surfaces.
- Resolution is entirely specs 0006 and 0007; this feature is creation plus curation.

## Follow-up

- [ ] Port the WorldMonitor and Osiris feed adapters into the spec 0006 framework (energy, commodities, maritime PortWatch and the AIS chokepoint counter, conflict ACLED and UCDP, macro), each an adapter plus a `feeds` catalog entry with `adapter_status`; templates activate as they land.
- [ ] Align spec 0008 AC-8's open cap wording (currently "AI markets") with the shared cap plus per source floors defined here.
- [ ] Spec 0011 must exclude self trades from creator fee accrual (or require a distinct trader or volume threshold), set creator fee on void to none, and decide a banned creator's accrued and future share.
- [ ] Add a real content moderation filter before mainnet if a free text field is ever introduced; today there is none, so market text is admin curated.
- [ ] Resolve the licensing of included sources (Yahoo Finance, scraped, non commercial) before a commercial launch; for now all are eligible and legal is deferred (spec 0017 and this follow up).
- [ ] Tune `COMMUNITY_MAX_CREATES`, the window, `COMMUNITY_SEED_LIQUIDITY`, the per source floors, and the genuine uncertainty band against real usage and vault size.
- [ ] Add `range` and `category` (multi outcome) templates once spec 0010 adds multi outcome pricing; the catalog hides them until then.
- [ ] Reuse the WorldMonitor Polymarket and Kalshi ingest and its settlement checking pattern as prior art only; not a resolution source for v1 (we resolve from the bound feed, not another venue).

## Rationale

Reasoning, options, and references: see [rationale.md](rationale.md).
