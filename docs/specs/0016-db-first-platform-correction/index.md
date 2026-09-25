# 0016. DB first platform correction

**Date**: 2026-09-22
**Status**: Accepted

## Summary

The platform today reads almost everything live: the web app scans the Solana chain and calls the upstream data sources on every request, so every click waits on the network and nothing is precomputed. This spec corrects the structure to what the specs always intended: a Rust engine ingests every feed and mirrors the chain into the Railway Postgres in the background, and the web app reads only database rows (later with a Redis snapshot on top). Trades stay the one direct chain path (build, sign, send over RPC, then the confirmed transaction is written to the database in the same request). It also fixes four product decisions the user made: the liquidity vault pays fees out like TikTok Battle Bet (separate fee vault plus a claim), session keys give 24 hours of popup free trading with no spend cap, clicking a country opens a full WorldMonitor style brief while everything else shows a card on the map, and stocks, crypto and Google News become first class market sources with the webz.io budget spent on the twenty most unstable countries.

## Structure

This is an umbrella. Each child is buildable on its own; this file holds the contract between them, the ordered build plan, and the migration plan.

- [0016-data-flow-mirror-ingest.md](0016-data-flow-mirror-ingest.md): the DB first standard: who writes what, when, the data model additions, and the rule that web reads never touch RPC or an upstream feed. Supports the performance and correctness decision.
- [0016-vault-fee-model.md](0016-vault-fee-model.md): the LP vault gets a separate fee vault, a per share fee accumulator, and a claim instruction, exactly the TikTok Battle Bet model. Replaces spec 0011 AC-4 and sets the devnet fee to a non zero value (amends 0011 AC-11).
- [0016-session-keys.md](0016-session-keys.md): the 24 hour popup free session key flow, no spend cap, create and revoke in the account panel. Completes spec 0004 AC-14.
- [0016-click-model-country-brief.md](0016-click-model-country-brief.md): country click opens the full side brief with markets; every other click is a card anchored on the map. Amends spec 0005 AC-4.
- [0016-market-sources-stocks-crypto-news.md](0016-market-sources-stocks-crypto-news.md): curated stocks and crypto quotes from Finnhub, Yahoo and Google Finance (crypto from CoinGecko, Binance and Yahoo), Google News RSS for every country, webz.io Lite for the top twenty crisis countries within a hard monthly budget. Extends spec 0006.
- [0016-ui-direction.md](0016-ui-direction.md): full bleed globe, dense HUD, the brief and card designs, the anti cheap checklist, and the security headers. Amends spec 0003 AC-5 and adds the missing screens.

## Requirements

**User stories**:
- As a trader, I want every screen to open instantly and show live data so that I can act on the world as it happens.
- As a liquidity provider, I want to see and claim the fees my capital earned, separate from the value of my shares.
- As a trader, I want one approval a day and then popup free buys and sells.
- As an analyst, I want a country click to show everything we know about that country, including its markets, and a click on anything else to explain that thing right where it is on the map.
- As a market maker, I want stocks, crypto and news to be sources I can create and resolve markets on.

**Acceptance criteria** (the contract; each child names the ones it owns):

Data flow and performance (child: data flow)
- **AC-1**: No web request path reads the Solana chain or an upstream feed, except the allow list: `/api/tx/build`, `/api/tx/execute`, `/api/faucet` and `/api/account` (balances only, cached 60 seconds), plus `lib/tx.ts`, `lib/chain-ingest.ts` and `lib/solana.ts`. Every other read route (`/api/markets`, `/api/vault`, `/api/map/*`, `/api/news`, `/api/country`, ticks, portfolio, session) is served from Postgres rows (and, once built, the Redis snapshot). An ESLint rule enforces the allow list; there is no grep gate.
- **AC-2**: The engine ingests every layer's feed on its own schedule into Postgres (`map_events_latest`, `map_events`, `news_items`, `quotes`, `country_instability`, `country_briefs`, `feed_jobs`) and mirrors the chain (`markets`, `market_outcomes`, `positions`, `trades`, `claims`, `refunds`, `lp_positions`, `lp_events`, `sessions`, `resolutions`, `vault_snapshots`) at finalized commitment, keyed by wallet public key and stamped with the read slot, idempotently (a re run never duplicates or double counts).
- **AC-3**: A confirmed trade is written to the database by the web submit path within the same request (the "whoever sends, writes" rule): `/api/tx/execute` fetches the confirmed transaction, parses the program events (which carry every field the rows need), upserts a minimal `markets` row if missing, then `trades`, `positions`, `market_outcomes`, `lp_events`, `lp_positions` and `sessions` keyed by transaction signature. If that write fails it records the signature in `mirror_backlog`, which the engine drains every 60 seconds; a confirmed transaction is therefore never lost.
- **AC-4**: Price history is derived from trades. The `Traded` event carries every outcome's post trade price in basis points; `trades.prices_after` stores it; the chart reads trades bucketed by time with the last trade per bucket ordered by slot then signature, seeded with the opening prices. Nothing writes `price_ticks`; the web never reads it.
- **AC-5**: Every read route issues at most one database round trip (one query with joins or CTEs, no sequential awaits, no N plus 1). Server side p95 for every read route is at or below 150 ms measured in region (the deployed web service against the private Railway URL); a local run over the public URL has a looser 400 ms budget. No read route bundles the Anchor client or `@solana/web3.js`.
- **AC-6**: The web and the engine both connect to the Railway database: locally through `RAILWAY_DATABASE_PUBLIC_URL`, deployed through `RAILWAY_DATABASE_URL`, with `DATABASE_URL` set from the right one at start. A start with a `localhost` database URL fails fast with a named error. The local docker database is not used.
- **AC-7**: Every dynamic map layer request is independent: a slow or failed layer never delays another layer's data. Each layer has its own current window (a time to live the read filters on) and its own retention; a feed job whose run returns zero rows twice in a row is marked failed so stale rows are never shown as live; staleness comes from that layer's `feed_jobs` row.

Vault (child: vault fee model)
- **AC-8**: The LP share of every trading fee is moved into a separate `fee_vault` token account and accrued with a per share accumulator (`acc_fee_per_share`, scaled by 1e12), never added to `owned_liquidity_usd`. Net asset value moves only with house profit and loss. The new fields fit in the existing account padding, so no account relayout or re bootstrap is needed.
- **AC-9**: A provider can claim pending fees with `claim_lp_fees` at any time, including while the deposit lock holds; `deposit_lp` and `withdraw_lp` first pay out pending fees, then move shares. Pending fees equal `shares * (acc_fee_per_share - fee_checkpoint) / 1e12` byte for byte in the program, the shared crate, the TypeScript mirror, and the LiteSVM tests.
- **AC-10**: The vault panel shows, from database rows: NAV per share, vault capital with reserved and at risk amounts, seven day fee APR from `vault_snapshots` (with a separate seven day NAV change), the provider's shares and their value, pending fees, lock state, and the three actions deposit, withdraw and claim fees, plus a Solscan link after each transaction.
- **AC-19**: Devnet runs with `trading_fee_bps = 150` (the mainnet target) so fees, claims and the APR are verifiable end to end on devnet; this amends spec 0011 AC-11's devnet value of zero. Devnet holds play money only.

Sessions (child: session keys)
- **AC-11**: A signed in user can start a session from the account panel with one wallet approval; the session key lives in the browser, is valid 24 hours by default (selectable up to the on chain maximum of 7 days), and has no spend cap (the on chain `max_spend_usd` is `i64::MAX`, the UI shows no cap, and the program adds spend with saturating arithmetic).
- **AC-12**: While a session is active, buys and sells are signed locally by the session key and submitted with no wallet popup; a session that expired, was revoked, or whose key holds too little SOL falls back to the wallet popup with a clear notice. Revoke closes the session on chain, revokes the token delegate, and returns the session key's remaining SOL. Rent for a position opened through a session belongs to the owner, never to the session key.
- **AC-13**: The status bar shows the active session's remaining time and spent amount from the mirrored `sessions` row.

Click model and country brief (child: click model)
- **AC-14**: Clicking any country polygon (even with the instability layer off) opens the country brief in the side panel: header with flag, name and ISO code; instability index with trend and the four sub scores; a five factor scorecard; economy facts; security facts; live hazard counts; the country's news with sentiment where available; the country's open markets with a create market action. Every country in the bundled set has a brief row (empty sections say "no data yet"); it renders from `country_briefs` in one request within the p95 budget.
- **AC-15**: Clicking any non country feature (plane, ship, quake, fire, volcano, storm, air quality, satellite, camera, news marker, quote pin, static infrastructure) opens a card anchored to that point on the map, with the layer's field set, its linked markets and a create market action; nothing opens in the side panel. Clicking the map elsewhere closes the card.

Market sources (child: market sources)
- **AC-16**: The engine ingests a curated instrument list (about sixty stocks and thirty crypto assets) into `quotes` on a tiered cadence that stays inside every source's free limit (Finnhub at most 60 calls a minute, Yahoo one call every two seconds, Google Finance one page every ten seconds; crypto from CoinGecko, Binance and Yahoo), stores an observed price (never an average) with the count of sources agreeing inside a five minute window, pins each instrument to its exchange on the map, and can back a market resolved on its price with a quorum of two sources.
- **AC-17**: Google News RSS is fetched per country on a tiered schedule (top twenty by instability every fifteen minutes, next eighty hourly, the rest every six hours, one request at a time with backoff) into `news_items`; webz.io Lite is fetched only by the engine for the twenty countries with the highest instability score, once a day plus a second page for the top ten, under a hard monthly cap tracked in `api_budgets` (reconciled from the API's `requestsLeft`) so the 1,000 request plan is never exceeded. No user action ever triggers an external news request.

UI (child: UI direction)
- **AC-18**: The globe fills the viewport (initial camera shows the globe at roughly ninety percent of the viewport height) with the HUD overlaid; panels, cards and the brief follow the 0003 tokens and the design checklist in the UI child, including the security headers; a review against that checklist passes.

## Decision

**Chosen option**: Option 2: strangler correction to a DB first architecture, keeping the engine, the program and the web app, replacing every live read path with database reads behind the same routes, and adding the four product decisions as child specs.

The engine becomes the only writer of feed and chain data (plus the web submit path for the user's own transactions), the web becomes a reader, and the four product decisions land as separate child specs so each can be built and verified on its own.

**Implementation skills**: `axum-web-framework` (`manutej/luxor-claude-marketplace`, `.agents/skills/axum-web-framework/`) · `solana-dev` (`solana-foundation/solana-dev-skill`, `.agents/skills/solana-dev/`) · `drizzle-orm-patterns` (`giuseppe-trisciuoglio/developer-kit`, `.agents/skills/drizzle-orm-patterns/`) · `postgres` and `setup-timescaledb-hypertables` (`timescale/pg-aiguide`, `.agents/skills/postgres/`, `.agents/skills/setup-timescaledb-hypertables/`) · `privy` (`privy-io/privy-agentic-wallets-skill`, `.agents/skills/privy/`) · `maplibre-tile-sources` (`maplibre/maplibre-agent-skills`, `.agents/skills/maplibre-tile-sources/`) · `turborepo` (`vercel/turborepo`, `.agents/skills/turborepo/`).

## Cross child contracts

- **One writer per table.** Feed tables (`map_events_latest`, `map_events`, `news_items`, `quotes`, `country_instability`, `country_briefs`, `feed_jobs`, `api_budgets`, `vault_snapshots`) are written by the engine only. Chain mirror tables are written by the engine indexer and by the web submit path, both keyed by `tx_sig` for event rows and by the account's primary key plus the read `slot` for snapshots, so either can run first and the later slot always wins.
- **Wallet is the identity in mirror rows.** Every mirror row carries `wallet_pubkey`; the Privy `user_id` is nullable and back filled by the web on sign in. The engine never needs a Privy identity.
- **Events carry the rows.** The program's `Traded`, `Claimed`, `LpDeposited`, `LpWithdrawn`, `LpFeesClaimed`, `SessionCreated` and `SessionRevoked` events include every field the mirror rows need (post trade prices, the three fee parts, outcome and shares on claim), so the submit path never reads an account to write a row.
- **Read model shape.** Every read route returns rows shaped as today's DTOs (`MarketViewDto`, `MapLayerResponse`, the brief, the vault view) so the UI keeps its contracts while the source changes underneath; every read route is one database round trip.
- **Freshness is data.** Every feed row carries `observed_at`; every scheduler job has a `feed_jobs` row with `last_success_at`, `last_error`, `last_count`, `interval_secs`. The UI computes staleness from these, never from a request timing. A section of the brief carries the freshness of its own source, not the brief's build time.
- **One country key.** `packages/domain/src/geo/country-key.ts` resolves a Natural Earth feature to ISO2 (`ISO_A2_EH`, else `ISO_A2`, else `WB_A2`, plus a committed override map for the `-99` cases such as France, Norway and Kosovo); the hit layer, the brief builder, the ingest country tagging and `news_items.country` all use it.
- **Card fields are the ingest contract.** The click child's per layer card tables name the exact `props` keys each ingest job writes.
- **Money truth.** Amounts shown in a trade ticket at trade time come from the chain (the build route reads the market account once to price the trade); the database is display and history. Positions shown after a trade come from the row the submit path just wrote, then from the indexer.
- **Env contract.** `DATABASE_URL` is the only variable the code reads; the start script resolves it from `RAILWAY_DATABASE_PUBLIC_URL` (local) or `RAILWAY_DATABASE_URL` (deployed). `READ_SOURCE` is one comma separated list of route keys that read the database during rollout. Keys `FINNHUB_API_KEY`, `NEWS_LITE_API_KEY`, `HELIUS_KEEPER_*` stay server only.

## Build plan

Ordered by Tracer Bullet, with the first slices chosen so the app becomes fast before it becomes complete. Each slice is a thin end to end thread through engine, database and web.

1. **Fast first: bundle split and Railway wiring.** Read routes import only `@gev/domain/pricing-multi`, `@gev/domain/portfolio` and pure modules (the Anchor client stays in the allow listed files); the ESLint allow list rule lands; `DATABASE_URL` resolves from the Railway public URL locally, a `localhost` URL fails fast; `npm run engine` runs the engine against Railway; the verify script for route p95 exists, satisfies **AC-1**, **AC-5**, **AC-6**.
2. **Migrations.** `0004a` adds the `cpmm` enum value alone (an enum value cannot be added and used in one transaction); `0004b` is the target schema from the data flow child: `map_events_latest`, `map_events` (hypertable, PostGIS), `quotes` (hypertable), `instruments` with its seed, `country_briefs`, `feed_jobs`, `api_budgets`, `vault_snapshots` (plain table), `sessions`, `mirror_backlog`; the `wallet_pubkey` and `slot` columns and the new unique keys on the mirror tables; `trades.prices_after` and the three fee columns filled; `lp_positions` fee fields; `markets.country`; `news_items.sentiment_label` and the country index, satisfies **AC-2**, **AC-3**, **AC-4**, **AC-8**, **AC-13**, **AC-16**, **AC-17**.
3. **Program events.** `Traded` gains `prices_bps_after`, `lp_fee`, `creator_fee`, `protocol_fee`; `Claimed` gains `outcome` and `shares_redeemed`; `Position.rent_payer` is the session owner when a session signs; session spend uses saturating arithmetic; IDL sync, LiteSVM tests updated, devnet upgrade (no account relayout), satisfies **AC-3**, **AC-4**, **AC-12**.
4. **Chain mirror thread.** Web submit path ingest (`lib/chain-ingest.ts`) for trades, positions, prices, LP events, sessions, with the minimal markets upsert and `mirror_backlog`; engine indexer from program logs at finalized commitment with the cursor, the 5 minute account sweep (including `sessions.sol_lamports`) and the backlog drain; `/api/markets`, `/api/vault`, ticks, portfolio and session read rows; price chart from `trades.prices_after`; `price_ticks` writes retired, satisfies **AC-1**, **AC-2**, **AC-3**, **AC-4**.
5. **First feed thread: quakes, news, conflict, instability.** Those adapters move into the engine scheduler writing `map_events_latest`, `map_events`, `news_items`, `country_instability`, each with a `feed_jobs` row and the empty result rule; `/api/map/*`, `/api/map/instability`, `/api/news` read rows; independent per layer fetch in `useLiveLayerData`; stale badges, satisfies **AC-1**, **AC-2**, **AC-7**.
6. **Remaining feeds into the engine.** Flights (global military plus hub round robin), ships (AISStream stream), fires, volcanoes, storms, air quality, satellites (element sets; positions propagated in the browser), each with its own current window and retention, satisfies **AC-2**, **AC-7**.
7. **Market sources.** Instruments and quotes on the tiered cadence, exchange pins and the `quotes` layer, price markets with quorum; Google News tiers; webz.io top twenty with the budget table, satisfies **AC-16**, **AC-17**.
8. **Vault fee model.** Program change (fee vault, accumulator, claim; fields in padding), shared crate and TypeScript mirror, LiteSVM tests, devnet `trading_fee_bps = 150`, `vault_snapshots` writer, vault panel, satisfies **AC-8**, **AC-9**, **AC-10**, **AC-19**.
9. **Session keys.** Browser key, create and revoke in the account panel (the create transaction bundles the revoke of any previous session), local signing in the trade path, `sessions` mirror, status bar, satisfies **AC-11**, **AC-12**, **AC-13**.
10. **Click model and brief.** Always on country hit layer, country tagging at ingest, `country_briefs` builder for every country, the brief panel, per layer map cards, satisfies **AC-14**, **AC-15**.
11. **UI direction pass.** Full bleed globe, HUD, cards, brief and panels to the checklist, the security headers, satisfies **AC-18**.
12. **Redis snapshot and realtime.** Write through snapshot for odds, portfolio and map tiles; the engine WebSocket wired to the web (`NEXT_PUBLIC_REALTIME_WS_URL`), per spec 0012, satisfies **AC-5** at scale.
13. **Deploy web and engine to Railway** (private database URL), after everything runs locally against Railway, satisfies **AC-6** deployed.

## Migration plan

**Strategy**: strangler with a read source switch.
**Phases**:
1. New tables and columns land beside the old ones (migrations 0004a and 0004b on Railway); nothing reads them yet.
2. The engine starts writing; each read route is keyed in `READ_SOURCE` (`db` for the listed keys, `live` otherwise) and flipped once its rows are proven; the live code is deleted once every route is on `db`.
3. The program upgrade (new event fields, vault fields in existing padding, session rent rule) is a normal devnet program deploy; existing accounts keep their layout and read the new fields as zero, which is the correct initial value; `lp_positions.principal_e6` starts at zero for existing providers and is corrected on their next deposit or withdraw.
4. `price_ticks` stops being written in phase 2; the table is dropped in a later migration once the chart reads trades.
**Rollback**: remove a route key from `READ_SOURCE` to send it back to `live`; the old code stays until phase 2 ends. The program upgrade rolls back by redeploying the previous build; new fields sit in padding, so the old build reads the accounts unchanged.
**Risks**: the indexer and the submit path racing on the same signature (solved by upserts keyed on `tx_sig` and the later slot winning on snapshots); a trade lost while the engine is down (solved by `mirror_backlog`); feed schedules overrunning budgets (solved by the tiered cadences, `feed_jobs` and `api_budgets`); the Google Finance page markup changing (solved by the empty result rule and the median over sources, Finnhub as the anchor).

## Consequences

**Positive**:
- Reads become single database lookups: instant screens, no upstream or chain latency on a click, and one upstream call feeds every viewer.
- One writer per table and events that carry their rows make provenance, freshness and idempotency explicit and testable.
- The vault, sessions, brief and cards match the reference products the user pointed at.

**Negative / tradeoffs**:
- The engine must run for the app to be live; a stopped engine means stale data (shown honestly with badges), not missing data.
- Three stock quote parsers to maintain; the Google Finance parser is undocumented and can break without notice (the empty result rule catches it).
- The webz.io budget is small; only twenty countries get sentiment tagged news, the rest rely on RSS.
- Fixed per feed intervals replace spec 0012 AC-5's viewer aware adaptive scheduler for V1; that adaptivity returns with slice 12.
- A session secret with no cap in browser storage is a real exposure; devnet only, mitigated by the security headers, and a mainnet follow up.

**Neutral**:
- `price_ticks` is retired; the hypertable stays until the chart is proven on trades.
- Specs 0011 AC-4 and AC-11 (devnet fee), 0003 AC-5 and 0005 AC-4 are amended by the children; the old files get a pointer line, their content stays as history.
- The cameras catalog stays the bundled data file; no table.

## Follow-up

- [ ] Mainnet: a capped session option and non extractable key storage (WebCrypto or passkey bound) before any mainnet switch.
- [ ] Postgres role split: a read only role for the web app on mirrored tables (spec 0002 AC-9) once the engine is deployed.
- [ ] Drop `price_ticks` in a later migration after two weeks of trade based charts.
- [ ] Spec 0012 realtime child (Redis snapshot plus WebSocket, adaptive scheduler) becomes the next umbrella step once slices 1 to 11 are verified.
- [ ] Admin console instrument management (spec 0015) once the seed list needs editing.

## Rationale

Reasoning, options, the measurements and the current state audit: see [rationale.md](rationale.md).
