# 0002. Core data model

**Date**: 2026-09-19
**Status**: In Progress

## Summary

This is the core data model every later slice builds on. Solana is the source of truth for money, positions, market state, resolution, and fees; Postgres mirrors that on chain state for fast reads and holds everything that never goes on chain (question text, categories, oracle bindings, feed history, news, country instability, chat, moderation, and the LLM draft queue). Markets are binary or multi outcome (two to eight outcomes), carry a map location, and price outcomes as a probability from zero to one. Money is stored as exact integer base units, never a float, and the two high volume time series, price ticks and feed samples, are TimescaleDB hypertables. Drizzle Kit owns the schema and migrations; the Rust engine reads it through sqlx and mirrors chain events at finalized commitment.

## Requirements

**User stories**:
- As a builder of later features, I want one coherent schema that already holds every entity my slice needs, so I never run a breaking migration to add a core concept.
- As a trader, I want my positions, trades, payouts, and portfolio history to match the chain exactly.
- As a map user, I want markets and live events placed at real coordinates.
- As an admin, I want markets, chat, and LLM drafts reviewable and moderatable.

**Acceptance criteria** (the contract):
- **AC-1**: Every entity in the Feature design exists in one Drizzle managed Postgres schema, with the listed fields, types, nullability, and foreign keys.
- **AC-2**: Money and token amounts are exact integer base units (`NUMERIC(20,0)`, holding a full unsigned 64 bit value), never a float; probabilities and prices are `NUMERIC` in the range 0 to 1.
- **AC-3**: A market has 2 to 8 outcomes; each outcome carries a win condition. A binary market is the 2 outcome case. Scalar markets are out of scope for v1.
- **AC-4**: A position is unique per `(market, user, outcome)`; a trade's `tx_sig` is unique, so re mirroring the same event twice changes nothing.
- **AC-5**: `winning_outcome_index` is set only when status is `resolved`; a `voided` market has a refund row per affected position and no winner.
- **AC-6**: A market flagged `is_ai` has no creator user and never accrues a creator fee. Fees are global by default, and a market may carry a per market override.
- **AC-7**: `price_ticks` and `feed_samples` are TimescaleDB hypertables with columnstore compression, a named `segment_by` and `order_by`, and one configurable retention setting.
- **AC-8**: Chat has exactly one global room (enforced by a partial unique index) plus one room per market; every message references a room and an author and can be hidden by moderation.
- **AC-9**: The engine mirrors on chain data at finalized commitment under a service role; `sync_cursors` records progress so indexing is resumable and idempotent. Users never write trades, positions, resolutions, refunds, payouts, or fees directly.
- **AC-10**: The schema supports every later slice (map, oracle, trading, fees, refunds, payouts, factory, community markets, chat, admin) without a breaking migration.
- **AC-11**: `markets` carry a map location (latitude, longitude, and/or region) and `feed_samples` carry latitude and longitude, so the map layer can query by viewport without a new migration.
- **AC-12**: Resolution selects exactly one winning outcome; if zero or more than one outcome condition matches, the market voids. Numeric multi outcome markets use contiguous half open ranges so the outcomes partition the value space.
- **AC-13**: A winner's redemption is recorded in a `claims` table mirrored from the on chain claim; `resolutions` stores the full oracle snapshot (observed value or category, source time, oracle pubkey, signature, signed payload) for audit and dispute.
- **AC-14**: Positions are snapshotted from the on chain `Position` account, never summed from replayed trades; `price_ticks` dedupe on `(market, outcome, slot)`.
- **AC-15**: `feeds` is the single catalog of data sources; `oracle_bindings` and `feed_samples` reference it, so adding a source is data, not a migration.
- **AC-16**: `markets.status` can be `open`, `suspended`, `closed`, `resolved`, or `voided`, and a market may set `trading_closes_at` separate from `resolve_at`.
- **AC-17**: `news_items` stores headlines with a source, a category (World, Tech, Finance, Commodity, Energy, Good News), a published time, and a location (latitude and longitude, or region and country), with a unique url for dedup, so news places on the map and filters by category. News is a first class data domain, not just cameras.
- **AC-18**: `country_instability` holds a current score, a trend, and subscores per country, updated by the engine, for the instability layer.
- **AC-19**: `markets` and `feed_samples` carry PostGIS spatial indexes (GiST) for radius and bounding box queries, so the map can link markets to events by location (`ST_DWithin`) and load layers by viewport (spec 0005).

## Options considered

Reasoning and alternatives: see [rationale.md](rationale.md).

## Decision

**Chosen option**: Option 1: Solana is the source of truth; Postgres is a read mirror plus off chain store, one Drizzle owned schema with two TimescaleDB hypertables.

**Implementation skills**: `postgres` (`timescale/pg-aiguide`, `.agents/skills/postgres/`) · `setup-timescaledb-hypertables` (`timescale/pg-aiguide`, `.agents/skills/setup-timescaledb-hypertables/`) · `drizzle-orm-patterns` (`giuseppe-trisciuoglio/developer-kit`, `.agents/skills/drizzle-orm-patterns/`)

## Rationale

Reasoning: see [rationale.md](rationale.md).

## Feature design

**Data model sketch.**

On chain (Solana, source of truth, sketched here so the mirror matches; program specs 0005, 0008, 0011, 0012 define the exact accounts):
- `Config` [`b"config"`]: admin, oracle pubkey (updatable), protocol_fee_bps, creator_fee_bps, treasury, collateral_mint, paused.
- `Market` [`b"market", market_id`]: creator (or none for AI), is_ai, status, outcome_count, winning_outcome (optional), pricing_kind, liquidity_param, per outcome pools, collateral_total, fee_accrued, per market fee overrides (optional), resolve_at, trading_closes_at, binding_hash, latitude, longitude.
- `Position` [`b"position", market, owner`]: shares and cost_basis per outcome.
- `Creator` [`b"creator", creator_id`]: earnings vault, claimable. `Session` [`b"session", owner, session_key`]: delegated signing. Plus a collateral vault and treasury.

Off chain (Postgres). Amounts are `NUMERIC(20,0)` exact base units; probabilities and prices are `NUMERIC` in 0..1; coordinates are `NUMERIC(9,6)`; ids are `BIGINT GENERATED ALWAYS AS IDENTITY`; timestamps are `TIMESTAMPTZ`; text uses `TEXT` with checks.

Identity:
- **users**: `id` TEXT PK (Privy DID), `wallet_pubkey` TEXT UNIQUE NOT NULL, `handle` TEXT UNIQUE, `avatar_url` TEXT, `is_admin` BOOL, `is_banned` BOOL, `created_at`.

Data sources (single catalog):
- **feeds**: `source` TEXT PK (e.g. `coingecko`, `usgs`, `gdelt`), `name` TEXT, `base_url` TEXT, `needs_key` BOOL, `commercial_ok` BOOL, `category` TEXT (world, tech, finance, commodity, energy, good, or a data domain), `default_poll_interval_secs` INT. The one source of truth for what data sources exist, covering WorldMonitor's categorized breadth.

News and intelligence:
- **news_items**: `id` BIGINT PK, `url` TEXT UNIQUE NOT NULL, `source` TEXT FK feeds, `category` enum(`world`,`tech`,`finance`,`commodity`,`energy`,`good`), `headline` TEXT, `summary` TEXT NULL, `published_at` TIMESTAMPTZ, `latitude` NUMERIC(9,6) NULL, `longitude` NUMERIC(9,6) NULL, `region` TEXT NULL, `country` TEXT NULL, `sentiment` NUMERIC NULL, `raw` JSONB. Indexed on `(published_at DESC)` and `(category, published_at DESC)`.
- **country_instability**: `country` TEXT PK (ISO code), `score` NUMERIC, `trend` enum(`up`,`down`,`stable`), `sub_u` NUMERIC, `sub_c` NUMERIC, `sub_s` NUMERIC, `sub_i` NUMERIC, `updated_at` TIMESTAMPTZ. The country instability index per country, for the heat layer.

Markets and oracle:
- **markets**: `id` BIGINT PK, `market_pubkey` TEXT UNIQUE, `market_id` NUMERIC(20,0) UNIQUE, `creator_user_id` TEXT FK users NULL, `is_ai` BOOL, `question` TEXT, `description` TEXT, `category` TEXT, `status` enum(`open`,`suspended`,`closed`,`resolved`,`voided`), `outcome_count` SMALLINT CHECK 2..8, `winning_outcome_index` SMALLINT NULL, `pricing_kind` enum(`lmsr`,`pot`), `liquidity_param` NUMERIC(20,0) NULL, `collateral_mint` TEXT, `total_volume` NUMERIC(20,0) default 0, `fee_accrued` NUMERIC(20,0) default 0, `protocol_fee_bps` INT NULL (null inherits global), `creator_fee_bps` INT NULL (null inherits global), `latitude` NUMERIC(9,6) NULL, `longitude` NUMERIC(9,6) NULL, `region` TEXT NULL, `trading_closes_at` TIMESTAMPTZ NULL, `resolve_at` TIMESTAMPTZ, `resolved_at` TIMESTAMPTZ NULL, `created_at`, `chain_synced_at`.
- **market_outcomes**: `id` BIGINT PK, `market_id` BIGINT FK, `outcome_index` SMALLINT, `label` TEXT, `current_price` NUMERIC (probability 0..1), `pool_amount` NUMERIC(20,0), `win_comparator` enum(`gt`,`gte`,`lt`,`lte`,`range`,`category`), `win_lo` NUMERIC NULL, `win_hi` NUMERIC NULL (half open `[win_lo, win_hi)` for `range`), `win_category` TEXT NULL. UNIQUE `(market_id, outcome_index)`.
- **oracle_bindings**: `id` BIGINT PK, `market_id` BIGINT FK UNIQUE, `feed_source` TEXT FK feeds, `metric` TEXT, `params` JSONB (region, field selector, aggregation one of latest/min/max/count/avg/sum, unit), `resolution_window_secs` INT, `binding_hash` TEXT (matches on chain `Market.binding_hash`), `canonical_payload` JSONB (the exact serialization hashed), `last_observed_value` NUMERIC NULL (live cache for display), `last_observed_at` TIMESTAMPTZ NULL. Resolve time lives on `markets.resolve_at`, not here.

Trading, events, payouts:
- **positions**: `id` BIGINT PK, `market_id` BIGINT FK, `user_id` TEXT FK, `outcome_index` SMALLINT, `shares` NUMERIC(20,0), `cost_basis` NUMERIC(20,0), `position_pubkey` TEXT, `updated_at`. UNIQUE `(market_id, user_id, outcome_index)`. Snapshotted from the on chain `Position` account.
- **trades**: `id` BIGINT PK, `market_id` BIGINT FK, `user_id` TEXT FK, `outcome_index` SMALLINT, `side` enum(`buy`,`sell`), `shares` NUMERIC(20,0), `cost` NUMERIC(20,0), `protocol_fee` NUMERIC(20,0), `creator_fee` NUMERIC(20,0), `price` NUMERIC, `tx_sig` TEXT UNIQUE, `slot` BIGINT, `created_at`.
- **claims**: `id` BIGINT PK, `market_id` BIGINT FK, `user_id` TEXT FK, `outcome_index` SMALLINT, `shares_redeemed` NUMERIC(20,0), `payout_amount` NUMERIC(20,0), `tx_sig` TEXT UNIQUE, `slot` BIGINT, `created_at`. The winner redemption path.
- **price_ticks** (hypertable): `time` TIMESTAMPTZ, `market_id` BIGINT, `outcome_index` SMALLINT, `price` NUMERIC (0..1), `slot` BIGINT. Dedupe on `(market_id, outcome_index, slot)`. `segment_by = market_id`, `order_by = time DESC`.
- **feed_samples** (hypertable): `time` TIMESTAMPTZ, `source` TEXT FK feeds, `metric` TEXT, `value` NUMERIC NULL, `category` TEXT NULL, `latitude` NUMERIC(9,6) NULL, `longitude` NUMERIC(9,6) NULL, `raw` JSONB. `segment_by = source`, `order_by = time DESC`.

Resolution and money:
- **resolutions**: `id` BIGINT PK, `market_id` BIGINT FK UNIQUE, `winning_outcome_index` SMALLINT NULL, `observed_value` NUMERIC NULL, `observed_category` TEXT NULL, `observed_at` TIMESTAMPTZ, `feed_sample_ref` JSONB NULL (source, metric, time), `oracle_pubkey` TEXT, `oracle_signature` TEXT, `signed_payload` JSONB, `resolved_at`, `tx_sig` TEXT, `notes` TEXT.
- **refunds**: `id` BIGINT PK, `market_id` BIGINT FK, `user_id` TEXT FK, `amount` NUMERIC(20,0), `reason` enum(`oracle_failure`,`void_non_resolvable`,`admin_void`,`ambiguous_resolution`), `tx_sig` TEXT, `created_at`.
- **creator_earnings**: `user_id` TEXT PK FK users, `total_earned` NUMERIC(20,0), `claimable` NUMERIC(20,0), `claimed` NUMERIC(20,0), `updated_at`.

Supply, social, moderation, index:
- **market_drafts**: `id` BIGINT PK, `question` TEXT, `category` TEXT, `proposed_binding` JSONB (feed_source, metric, params), `proposed_outcomes` JSONB (array of label plus win condition), `proposed_location` JSONB NULL (lat, lon, region), `proposed_resolve_at` TIMESTAMPTZ, `status` enum(`pending`,`approved`,`rejected`,`published`), `gen_model` TEXT, `gen_cost` NUMERIC NULL, `reviewed_by` TEXT FK users NULL, `created_at`.
- **chat_rooms**: `id` BIGINT PK, `type` enum(`global`,`market`), `market_id` BIGINT FK NULL. UNIQUE `(type, market_id)` plus a partial unique index enforcing a single `global` row.
- **chat_messages**: `id` BIGINT PK, `room_id` BIGINT FK, `user_id` TEXT FK, `body` TEXT, `created_at`, `is_deleted` BOOL, `deleted_by` TEXT FK users NULL.
- **moderation_actions**: `id` BIGINT PK, `actor_user_id` TEXT FK users, `target_type` enum(`market`,`message`,`user`,`draft`), `target_id` TEXT, `action` enum(`suspend`,`close`,`void`,`delete`,`ban`,`approve`,`reject`), `reason` TEXT, `created_at`.
- **sync_cursors**: `name` TEXT PK, `last_slot` BIGINT, `last_sig` TEXT, `updated_at`.

**Spatial indexing** (for the map, spec 0005): `markets` gets a PostGIS `geography(Point)` from its latitude and longitude with a GiST index, so the map finds markets near a clicked event with `ST_DWithin`; `feed_samples` gets a PostGIS geometry column plus a GiST index, so viewport bounding box queries are fast alongside the time based chunk pruning. PostGIS is enabled on the database.

**State transitions**:
- Market: `open` to `suspended` or `closed` (admin or trading cutoff), then `resolved` (sets winner, writes one `resolutions` row, enables `claims`) or `voided` (writes `refunds`, no winner). Terminal once resolved or voided.
- Market draft: `pending` to `approved` to `published`, or `pending` to `rejected`.

**API surface**: this spec adds no public endpoints; the schema is consumed by later feature specs. Load bearing access surfaces:
| Surface | Writer | Reader | Notes |
|---|---|---|---|
| Mirrored chain data (markets, outcomes, positions, trades, claims, resolutions, refunds, price_ticks, fees) | engine service role, from finalized chain events | web, engine | users never write these |
| Off chain data (users, feeds, oracle_bindings, market_drafts, chat, moderation) | web API (scoped) and engine | web, engine | chat by author, moderation by admin |

**Value sourcing**:
| Action | Value produced / displayed | Source |
|---|---|---|
| Show a market's odds | `current_price` per outcome (0..1) | mirrored from on chain pools by the engine into `market_outcomes.current_price` and `price_ticks` |
| Place a market on the map | latitude, longitude, region | `markets.latitude/longitude/region`, set at creation from the binding or draft |
| Show portfolio value | position value | derived at read time from `positions.shares` times `market_outcomes.current_price` |
| Resolve a market | winning outcome | the oracle matches the bound feed value against each outcome's win condition; exactly one match wins, else void (spec 0007); snapshot stored in `resolutions` |
| Redeem a win | payout | mirrored from the on chain claim into `claims` |
| Mirror any chain row | idempotency and finality | `tx_sig` uniqueness, `(market, outcome, slot)` for ticks, `sync_cursors`, all at finalized commitment |

**Key invariants**:
- Amounts are exact integer base units; probabilities are `NUMERIC` in 0..1; no floats for money.
- `outcome_count` is 2 to 8; `market_outcomes` rows per market equal `outcome_count`; for `range` outcomes the ranges are contiguous and half open so they partition the value space.
- Resolution matches exactly one outcome; zero or multiple matches void the market.
- `winning_outcome_index` is non null only when status is `resolved`.
- `is_ai = true` implies `creator_user_id IS NULL` and every `creator_fee = 0` for that market.
- Positions are snapshotted from the on chain `Position` account, never summed from replayed trades.
- The indexer reads at finalized commitment; every mirrored row is idempotent (`trades.tx_sig`, `claims.tx_sig`, ticks on `(market, outcome, slot)`); a periodic reconcile compares mirrored pools and positions to the on chain accounts.
- Exactly one `chat_rooms` row has `type = global` (partial unique index).
- Derived values are computed at read time, not stored, except the mirrored `current_price`.

**Security model**: authorization is enforced in the app and engine layers. Anyone reads public data. A signed in user writes their own chat and reads their own positions, trades, and claims. Admins (`users.is_admin`) moderate (suspend, close, void, delete, ban, approve, reject), and every action writes a `moderation_actions` row. The engine writes all mirrored chain data under a service role. Postgres row level security is a later hardening option (Follow-up).

**Configuration required**:
- `DATABASE_URL`: the Railway Postgres connection string, with TimescaleDB enabled (`CREATE EXTENSION IF NOT EXISTS timescaledb`) and PostGIS enabled (`CREATE EXTENSION IF NOT EXISTS postgis`) for the map's spatial indexes.

**Critical test scenarios**:
- Happy path: create a 3 outcome market with a binding and a map location, mirror a buy, read the position and odds, verifies AC-1, AC-3, AC-11.
- Determinism: resolve where exactly one outcome matches, then a case where two match, and confirm the second voids with refunds, verifies AC-12, AC-5.
- Idempotency and finality: replay the same `tx_sig` and the same slot tick, confirm one row each and unchanged balances, verifies AC-4, AC-14.
- Win redemption: resolve, then mirror a claim, confirm a `claims` row and correct payout, verifies AC-13.
- Money integrity: store a token amount near the unsigned 64 bit maximum with no loss, verifies AC-2.
- Auth: a non admin cannot write `moderation_actions` or another user's chat message, verifies AC-8.

## Build plan

Ordered so the tables the core betting loop (spec 0004) needs come first, matching Tracer Bullet; the whole schema is this foundation, landed as logical migrations.

1. Enable TimescaleDB and PostGIS and set up the Drizzle Kit migration pipeline plus the sqlx check in CI, satisfies **AC-1**, **AC-7**, **AC-19**.
2. Migration: identity, `feeds` catalog, markets and outcomes and bindings (with location, pricing, fee override, status enum, win conditions), satisfies **AC-1**, **AC-3**, **AC-6**, **AC-11**, **AC-15**, **AC-16**.
3. Migration: trading, positions, trades, and `claims`, with the unique constraints, satisfies **AC-4**, **AC-13**, **AC-14**.
4. Migration: the two hypertables with columnstore, `segment_by`, `order_by`, tick dedupe key, and one configurable retention, satisfies **AC-2**, **AC-7**, **AC-14**.
5. Migration: resolution (with the full oracle snapshot), refunds, creator earnings, satisfies **AC-5**, **AC-12**, **AC-13**.
6. Migration: drafts, chat rooms (seed the single global room via partial unique index), messages, moderation, sync cursors, plus news and intelligence (`news_items`, `country_instability`), satisfies **AC-8**, **AC-9**, **AC-10**, **AC-17**, **AC-18**.
7. Generate Drizzle types for the web and sqlx types for the engine from the one schema, satisfies **AC-1**, **AC-10**.

## Consequences

**Positive**:
- One schema, one owner, read by both languages, so the model cannot drift between web and engine.
- Exact integer money and a chain first source of truth remove float and double counting bugs.
- Map location, multi outcome, claims, and per market fees are in the model now, so those slices need no reshape.
- Hypertables keep price and feed history fast and cheap.

**Negative / tradeoffs**:
- Mirroring the chain needs an indexer that reads at finalized commitment and reconciles periodically; a naive indexer at a lower commitment could mirror a rolled back trade.
- Multi outcome with contiguous ranges is more complex than binary in the program, the pricing, and the UI.
- TimescaleDB hypertables need custom SQL inside the Drizzle migrations.
- Carrying pricing and fee mirror columns couples the schema to on chain layout decisions made in later specs; keep them in step through the shared crate.

**Neutral**:
- Postgres enums are used for small fixed sets; adding a value is a migration, but data sources live in `feeds`, so adding a source is not.
- Continuous aggregates and retention for the hypertables are set later, once real volume is known.

## Follow-up

- [ ] Set hypertable retention and any continuous aggregates once real devnet volume is known (the Timescale guidance says not to guess retention).
- [ ] Consider PostGIS `geography(Point)` for `markets` and `feed_samples` if viewport and radius queries need real spatial indexing; plain lat and lon columns are the v1 choice.
- [ ] Add a periodic reconcile job (spec 0013) that compares mirrored pools and positions to the on chain accounts and flags drift.
- [ ] Consider Postgres row level security as later hardening; v1 enforces authorization in the app and engine layers.
- [ ] Scalar markets (a value in a range as the bet itself) are deferred; they add a new resolution shape without breaking this model.
- [ ] Keep the mirror columns (pricing_kind, liquidity_param, fee overrides, binding_hash) in step with the on chain layouts defined in specs 0005, 0008, 0011, 0012 through the shared Rust crate.

## Rationale

Reasoning, options, and references: see [rationale.md](rationale.md).
