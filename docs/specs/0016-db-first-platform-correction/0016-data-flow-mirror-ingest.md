# 0016 child: data flow, mirror and ingest (the DB first standard)

## Summary

The engine writes, the web reads. Every feed is ingested on a schedule into Railway Postgres; the chain is mirrored into the same database by the engine indexer and, for the user's own transaction, by the web submit path right after confirmation. Web read routes return rows only, in one database round trip. Price history comes from trades. Mirror rows are keyed by wallet public key and stamped with the slot they were read at, so two writers never fight. This child owns AC-1 to AC-7 of the umbrella.

## Standard definition

**Canonical pattern**:

```text
engine (Rust)                         Railway Postgres                        web (Next.js)
feed jobs ──schedule──▶ map_events_latest (current), map_events    ◀──one query── /api/map/*, /api/news,
                        (history), news_items, quotes,                           /api/country, /api/markets,
                        country_instability, country_briefs,                     /api/vault, /api/portfolio,
                        feed_jobs, api_budgets                                   /api/session, ticks
chain indexer ──finalized─▶ markets, market_outcomes, positions, trades,
                            claims, refunds, lp_positions, lp_events,
                            sessions, resolutions, vault_snapshots; drains mirror_backlog
web /api/tx/execute ──after confirm──▶ the same chain tables from the tx events (keyed by tx_sig),
                                       else one row into mirror_backlog
web /api/tx/build ──RPC once──▶ prices the trade from the live market account (money truth)
web /api/account ──RPC, cached 60 s──▶ SOL and tUSDC balances only (not program state)
```

**Replaces**:
- Any chain client or upstream fetch inside a web read route or `apps/web/lib` read helper.
- The in process feed cache (`features/map/feeds/cache.ts`) as a data source; the adapters move to the engine.
- `price_ticks` as the chart source.

**Enforcement**:
- ESLint `no-restricted-imports` for `apps/web/app/api/**` and `apps/web/lib/**` forbidding `@gev/domain/client`, `@solana/web3.js`, `@anchor-lang/core`, `@solana/spl-token` and `@/features/map/feeds/*`, with an allow list of exactly: `app/api/tx/build`, `app/api/tx/execute`, `app/api/faucet`, `app/api/account`, `lib/tx.ts`, `lib/chain-ingest.ts`, `lib/solana.ts`. A second custom rule bans bare `fetch(` in the same folders outside the allow list (the geocoder proxy is allow listed by path). This is the only gate; there is no grep gate.
- `scripts/verify-reads.ts` hits every read route twice against a production build and fails if any p95 exceeds the budget (150 ms in region, 400 ms locally over the public URL) or a route's chunk contains the Anchor client.
- Startup checks in `apps/web/lib/db.ts` and `apps/engine/src/config.rs`: a `DATABASE_URL` host of `localhost` or `127.0.0.1` aborts with `DATABASE_URL must be the Railway database`.
- Per route rule: one database round trip per read route (one query with joins or CTEs); a review gate in `/check review`.

**Rollout**: `READ_SOURCE` is one comma separated list of route keys that read the database (`READ_SOURCE=markets,vault,map.quakes,map.news,news,country,ticks,portfolio,session`). It is parsed once in `apps/web/lib/read-source.ts` against a typed union of keys; an unknown key aborts at startup; a flip is a redeploy. The live code path for a route is deleted once its key has been on for a verified week; the variable is removed when every route is on.

**Exceptions**:
- `/api/tx/build` reads the market and vault accounts once over RPC to price a trade.
- `/api/tx/execute` sends the transaction and writes the mirror rows (the one web write).
- `/api/faucet` mints over RPC.
- `/api/account` reads SOL and tUSDC balances over RPC, cached 60 seconds per wallet, refreshed by the submit path after the wallet's own transaction.
- Camera images and radio audio load client direct (spec 0006 AC-11, spec 0014 AC-11); the geocoder stays a proxied cached lookup (spec 0005 AC-11).

## Feature design

**Data model** (migrations `0004a` enum value, `0004b` everything below; existing tables from spec 0002 stay):

| Table | Key fields | Notes |
|---|---|---|
| `map_events_latest` | `layer` text, `event_key` text, `name`, `geom` point 4326, `latitude`, `longitude`, `country` char(2) null, `props` jsonb, `observed_at`, `expires_at` | pk `(layer, event_key)`; upserted on every ingest; GiST on `geom`; btree `(layer, observed_at)`; serves every `/api/map/[layer]` read |
| `map_events` (hypertable, PostGIS) | `time` (observed_at), `layer`, `event_key`, `geom`, `latitude`, `longitude`, `country`, `props` | unique `(layer, event_key, time)`; `segment_by = layer`, `order_by = time desc`; history for tracks and counts only; per layer retention (below) |
| `instruments` | `id`, `symbol` unique (Finnhub form), `yahoo_symbol` not null, `google_symbol` not null, `kind` (`stock` or `crypto`), `name`, `exchange`, `exchange_lat`, `exchange_lon`, `active` | seeded by migration; crypto rows pin to one of eight fixed ring coordinates |
| `quotes` (hypertable) | `time`, `instrument_id` fk, `price` numeric(20,8), `prev_close` numeric(20,8), `source` text, `sources_agreeing` smallint | unique `(instrument_id, time)`; `segment_by = instrument_id`; retention 90 days |
| `country_briefs` | `country` char(2) pk, `brief` jsonb, `computed_at` | one row per country in the bundled set, always present |
| `feed_jobs` | `job` text pk, `layer` text null, `source` text fk `feeds.source`, `interval_secs`, `last_run_at`, `last_success_at`, `last_error`, `last_count` | one row per scheduler job; the freshness key for badges |
| `api_budgets` | `provider` text, `period` date (month start), `used` int, `cap` int, pk `(provider, period)` | written in the same transaction as the fetched rows; reconciled from the provider's remaining count when returned |
| `vault_snapshots` (plain table) | `time` pk, `nav_usd`, `owned_liquidity_usd`, `total_shares`, `fee_pool_usd`, `acc_fee_per_share` numeric(40,0), `open_exposure_usd`, `total_locked_usd` | every 15 minutes; btree on `time` |
| `sessions` | `session_pubkey` pk, `wallet_pubkey`, `expires_ts`, `max_spend_e6` numeric(20,0), `spent_e6`, `sol_lamports`, `revoked_at`, `created_tx_sig`, `slot` | submit path and indexer; `sol_lamports` from the indexer sweep |
| `mirror_backlog` | `tx_sig` pk, `kind`, `first_seen_at`, `attempts`, `last_error` | one small insert when the in request ingest fails; drained by the engine every 60 seconds with `getTransaction` |
| `trades` (alter) | `wallet_pubkey` not null, `user_id` nullable, `prices_after` jsonb (bps per outcome after the trade), `price` = `prices_after[outcome_index]`, `lp_fee`, `creator_fee`, `protocol_fee` filled, `slot` | the chart and history source; `lp_fee + creator_fee + protocol_fee = fee` asserted on ingest |
| `positions` (alter) | `wallet_pubkey` not null, `user_id` nullable, `slot` | unique `(market_id, wallet_pubkey, outcome_index)` |
| `claims`, `refunds` (alter) | `wallet_pubkey` not null, `user_id` nullable, `slot` | a void claim writes `refunds`, never `claims` |
| `lp_positions` (alter) | `wallet_pubkey` unique, `user_id` nullable, `principal_e6`, `fee_checkpoint` numeric(40,0), `fees_claimed_e6`, `unlock_ts`, `slot` | vault child |
| `markets`, `market_outcomes` (alter) | `slot`; `markets.country` char(2) null; `pricing_kind` gains `cpmm` (migration `0004a`) | minimal rows may be created by the submit path |
| `news_items` (alter) | `sentiment_label` text check in (`positive`, `neutral`, `negative`), index `(country, published_at desc)` | `source` holds the provider (`google_news`, `webz`, or the RSS feed name), seeded in `feeds` |

**Ingest schedule** (one `feed_jobs` row per line; a job writes rows, then `last_success_at` only when `last_count > 0`; two consecutive empty runs set `last_error = 'empty result'` and the layer badges stale; every job runs one request at a time with exponential backoff on 429 and 503):

| Job | Source | Interval | Current window (read filter) | Retention (history) | `event_key` | Layer |
|---|---|---|---|---|---|---|
| quakes | USGS all_day | 5 min | 24 h | 7 d | USGS feature id | `quakes` |
| fires | NASA FIRMS VIIRS | 10 min | 24 h | 7 d | `satellite:acq_date acq_time:lat6:lon6` | `fires` |
| conflict | GDELT events, 15 min windows | 15 min | 7 d | 7 d | GDELT GlobalEventID | `conflict` |
| news RSS | the 28 feeds | 5 min | 24 h | kept in `news_items` | `news_items.id` | `news` |
| news per country | Google News RSS (market sources child) | tiered | 24 h | kept | `news_items.id` | `news` |
| news sentiment | webz.io Lite (market sources child) | daily | 30 d | kept | `news_items.id` | `news` |
| flights military | adsb.lol `/v2/mil` | 20 s | 5 min | 6 h | ICAO24 hex | `flights` |
| flights civil | adsb.lol `/v2/point`, 40 hub anchors, one call every 2 s | each anchor every 80 s | 5 min | 6 h | ICAO24 hex | `flights` |
| ships | AISStream WebSocket, batch flush 5 s | continuous | 30 min | 24 h | MMSI | `ships` |
| volcanoes, storms | NASA EONET | 10 min | open events | 30 d | EONET event id | `volcanoes`, `storms` |
| air quality | Open Meteo bulk, curated cities | 30 min | 2 h | 7 d | city slug | `airquality` |
| satellites | CelesTrak element sets (stations, visual) | 6 h | 12 h | 1 d | NORAD catalog number | `satellites` (props hold the element set; the browser propagates positions) |
| quotes | market sources child | tiered | 5 min | 90 d in `quotes` | `instrument_id` | `quotes` |
| instability | engine CII from conflict rows | 15 min | n/a | n/a | n/a | `country_instability` |
| country briefs | engine builder (click model child) | 15 min | n/a | n/a | n/a | `country_briefs` |
| vault snapshot | chain read of the vault account | 15 min | n/a | 1 y | n/a | `vault_snapshots` |
| retention | per layer delete of `map_events` older than its retention | hourly | | | | |

Every ingest row gets `country` at write time (one point in polygon test against the bundled Natural Earth set through the shared country key module), so the brief's counts are a `group by country` over `map_events_latest`, never a per country polygon scan. The `props` keys per layer are exactly the card fields named in the click model child.

**Chain mirror**:
- Indexer (engine): program logs subscription at finalized commitment (spec 0012 AC-11) plus a reconciliation sweep every 5 minutes over open markets, recent positions, LP positions and active sessions with `getMultipleAccounts`, cursor in `sync_cursors`; drains `mirror_backlog` every 60 seconds. Writes markets, outcomes (`current_price` from reserves via the shared curve), positions (snapshot of the account, never summed from trades, spec 0002 AC-14), lp_positions, sessions (including `sol_lamports`), resolutions, vault snapshots.
- Submit path (web): `lib/chain-ingest.ts` `recordFromChain(connection, signature, walletPubkey)` fetches the confirmed transaction, decodes events with the Anchor event coder (`Traded`, `Claimed`, `LpDeposited`, `LpWithdrawn`, `LpFeesClaimed`, `SessionCreated`, `SessionRevoked`, `MarketResolved`, `MarketVoided`), upserts a minimal `markets` row on `market_pubkey` if missing (question empty, status open, outcome count and pricing kind `cpmm` from the event, later enriched by the indexer with `on conflict do update` on the non null fields only), then the event rows keyed by `tx_sig`. On any failure it writes one `mirror_backlog` row and returns; the response to the user is unaffected because the transaction already succeeded.
- Snapshot race rule: the slot stored is the RPC context slot of the account read (`context.slot`), never the transaction slot; upserts use `do update ... where coalesce(target.slot, 0) <= excluded.slot`; equal slots carry identical bytes, so last writer wins is safe. Event rows use `on conflict (tx_sig) do nothing`.

**API surface** (paths unchanged, sources changed; each is one database round trip):

| Endpoint | Method | Key inputs | Key outputs | Auth | Key errors |
|---|---|---|---|---|---|
| `/api/markets` | GET | `wallet?`, `country?`, `bbox?` | `MarketViewDto[]` from `markets` joined to `market_outcomes` and (with wallet) `positions` | public | 503 db unavailable |
| `/api/markets/[id]/ticks` | GET | `range?` | ticks from `trades.prices_after` bucketed (below) | public | 400, 503 |
| `/api/portfolio` | GET | `wallet` | positions with prices, trades history, realized P&L, LP position, in one query with CTEs | public read of a wallet | 400 |
| `/api/vault` | GET | `wallet?` | latest `vault_snapshots` row plus the wallet's `lp_positions` row | public | 503 |
| `/api/account` | GET | `wallet` | SOL and tUSDC balances (the documented cached chain read) | public | 400 |
| `/api/session` | GET | `wallet` | the active `sessions` row or null | public | 400 |
| `/api/map/[layer]` | GET | `bbox`, `zoom` | rows from `map_events_latest` within bbox and the layer's current window, aggregated server side, plus the layer's `feed_jobs` row | public | 400 |
| `/api/map/[layer]/[eventKey]/track` | GET | layer, event key | last positions from `map_events` | public | 404 |
| `/api/map/instability` | GET | none | `country_instability` joined to the bundled polygons | public | 503 |
| `/api/news` | GET | `country` or `lat`, `lon`, `radiusKm`; `source?` | `news_items` rows | public | 400 |
| `/api/country` | GET | `iso` | `country_briefs.brief` | public | 404 only for an ISO outside the bundled set |
| `/api/tx/build` | POST | as today plus vault and session kinds | unsigned tx, `signer` | Privy | 401, 403, 409 |
| `/api/tx/execute` | POST | signed tx, `marketId?` | signature; writes mirror rows or a backlog row | Privy | 401, 409 |

**Chart grouping** (ticks route): bucket by `time_bucket` sized from the requested range (1 minute up to 6 hours, 5 minutes up to 24 hours, 1 hour beyond); take the last trade per bucket ordered by `(slot, tx_sig)`; seed the series with the market's opening prices (`p0_bps` for two outcomes, the equal split otherwise) so a market with no trades renders a flat line.

**Value sourcing**:
| Action | Value produced / displayed | Source |
|---|---|---|
| Market list | reserves, prices, status, outcome count | `markets`, `market_outcomes.current_price` (indexer from the account, shared curve for bps) |
| Market list with wallet | the wallet's shares and cost basis per outcome | `positions` rows (account snapshot keyed by wallet) |
| Sell ticket | held shares | `positions` row written by the submit path right after the last trade, else the indexer |
| Price chart | bps per outcome over time | `trades.prices_after` from the `Traded` event's `prices_bps_after` |
| Fee columns | lp, creator, protocol | the `Traded` event's three fee fields |
| Portfolio history and realized P&L | trades, cost basis removed, payouts, refunds | `trades`, `claims`, `refunds` |
| Vault panel | NAV per share, capital, reserved, at risk, fee APR, NAV change, shares, value, pending fees | `vault_snapshots` latest and 7 day old, `lp_positions` (formulas in the vault child) |
| Account balances | SOL and tUSDC | the cached chain read in `/api/account` |
| Map layer | points, props, freshness | `map_events_latest`, its `feed_jobs` row |
| Stale badge | age, failed | `now - feed_jobs.last_success_at`, `feed_jobs.last_error` |
| Country brief | everything in the brief | `country_briefs.brief` (built in the engine from the named tables) |
| Session status | remaining time, spent, SOL left | `sessions` row |
| Trade ticket price | shares out, avg price | the build route's one live account read (money truth) |

**Key invariants**:
- One writer per feed table; two idempotent writers per chain table keyed by `tx_sig`, later slot wins on snapshots.
- A web read route never opens a chain connection or an upstream socket (lint gate) and issues one database round trip.
- `positions` are snapshots of the account, never sums of trades.
- Every feed row has `observed_at` and `country`; every job has a `feed_jobs` row; an empty run never advances freshness.
- A confirmed transaction always ends in the mirror: in request, or through `mirror_backlog`.

**Security model**: the engine holds the service credentials (`DATABASE_URL` Railway, `FINNHUB_API_KEY`, `NEWS_LITE_API_KEY`, keeper keys). The web holds `DATABASE_URL` and the user submit RPC lane; it writes only rows derived from a transaction the caller just signed, keyed by that transaction. A read only Postgres role for the web is a follow up.

**Configuration required**:
- `DATABASE_URL`: resolved at start from `RAILWAY_DATABASE_PUBLIC_URL` (local) or `RAILWAY_DATABASE_URL` (deployed); a `localhost` host aborts.
- `READ_SOURCE`: comma separated route keys on `db` during rollout (web).
- `FINNHUB_API_KEY`, `NEWS_LITE_API_KEY`: engine only.
- `NEXT_PUBLIC_REALTIME_WS_URL`: set when slice 12 lands.

**Critical test scenarios**:
- Happy path: the engine ingests quakes; `/api/map/quakes` returns those rows in one query within budget and shows the job's `last_success_at`, verifies **AC-1**, **AC-2**, **AC-5**, **AC-7**.
- Chain: a buy confirms; the same request writes the trade, position and prices from the event; `/api/markets?wallet=` shows the shares with no RPC, verifies **AC-3**, **AC-1**.
- Backlog: the database insert fails after confirmation; a `mirror_backlog` row exists; the engine drain writes the trade within 60 seconds, verifies **AC-3**.
- Race: the indexer writes a position at slot 100 after the submit path wrote slot 101; the row keeps slot 101, verifies **AC-2**.
- Chart: two buys in one bucket yield one tick (the later slot); a market with no trades renders the opening prices; `price_ticks` stays empty, verifies **AC-4**.
- Env: `DATABASE_URL=postgres://...@localhost` aborts both apps with the named error, verifies **AC-6**.
- Independence and staleness: the fires feed returns zero rows twice; quakes still refresh; fires badges stale and its old rows stay, verifies **AC-7**.
- Lint: importing `@gev/domain/client` from a read route fails the lint gate, verifies **AC-1**.

## Rationale (short)

Precomputing in the engine is the only design where a click costs a row lookup and N viewers cost one upstream call; it is what specs 0002 and 0012 already state. Keying mirror rows by wallet removes the impossible dependency on a Privy identity the engine never sees. Events that carry their rows keep the submit path free of account reads, and the backlog turns "best effort" into "never lost". The latest table beside the history hypertable is what makes the map read one indexed scan.
