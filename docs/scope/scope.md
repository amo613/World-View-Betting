# Scope: God's Eye View Prediction Market

A live map of the real world where people bet in Solana on real events, crypto and commodity prices, quakes, fires, flights, weather and world tensions, with every market resolved from free public data, not a paid oracle. For a global audience of world watchers and crypto native bettors. Devnet first, so the whole thing runs on chain with play money and the switch to mainnet is a value change, not a rebuild.

**Build approach:** Tracer Bullet (prove the whole pipe with one thin real thread through every layer, then thicken each segment).
**Workflow:** Beta (after /develop, run /check verify then /test). The project default; money and chain features carry a · GA tag for extra rigor. /architect is the recommended first stop for a feature with a real decision, but skippable when you already know the build. Any feature can carry its own tag to do more or less.

_These are recommendations to keep your build orderly, not requirements. Skip anything that does not fit: if you already know how to build a feature, use /develop and skip /architect. You decide when a feature is done._

## At a glance

| # | Feature | Phase | Status |
|---|---------|-------|--------|
| 1 | Stack and architecture | Foundation | in-progress |
| 2 | Coding standards and tooling | Foundation | done |
| 3 | Data model | Foundation | in-progress |
| 4 | Design system and map UI foundation | Foundation | in-progress |
| 5 | Core betting loop | Slice 1 | in-progress |
| 6 | Live intelligence map layers | Slice 2 | in-progress |
| 7 | Free data feeds and pull oracle | Slice 2 | in-progress |
| 8 | Resolution, refunds and failure safety | Slice 3 | in-progress |
| 9 | LLM market factory | Slice 4 | in-progress |
| 10 | Community markets from templates | Slice 4 | in-progress |
| 11 | Trading, pricing and positions | Slice 5 | in-progress |
| 12 | Protocol fees and creator revenue share | Slice 5 | in-progress |
| 13 | Realtime and scale hardening | Slice 6 | in-progress |
| 14 | Chat and social layer | Slice 7 | in-progress |
| 15 | Radio stations module | Slice 7 | in-progress |
| 16 | Admin and moderation | Slice 8 | in-progress |
| 17 | Legal notice and terms | Slice 8 | planned |
| 18 | DB first platform correction (from spec 0016) | Slice 0 | in-progress |
| 19 | Parimutuel pool markets (from spec 0018) | Slice 9 | in-progress |
| 20 | Event markets and optimistic resolution (from spec 0017) | Slice 9 | in-progress |
| 21 | Information and engagement wave (from spec 0019) | Slice 10 | in-progress |
| 22 | Platform protection and the NGINX edge (from spec 0020) | Slice 11 | in-progress |
| 23 | OSINT channel intelligence (from spec 0021) | Slice 12 | in-progress |

## Foundations

### 1. Stack and architecture · in-progress · GA
Decide the whole stack and scaffold a runnable monorepo so every later slice builds on real structure. The backend is Rust for the engine, oracle and keeper to pair with the Rust Anchor program; the web app is TypeScript. (basis: foundations before features; your TikTok-Battle-Bet and Solana-Stock-Comparison monorepos.)
**Done when:** the stack is recorded in a spec, and the empty monorepo boots locally, builds, and connects to Postgres, Redis and a Solana devnet endpoint.
- [x] Decide the stack (spec): /architect stack and architecture
- [x] Scaffold from the decision: /develop stack and architecture (monorepo builds: anchor program `market.so` + IDL, Rust engine, Next.js web)
- [ ] Smoke check it runs: /test (needs the Railway Postgres, Redis, and a devnet RPC endpoint wired first)
Spec [0001](../specs/0001-stack-and-architecture/index.md) · code in apps/web, apps/engine, programs/market, crates/shared, packages/

### 2. Coding standards and tooling · done
Capture conventions from the real scaffold, then install lint, format, type strictness and pre commit, so all later code follows one standard. (basis: capture from the real project, not guesses.)
**Done when:** root AGENTS.md reflects the real stack, and lint, format and pre commit run clean.
- [x] Capture conventions and tooling: /audit (root AGENTS.md, CLAUDE.md, coding standards, installed skills)
- [x] Install and wire tooling: /develop (Prettier, ESLint + Next plugin, rustfmt, husky pre-commit with lint-staged); lint, format, and typecheck run clean · config in root and .husky/

### 3. Data model · in-progress · GA
The core entities everything rests on: users and wallets, markets, outcomes, oracle bindings, positions, trades, claims, resolutions, refunds, feed cache, chat messages, moderation actions and fees, with map location and multi outcome. (basis: a wrong data model is the most expensive thing to redo.)
**Done when:** entities and relationships support every later slice (map, oracle, trading, fees, refunds, payouts, factory, chat, admin) without a breaking migration.
- [x] Design it (spec): /architect data model
- [ ] Build it: /develop data model
   - [x] Migration pipeline plus markets, outcomes, bindings core (AC-1, AC-3, AC-6, AC-11, AC-15, AC-16) (PostGIS/AC-19 deferred to the map feature per 0002 follow-up, plain lat/lon for v1)
   - [x] Trading, positions, claims, and the two hypertables (AC-2, AC-4, AC-7, AC-13, AC-14) (hypertables live with compression + retention policies)
   - [x] Resolution, refunds, social, moderation, sync cursor (AC-5, AC-8, AC-9, AC-12) (single global chat room seeded and enforced)
   - [ ] Generate Drizzle and sqlx types from the one schema (AC-1, AC-10) (Drizzle types available via schema exports; sqlx wiring deferred to the first engine query, feature 5)
- [ ] Verify it: /check verify data model
- [ ] Test it: /test data model
- [ ] Review it (fresh model): /check review data model
- [ ] Document it: /document data model
Spec [0002](../specs/0002-data-model/index.md) · code in packages/db/src/schema.ts, drizzle/ (migration applied and verified against local TimescaleDB)

### 4. Design system and map UI foundation · in-progress
The dark Ground Station intelligence look, the map shell with 2D and 3D modes, base components, and a first class news shell, so every screen feels like one product and stays accessible. (basis: God's Eye View, Osiris and WorldMonitor visual language; every page depends on it.)
**Done when:** design.md covers tokens, type, color, spacing, icons and components, the map shell renders in 2D and 3D, news has a visible shell, and base components handle focus and keyboard.
- [x] Design it (spec): /architect design system and map UI foundation
- [ ] Build it: /develop design system and map UI foundation
   - [x] design.md tokens as CSS variables, Tailwind wiring, IBM Plex fonts, Phosphor icons (AC-1, AC-2, AC-3, AC-9)
   - [x] Base primitives, HUD shell, panel host, reticle, live data states (AC-4, AC-10, AC-12) (core primitives Button/Panel/Tooltip + full HUD shell; remaining Radix primitives added just in time per feature)
   - [x] Map shell 2D and 3D, layer registry, exemplar layer, fly to, performance budget (AC-5, AC-6, AC-13) (2D MapLibre + deck.gl overlay, 3D deck.gl GlobeView with CARTO dark tiles + graticule, registry + exemplar layer, builds green; cinematic fly-to and point-cap aggregation refined with the live map feature)
   - [ ] News shell, liveline charts, responsive and accessibility pass (AC-7, AC-8, AC-11) (news ticker shell done; liveline charts deferred to the first trading chart; full responsive + a11y pass pending)
- [ ] Verify it: /check verify design system and map UI foundation
- [ ] Test it: /test design system and map UI foundation
Spec [0003](../specs/0003-design-system-map-ui/index.md) · code in apps/web (design.md, tokens, components/, features/map); `next build` green

## Slice 1: Core betting loop

### 5. Core betting loop · in-progress · GA
The thinnest real thread through every layer: sign in with a wallet, get TestUSDC from a faucet, buy and sell on one GDELT conflict market, let the signed data oracle settle it, and claim the payout. Domain agnostic so every later domain is just an adapter. This is the walking skeleton. (basis: Tracer Bullet proves the whole pipe with one narrow real thread; your TikTok-Battle-Bet settle, sell and claim flow.)
**Done when:** a user can sign in, faucet TestUSDC, buy and sell on one live GDELT market, and the market resolves from real data and pays out, on chain, end to end, and it is solvent.
- [x] Design it (spec): /architect core betting loop
- [ ] Build it: /develop core betting loop
   - [x] Program: market, buy, sell (CPMM, cost basis exit), solvency tests (AC-3, AC-4, AC-5, AC-9, AC-12) (16 LiteSVM tests + 5 curve unit tests green; solvency invariants after every step)
   - [x] Program: resolve (signed GEVATT1 attestation), void, claim, refunds (AC-6, AC-7, AC-8) (all resolve failure paths covered: not-due, wrong oracle, missing sig, tampered, stale, non-keeper)
   - [x] Program: session keys (AC-2); TS client + attestation + cpmm mirror in packages/domain (faucet and wallet SOL bootstrap are off-chain, pending in the engine/web milestones below)
   - [x] Engine: feed adapter interface + mock + GDELT adapters, resolution oracle (guarded median + decide), keeper (rules + resolve/void orchestration signing GEVATT1), chain glue (PDAs, discriminators verified vs IDL, instruction builders, Ed25519 attestation ix, borsh account decode) (AC-6, AC-10, AC-11) · 22 Rust tests (engine 16 + shared 6); RpcGateway submit + Postgres mirror writes are deploy-time IO behind the SolanaGateway seam
   - [x] Web: market view + order ticket with live CPMM quote preview, odds bar, buy/sell, faucet, claim, wallet seam (AC-4, AC-5, AC-8) · `next build` green; live Privy sign-in + devnet send + server faucet mint wire at deploy (AC-1, AC-11, AC-13)
- [ ] Verify it: /check verify core betting loop
- [ ] Test it: /test core betting loop
- [ ] Review it (fresh model): /check review core betting loop
- [ ] Document it: /document core betting loop
Spec [0004](../specs/0004-core-betting-loop/index.md) · program in programs/market/src, client in packages/domain/src/{program,pricing}, engine in apps/engine/src/{feeds,oracle,keeper,chain} + crates/shared/src, web in apps/web/features/trade, tests in tests/market + Rust unit/integration tests

## Slice 2: Live map and real data

### 6. Live intelligence map layers · in-progress
Thicken the map from one pin to the God's Eye View style live world, loaded only for what is on screen. The layer set is broad, following WorldMonitor and God's Eye View: conflict zones and events, military bases, nuclear sites, fires, quakes, flights, shipping and tankers, cables, pipelines, chokepoints and trade routes, news markers, and a country instability choropleth. Clicking an event opens its geospatially linked markets and a create action. (basis: fork God's Eye View or Osiris, both MIT; Osiris viewport aware loading.)
**Done when:** the map shows the static layers and conflict now with a config driven registry, loads only the visible region and time window, dense layers aggregate, and clicking an event shows its linked markets and a create action.
- [x] Design it (spec): /architect live intelligence map layers
- [ ] Build it: /develop live intelligence map layers
   - [x] Layer registry (full 15-layer taxonomy, config-driven) and archetype factory: point, path, arc, choropleth, server aggregated dense (AC-1, AC-2) · 12 unit tests
   - [x] Static layers render now with bundled sample data + attribution; conflict is the live dynamic layer; the rest are pending config entries (AC-1, AC-9) · real PMTiles/large GeoJSON files ship at deploy
   - [x] Dynamic pipeline SQL builders (bbox + live time window + hexbin aggregation) + the PostGIS migration (drizzle/0001_map_postgis.sql: markets + feed_samples geom + GiST) (AC-3, AC-6) · live PostGIS queries need the docker image swap (timescaledb-ha)
   - [x] Market linking logic (ST_DWithin query + pure haversine mirror + binding match) and aggregation switch rules (AC-5, AC-3) · click-detail panel already mounts the order ticket; wiring map-click→linkedMarkets UI is the remaining AC-4 polish
   - [x] Geocoder proxy (/api/geocode, cached, User-Agent, no per-keystroke) (AC-11) · 2D/3D parity + fly-to + rail persistence are UI polish at deploy (AC-10, AC-12)
- [ ] Verify it: /check verify live intelligence map layers
- [ ] Test it: /test live intelligence map layers
Spec [0005](../specs/0005-live-map-layers/index.md) · registry/archetypes/aggregation/linking/query/geocode in apps/web/features/map, routes in apps/web/app/api/{map,geocode}, migration in drizzle/0001_map_postgis.sql

### 7. Free data feeds and pull oracle · in-progress · GA
The data backbone: feed adapters over all the free public sources, WebSocket where free (AISStream, Binance) and a Redis due queue scheduler for the rest, plus the resolution oracle that fetches a market's bound feed on demand at resolve time and signs the attestation. News is a first class feed domain, WorldMonitor's categorized sources reimplemented in our engine, plus an own country instability index (display only for now). Prices resolve on a guarded median; the oracle is resolution only, pricing is the CPMM. (basis: your Solana-Stock-Comparison scheduler; free feeds GDELT, CoinGecko, Binance, DIA, USGS, NASA FIRMS, adsb.lol, AISStream, Open-Meteo, CelesTrak; WorldMonitor source breadth and CII; Pyth dropped because it is not free.)
**Done when:** the engine ingests the free feeds (WebSocket where free, scheduled otherwise), resolves a market by fetching its bound feed on demand with the median and snapshot guards, and signs an attestation the program accepts.
- [x] Design it (spec): /architect free data feeds and pull oracle
- [ ] Build it: /develop free data feeds and pull oracle
   - [x] Adapter framework + more adapters (GDELT, CoinGecko, USGS with pure tested parsers; mock) (AC-1, AC-12) · WebSocket adapters (Binance, AISStream) + reconnect/backfill are runtime IO, deferred (AC-2, AC-9)
   - [x] Redis due queue scheduler LOGIC (adaptive interval + viewer-aware priority + global budget, pure + tested) (AC-3) · Redis sorted-set IO wires at deploy
   - [x] Resolution oracle: guarded median + decide (spec 0004) and the price median with quorum≥1 + spread flag (AC-5, AC-6) · on-demand fetch + frozen GDELT snapshot storage are DB/runtime-bound (AC-4, AC-7)
   - [x] News clustering (title similarity + time window) and the versioned display-only country instability index (AC-8, AC-10) · viewport gated cameras deferred (AC-11)
- [ ] Verify it: /check verify free data feeds and pull oracle
- [ ] Test it: /test free data feeds and pull oracle
- [ ] Review it (fresh model): /check review free data feeds and pull oracle
- [ ] Document it: /document free data feeds and pull oracle
Spec [0006](../specs/0006-data-feeds-pull-oracle/index.md) · engine: feeds/{coingecko,usgs,gdelt,mock}, oracle/price, scheduler/, news/, cii/ (30 Rust tests)

## Slice 3: Full markets, resolution and refunds

### 8. Resolution, refunds and failure safety · in-progress · GA
The pure data settle rules for every market type, plus the refund ladder when a feed fails: resolve, retry, then void and refund, with permissionless claim cranks and an orphan sweep. (basis: your TikTok-Battle-Bet settle, void with refund of cost basis, and orphan sweep; you prefer pure data resolution over a model judge.)
**Done when:** markets settle deterministically from their bound feed, and any market that cannot resolve is voided and fully refunded, with no market stuck open.
- [x] Design it (spec): /architect resolution, refunds and failure safety
- [ ] Build it: /develop resolution, refunds and failure safety
   - [ ] Data model migration: resolution_attempts, refunds/resolutions/markets additions (AC-12) · DB migration, deferred with the live engine
   - [x] Program: force_void (permissionless, clock-gated, floored), close (permissionless rent reclaim), void reason allowlist, Config.force_void_timeout_secs; resolve/void/claim + cost_basis_total already from 0004 (AC-5, AC-6, AC-7, AC-11, AC-13, AC-14) · +3 LiteSVM tests (19 total); multi-outcome resolve is binary-general now, n-outcome lands with 0010
   - [x] Engine: retry-then-void ladder CLASSIFICATION (transient vs terminal, backoff to grace, reason mapping) (AC-1, AC-3) · 3 tests; the single-driver sweep + lease execution loop is DB/runtime, deferred (AC-8)
   - [x] Creation time win condition partition validator (canonical range buckets + categorical catch-all) in crates/shared (AC-2) · 4 tests
   - [ ] Flagged and suspended holds, admin void, resolution read endpoint (AC-9, AC-10, AC-12) · DB-backed holds + admin UI, deferred (admin console is feature 16)
- [ ] Verify it: /check verify resolution, refunds and failure safety
- [ ] Test it: /test resolution, refunds and failure safety
- [ ] Review it (fresh model): /check review resolution, refunds and failure safety
- [ ] Document it: /document resolution, refunds and failure safety
Spec [0007](../specs/0007-resolution-refunds-failure-safety/index.md) · program force_void/close/allowlist in programs/market, validator in crates/shared/src/validation.rs, ladder in apps/engine/src/keeper/ladder.rs

## Slice 4: Market supply

### 9. LLM market factory · in-progress
A cheap language model that reads the live feeds and drafts markets at scale, each bound to one numeric source, a threshold and a resolve time. The model authors only; data always resolves. (basis: your preference for data resolution; GDELT and price feeds give scalable market seeds.)
**Done when:** the factory produces valid, feed bound markets automatically, and every generated market is resolvable purely from data.
- [x] Design it (spec): /architect LLM market factory
- [ ] Build it: /develop LLM market factory
   - [ ] Data model migration: market_drafts fields plus market_generation_runs (AC-10, AC-13) · DB, deferred
   - [x] Engine: code-owned settlement param derivation + near-duplicate dedup hash (AC-2, AC-6) · OpenRouter draft call is runtime LLM, deferred
   - [x] Engine: deterministic validation (real feed, partition via the shared 0007 validator, outcome cap) + undecidedness gate + binary-only cap (AC-3, AC-5, AC-9) · live 0006 probe is runtime (AC-4)
   - [x] Engine: vault exposure gate + content deny list (AC-8, AC-12) · idempotent on-chain auto-publish is runtime IO (AC-7)
   - [ ] Engine: cost/rate control, single run lock, audit rows, admin read endpoints (AC-10, AC-11, AC-13) · runtime/DB, deferred
- [ ] Verify it: /check verify LLM market factory
- [ ] Test it: /test LLM market factory
Spec [0008](../specs/0008-llm-market-factory/index.md) · engine: apps/engine/src/factory (5 tests)

### 10. Community markets from templates · in-progress
Users open their own markets from resolvable templates bound to the same feeds, so the crowd adds markets without breaking pure data resolution. (basis: the Instagram wish people add things; templates keep user markets data resolvable.)
**Done when:** a user can create a market from a template, it binds to a real feed, and it trades and resolves like any other.
- [x] Design it (spec): /architect community markets from templates
- [ ] Build it: /develop community markets from templates
   - [ ] Data model plus the open_market creator extension: templates, regions, draft/grant tables, Creator PDA (AC-1, AC-5, AC-6, AC-8, AC-13) · DB + program creator extension, deferred
   - [x] Template comparator mapping (gt/gte/lt/lte → canonical partition buckets, spec 0007) (AC-1, AC-2)
   - [x] Guided creation typed validation (horizon, region, partition) + the anti-spam rate limiter (AC-3, AC-4, AC-9) · async draft status is DB (AC-7)
   - [x] Shared vault exposure gate reused from the factory (AC-8) · auto-publish with creator + seeded liquidity is runtime IO (AC-6, AC-10)
   - [ ] Creation UI, admin template/region management (AC-11, AC-12, AC-13) · UI/admin, deferred
- [ ] Verify it: /check verify community markets from templates
- [ ] Test it: /test community markets from templates
Spec [0009](../specs/0009-community-markets-templates/index.md) · engine: apps/engine/src/templates (3 tests)

## Slice 5: Trading economics

### 11. Trading, pricing and positions · in-progress · GA
The trading core: a pricing model (pot based or an automated market maker), buying and selling shares before resolution, and a portfolio view of open positions and payouts. (basis: your TikTok-Battle-Bet sellable positions and mirror pricing; the WAGR LMSR pattern as an option.)
**Done when:** users can buy and sell positions at a sensible price, see their portfolio, and settle at resolution.
- [x] Design it (spec): /architect trading, pricing and positions
- [ ] Build it: /develop trading, pricing and positions
   - [x] Multi-outcome CPMM (n reserves: inverse-form prices, ratio-product buy, bisection sell, uniform decay, epsilon floor, worst-obligation over n) in curve_multi.rs + cpmm-multi.ts (AC-1, AC-2, AC-3, AC-5, AC-6, AC-7) · 5 Rust + tests
   - [x] Byte-identical Rust/TS cross-tested incl the binary reduction + n=8 near overflow + exact buy cross-vector (AC-8) · slippage guards (min_shares_out/min_amount_out) already enforced on-chain from 0004 (AC-4)
   - [x] Portfolio math: value, unrealized + realized P&L (cost_basis_removed), win rate, claimable, largest-remainder sum-to-1 (AC-9, AC-10, AC-11) in portfolio.ts · 4 tests
   - [x] Web: position P&L block in the order ticket using portfolio.ts (AC-10) · n>2 buy/sell ticket + full history UI follow once the on-chain gate flips
   - [ ] Flip the on-chain multi-outcome gate: Market to n reserves, Position n slots, engine mirror of n reserves + per-outcome ticks (AC-12, AC-13, AC-14) · gated program adoption, deferred (binary trades now, math proven + ready)
- [ ] Verify it: /check verify trading, pricing and positions
- [ ] Test it: /test trading, pricing and positions
- [ ] Review it (fresh model): /check review trading, pricing and positions
- [ ] Document it: /document trading, pricing and positions
Spec [0010](../specs/0010-trading-pricing-positions/index.md) · curve_multi.rs, packages/domain/src/pricing/cpmm-multi.ts + portfolio.ts, web position P&L in features/trade/MarketPanel

### 12. Protocol fees and creator revenue share · in-progress · GA
A protocol trading fee split three ways: most of it to the liquidity vault depositors (the LP fee, exactly like TikTok-Battle-Bet's vault, where depositors earn the majority of fees), a share to the market creator (human created markets only, AI markets pay none), and a protocol share. Wired into the contract from day one and set to zero on devnet. (basis: your monetization choice and the TikTok-Battle-Bet vault fee model; building the fee path now makes the mainnet switch a value change, not a rebuild.)
**Done when:** fees compute per trade and split to LP depositors, the creator, and the protocol on chain, AI markets pay no creator share, and all are set to zero on devnet with a single switch for mainnet.
- [x] Design it (spec): /architect protocol fees and creator revenue share
- [ ] Build it: /develop protocol fees and creator revenue share
   - [x] Fee split math: total_fee + three-way split (70/15/15, protocol remainder + dust, AI/self-trade redirect) in fees.rs + vault/fees.ts, cross-tested (AC-1, AC-2, AC-3, AC-5, AC-12) · 4 Rust + 4 TS tests
   - [x] LP share math: deposit (1:1 first + dead shares, at-NAV, par recap), withdraw at NAV with free-liquidity/impaired guards in lp.rs + vault/lp.ts, cross-tested (AC-7, AC-8, AC-13) · 4 Rust + 3 TS tests
   - [ ] Program: wire the in-curve fee + split + LP shares + claim_creator/credit_creators/withdraw_protocol + update_config switch (AC-4, AC-6, AC-9, AC-10, AC-15) · gated on-chain adoption, fee_bps=0 keeps it inert now (AC-11); math proven + ready
   - [ ] Data model migration + engine mirror + web LP/creator UI (AC-14) · DB/UI, deferred
- [ ] Verify it: /check verify protocol fees and creator revenue share
- [ ] Test it: /test protocol fees and creator revenue share
- [ ] Review it (fresh model): /check review protocol fees and creator revenue share
- [ ] Document it: /document protocol fees and creator revenue share
Spec [0011](../specs/0011-protocol-fees-creator-share/index.md) · crates/shared/src/{fees,lp}.rs + packages/domain/src/vault/{fees,lp}.ts

## Slice 6: Scale and realtime

### 13. Realtime and scale hardening · in-progress
Keep thousands of markets open cheaply: a Redis due queue scheduler with adaptive per market intervals, viewer aware polling, one subscription per channel WebSocket fan out, and multi lane RPC keys. (basis: your Solana-Stock-Comparison due queue scheduler and fan out; TikTok-Battle-Bet multi lane keys and batched account reads.)
**Done when:** many open markets update within a bounded request budget, watched markets refresh fastest, and a page full of viewers costs one upstream stream.
- [x] Design it (spec): /architect realtime and scale hardening
- [ ] Build it: /develop realtime and scale hardening
   - [x] Fan-out policy: channel routing + conflation (latest for stateful, all for events) + drop-oldest backpressure queue in apps/engine/src/realtime (AC-1, AC-4, AC-7, AC-8) · 3 tests
   - [x] Viewer-aware scheduling already in the 0006 scheduler (adaptive interval + viewer priority + budget) (AC-5, AC-6)
   - [ ] WS gateway + Privy socket auth + Redis pub/sub + heartbeat, multi-lane RPC + incremental mirror, reconnect (AC-1, AC-2, AC-3, AC-9, AC-10, AC-11, AC-12, AC-15) · WS/Redis/RPC IO, deferred
- [ ] Verify it: /check verify realtime and scale hardening
- [ ] Test it: /test realtime and scale hardening
Spec [0012](../specs/0012-realtime-scale-hardening/index.md) · apps/engine/src/realtime (conflation, backpressure, channels)

## Slice 7: Social and discovery

### 14. Chat and social layer · in-progress
In app chat and an activity feed around markets, so betting is social and sticky. (basis: the Instagram wish make a chat app inside it.)
**Done when:** users can chat in a market or a global room, see live activity, and messages persist and can be moderated.
- [x] Design it (spec): /architect chat and social layer
- [ ] Build it: /develop chat and social layer
   - [x] Auth classes (view open, chat + trade need login) (AC-1, AC-2, AC-3) · engine social/mod.rs
   - [x] For-you feed ranker: versioned weighted score (recency decay + volume + engagement + proximity) with per-source diversity + cold start (AC-8, AC-14) · tested
   - [x] Message-hidden tombstone retraction + send-protection rate limiting (reused) (AC-6, AC-10, AC-11)
   - [ ] Chat channels on the 0012 fan-out, history/snapshot, presence roster, report flow + chat_reports migration, activity ticker (AC-4, AC-5, AC-7, AC-12, AC-13) · WS/DB IO + UI, deferred
- [ ] Verify it: /check verify chat and social layer
- [ ] Test it: /test chat and social layer
Spec [0013](../specs/0013-chat-social-layer/index.md) · apps/engine/src/social (ranker, auth, tombstone) · 4 tests

### 15. Radio stations module · in-progress
Geolocated live radio from the God's Eye View Radio Browser layer, playable from the map. (basis: the Instagram wish add radio towers for listening; Radio Browser is free and commercial ok.)
**Done when:** a user can pick a location and listen to a nearby live station from the map.
- [x] Design it (spec): /architect radio stations module
- [ ] Build it: /develop radio stations module
   - [x] Catalog filter (has_geo + HTTPS playable only), near-here geo search (haversine), and the host guard (AC-1, AC-5, AC-6, AC-11) · engine radio/mod.rs, 3 tests
   - [x] Radio layer is already a registry entry archetype (spec 0005 registry) · GEOSEARCH clustering + rail toggle are the map wiring
   - [ ] Radio Browser proxy (mirror rotation, User-Agent) + Redis GEO set + mini-player + near-here endpoint + event tie-in (AC-2, AC-3, AC-4, AC-7, AC-8, AC-9, AC-10) · proxy/Redis/audio UI, deferred
- [ ] Verify it: /check verify radio stations module
- [ ] Test it: /test radio stations module
Spec [0014](../specs/0014-radio-stations-module/index.md) · apps/engine/src/radio (catalog filter, near-here, host guard)

## Slice 8: Operations

### 16. Admin and moderation · in-progress
A panel to review, suspend and void bad markets and control abuse, essential because the market factory can produce weak markets. (basis: an automated market factory needs a human emergency brake; you chose admin and moderation in v1.)
**Done when:** an admin can find, suspend and void a market, and act on reported chat or markets.
- [x] Design it (spec): /architect admin and moderation
- [ ] Build it: /develop admin and moderation
   - [x] suspend_market + unsuspend_market program instructions (admin-gated, block trading while suspended) (AC-1, AC-3) · +1 LiteSVM test (20 total)
   - [x] Admin set safety: is_admin membership + admin promotion + the last-admin guard in crates/shared/src/admin.rs (AC-9) · 2 tests
   - [x] Chat moderation tombstone (hide) already in social/mod.rs (AC-6)
   - [ ] Gated console UI + server-enforced is_admin + audit rows + dispute queues + money actions (treasury withdraw, update_config switch) (AC-2, AC-4, AC-5, AC-7, AC-8, AC-10, AC-11, AC-12) · admin UI + DB, deferred
- [ ] Verify it: /check verify admin and moderation
- [ ] Test it: /test admin and moderation
Spec [0015](../specs/0015-admin-moderation/index.md) · program suspend/unsuspend in programs/market, last-admin guard in crates/shared/src/admin.rs

### 17. Legal notice and terms
A clear not financial advice notice and simple terms of use, the minimal legal posture chosen for a devnet build. (basis: your minimal legal choice for devnet; KYC, geoblocking and age gating deferred to mainnet.)
**Done when:** users see a disclaimer and can read terms of use before betting.
- [ ] Build it: /develop legal notice and terms

## Slice 0: Platform correction (runs before every other open slice)

### 18. DB first platform correction · in-progress · GA · from spec 0016
The structural correction the whole build now follows: the engine ingests every feed and mirrors the chain into the Railway Postgres in the background, the web reads only database rows (one query per route), trades stay the one direct chain path and are written to the mirror in the same request. It also lands four product decisions: the liquidity vault pays fees out like TikTok Battle Bet (fee vault plus claim, devnet fee 150 bps), 24 hour popup free session keys with no cap, country click opens the full brief while every other click is a card on the map, and stocks, crypto, Google News and webz.io become market sources. Cross cutting: it amends specs 0003, 0005 and 0011 and supersedes the live read paths built under features 5, 6, 7, 11 and 12.
**Done when:** no web read route touches the chain or an upstream feed (lint enforced), every read route answers in one database query within the p95 budget against a production build, the engine runs against Railway and keeps every feed and the chain mirror fresh, fees are claimable in the vault, sessions trade popup free, country clicks open the brief and other clicks open map cards, and stock and crypto markets can be created and resolved.
- [x] Design it (spec): /architect DB first platform correction
- [ ] Build it: /develop DB first platform correction
  - [x] Fast first: bundle split, ESLint allow list, Railway database wiring, engine run script, verify script (AC-1, AC-5, AC-6)
  - [x] Migrations 0004a and 0004b, program events, chain mirror (submit path ingest, indexer, backlog), markets, vault, portfolio, ticks and session routes on rows (AC-2, AC-3, AC-4)
  - [x] Every feed into the engine with per layer windows, retention and freshness; map, news, instability and country routes on rows (AC-2, AC-7)
  - [x] Market sources: instruments and quotes, price markets, Google News tiers, webz.io budget (AC-16, AC-17)
  - [x] Vault fee model: fee vault, accumulator, claim, 10 bps exit fee, devnet fee 150 bps, vault panel (AC-8, AC-9, AC-10, AC-19)
  - [x] Session keys: browser key, one approval create with bundled revoke and sweep, local signing, sessions mirror, status bar (AC-11, AC-12, AC-13)
  - [x] Click model and country brief: always on country hit layer, `country_briefs` builder, brief panel, per layer map cards, tracks (AC-14, AC-15)
  - [x] UI direction pass: full bleed globe with the HUD overlaid, card system, brief and card screens, security headers (AC-18)
  - [x] Redis snapshot and realtime: write through odds, portfolio and map layer snapshots; the engine socket wired to the web (AC-5 at scale)
- [ ] Verify it: /check verify DB first platform correction
- [ ] Test it: /test DB first platform correction
- [ ] Review it (fresh model): /check review DB first platform correction
- [ ] Document it: /document DB first platform correction
Spec [0016](../specs/0016-db-first-platform-correction/index.md) · engine ingest and indexer in apps/engine, mirror read routes in apps/web/app/api, program events and vault fee model in programs/market, migrations in drizzle/

## Slice 9: Pools and event markets (from specs 0018 and 0017)

### 19. Parimutuel pool markets · in-progress · GA · from spec 0018
Every market becomes one pool that the winners split (Pennock's dynamic parimutuel market), replacing the CPMM and the LP vault: no LPs, no market makers, a small platform start share per market from a self refilling program reserve, a fee of 1.5 % split 50 % platform, 25 % pool, 25 % creator, up to 8 outcomes, and strict trading halts once an outcome can be known. Devnet is reset under a fresh program id and old market data is deleted. It supersedes the vault fee model of feature 18 and amends features 5, 11 and 12. (basis: the engineer's constraints of no vault, no start money and always sellable; the verified dynamic parimutuel literature.)
**Done when:** every market trades on a pool from its first trade, winners get exactly the displayed payout, the reserve refills itself, every halt rejects buy and sell, and the devnet acceptance run passes with the UI's own numbers.
- [x] Design it (spec): /architect parimutuel pool markets
- [ ] Build it: /develop parimutuel pool markets
   - [x] Pool math in Rust program, Rust shared and TypeScript with shared vectors and the property test (AC-1, AC-2, AC-11, AC-12)
   - [x] Program: pools, seed reserve and refill, fees, halts, payouts with the seed cap, void, claims, close; vault and CPMM removed; LiteSVM per AC (AC-2 to AC-10, AC-14)
   - [x] Devnet reset: fresh program id, reserve funded, old market data deleted from Railway (AC-3, AC-10, AC-13)
   - [x] Engine and web on pools: mirror and chart, reserve gate, halts, trade panel, portfolio, up to 8 outcomes (AC-3, AC-5, AC-6, AC-9 to AC-12)
   - [ ] Devnet acceptance on pools and the engineer's click through (AC-14) · `scripts/e2e.ts` passed 76/0 (again on 2026-09-25 with the AI approval and the flight median); the click through is open
- [ ] Verify it: /check verify parimutuel pool markets
- [ ] Test it: /test parimutuel pool markets
- [ ] Review it (fresh model): /check review parimutuel pool markets
- [ ] Document it: /document parimutuel pool markets
Spec [0018](../specs/0018-parimutuel-pool-markets/index.md)

### 20. Event markets and optimistic resolution · in-progress · GA · from spec 0017
Fast resolving event markets on free sources (Truth Social posts, words in speeches, executive orders, House, Senate and Bundestag votes, German polls, sports, economic releases, hazards, attention, conflict counts, and free form questions), created by the AI and by users with an AI approval. Our agent proposes each result with evidence and two keys, position holders dispute with a bond, the admin decides. The evidence stack is a self hosted SearXNG, Factbase and YouTube transcripts counted by code, and a three source flight median. Builds on feature 19 and amends features 7 to 10. (basis: the live source research of 2026-09-23 and 24; the engineer's choice of optimistic resolution.)
**Done when:** every new kind resolves through proposal, window and dispute on devnet, nothing hangs, all probes and fixtures pass, and the engineer has clicked one market per path.
- [x] Design it (spec): /architect event markets and optimistic resolution
- [ ] Build it: /develop event markets and optimistic resolution
   - [x] Program and data: proposal, bonds, four decisions, void guard, migration part 1 (AC-1, AC-2, AC-10, AC-13 to AC-19)
   - [x] Tracer: `truth_posts` end to end with the status panel and the dispute queue (AC-8, AC-16, AC-17, AC-22, AC-23, AC-25)
   - [x] Speeches, evidence and search: scheduled events, transcripts, SearXNG, hints, early proposals and halts per kind (AC-3, AC-6, AC-7, AC-10 to AC-12, AC-15, AC-19, AC-21, AC-28)
   - [x] All kinds, free form with AI approval, factory topics, flight median, UCDP in the existing conflict layer, brief and index (AC-1, AC-4, AC-5, AC-9, AC-20, AC-24, AC-25, AC-29, AC-30)
   - [ ] Acceptance script and the engineer's click through (AC-26, AC-27) · devnet 2026-09-25: `scripts/e2e.ts` 76/0, `scripts/e2e-optimistic.ts` 262/0, `scripts/e2e-events.ts` 31/0, `scripts/e2e-free-form.ts` all pass (with `--resolve` and `--budget`); `engine probe` 23 of 26 (Google CAPTCHA on the local SearXNG, OpenSky 13 % low over Tokyo, no DIP key); the click through is open
- [ ] Verify it: /check verify event markets and optimistic resolution
- [ ] Test it: /test event markets and optimistic resolution
- [ ] Review it (fresh model): /check review event markets and optimistic resolution
- [ ] Document it: /document event markets and optimistic resolution
Spec [0017](../specs/0017-event-markets-optimistic-resolution/index.md)

## Slice 10: Information and engagement (from spec 0019)

### 21. Information and engagement wave · in-progress · GA · from spec 0019
Makes the map to market loop visible and richer: the resolution readout before the trade, edge case rules, viewers, movers and hot sorts, pins by pool, duplicates guard, chart markers, outside odds, the AI track record, creator profiles, leaderboard, share cards, new resolvable feeds (space weather, storms, disasters, energy prices, launches, outbreaks, sanctions, ground stops, GPS interference, internet outages, OSINT channels), multi source medians, CII v4, watchlist and alerts, follows, watch areas, auto suggestions from breaking events, playback, analysis, a three model judge, a public API with MCP and embeds, a command palette, German and English, and conditional exits on chain. (basis: the research of 2026-09-26; the engineer asked for all of it except the two pre mainnet items.)
**Done when:** every AC of spec 0019 is live on Railway with tests, and the engineer has clicked through each phase.
- [x] Design it (spec): spec 0019
- [x] Build it
   - [x] Phase A: quick wins (AC-1 to AC-8)
   - [x] Phase B: market information (AC-9 to AC-17)
   - [x] Phase C: data (AC-18 to AC-22)
   - [x] Phase D: return loop (AC-23 to AC-25)
   - [x] Phase E: larger pieces (AC-26 to AC-32)
Spec [0019](../specs/0019-information-and-engagement-wave/index.md)

## Slice 11: Protection and the edge (from spec 0020)

### 22. Platform protection and the NGINX edge · in-progress · GA · from spec 0020
One front door for the whole platform and our own protection instead of Arcjet: an NGINX edge with ModSecurity and the OWASP CRS as the only public entry, a shared Redis rate limiter per route class and per user (the map budget grows with the layer registry), strikes and bans with an admin Protection tab, the WebSocket limits and socket sign in spec 0012 asked for, and a cleaned up Railway setup. Everything starts in observe mode and switches to enforce only after a calibration with real heavy use. (basis: the engineer's request of 2026-09-26; the former Deferred item "Abuse protection (own)".)
**Done when:** every AC of spec 0020 holds live on Railway, the load profile shows zero would block events for a heavy real session, each layer runs in enforce, and the engineer has clicked through.
- [x] Design it (spec): spec 0020
- [x] Build it: /develop Platform protection and the NGINX edge
   - [x] The thin thread in observe: protection core, `protect()` on one route, the edge on Railway next to the old domains, header chain proven live, first admin tab (AC-1, AC-2, AC-4, AC-12, AC-13, AC-17, AC-22, AC-23, AC-24, AC-25, AC-26)
   - [x] Every route limited, shield and bans in observe: all classes and the map budget, Redis fallback, proxies, 429 client, CRS and own rules, forwarder, strikes, gate, full Protection tab (AC-5, AC-8, AC-9, AC-10, AC-11, AC-12, AC-14, AC-15, AC-16, AC-18, AC-19)
   - [x] Realtime and edge hardening: socket limits, socket tickets and owner channels, edge limits with dry run, micro cache, logs, two instance run (AC-3, AC-5, AC-6, AC-7, AC-20, AC-21, AC-26)
   - [x] Verification and calibration: corpora, load profile, calibration session, live acceptance (AC-8, AC-26, AC-27, AC-28) · live 2026-09-28: benign corpus 344/344 pass and attack corpus 43/43 blocked through the edge with the CRS on
   - [x] Cut over, clean up, enforce: redirect and private engine, Railway file and orphan volumes, layer by layer to enforce (AC-1, AC-2, AC-5, AC-8, AC-9, AC-10, AC-17, AC-20, AC-22, AC-24, AC-28) · 2026-09-28: web limits, socket limits, edge (`EDGE_MODE=enforce`), bans and the CRS (`MODSEC_RULE_ENGINE=On`) enforced after ~20 h of observe data with no event from real use; `scripts/e2e-protection.ts --edge enforce --crs On` 24/24 PASS; two tab heavy use 0 x 403/429; the engineer's click through is open
- [ ] Verify it: /check verify Platform protection and the NGINX edge
- [ ] Test it: /test Platform protection and the NGINX edge
- [ ] Review it (fresh model): /check review Platform protection and the NGINX edge
- [ ] Document it: /document Platform protection and the NGINX edge
Spec [0020](../specs/0020-platform-protection-edge/index.md)

## Slice 12: OSINT channel intelligence (from spec 0021)

### 23. OSINT channel intelligence · in-progress · GA · from spec 0021
The OSINT layer grows from 11 hard coded war channels into about 50 managed Telegram channels across finance, crypto, politics, disasters, tech, news and conflict. A cheap model translates, locates and groups posts into events; an event is confirmed only by asserting posts from two camps, a verified independent news item or a matching hazard feed; channels earn trust from their record. Confirmed events flow into the ticker, analysis, market seeds, alerts, the public API and weighted evidence, and a new News panel shows the feed. (basis: the engineer's request of 2026-09-27 after the OSINT audit; amends spec 0019 AC-22.)
**Done when:** every AC of spec 0021 holds live on Railway, `scripts/e2e-osint.ts` passes, and the engineer has clicked through the News panel, the map and the Channels tab.
- [x] Design it (spec): spec 0021
- [x] Build it: /develop OSINT channel intelligence
   - [x] The thread: tables and config, incremental fetch, gazetteer, analyst, publish, the News panel on today's 11 channels (AC-1, AC-2, AC-3, AC-4, AC-5, AC-10, AC-11, AC-16, AC-18, AC-22)
   - [x] Events that tell the truth: grouping, confirmation, refutation and disputed, trust, the outage and budget fallback (AC-6, AC-7, AC-8, AC-18)
   - [x] Flow on: ticker, analysis spikes, market seeds, judge evidence, alerts, public API and MCP (AC-9, AC-12, AC-13, AC-14, AC-15, AC-16)
   - [x] Managed list and discovery: Channels tab, activity tiers, filters, the full seed list, candidates (AC-1, AC-2, AC-3, AC-17, AC-20, AC-21)
   - [x] Hardening: retention, route classes, tests and the live e2e (AC-19, AC-21, AC-22) · Railway 2026-09-28: `scripts/e2e-osint.ts` 19/19 PASS (52 channels, 396 posts, 272 events, 19 confirmed by camps, news and the quake layer, 2 seeds, 0.05 USD); the engineer's click through is open
- [ ] Verify it: /check verify OSINT channel intelligence
- [ ] Test it: /test OSINT channel intelligence
- [ ] Review it (fresh model): /check review OSINT channel intelligence
- [ ] Document it: /document OSINT channel intelligence
Spec [0021](../specs/0021-osint-channel-intelligence/index.md) · code in apps/engine/src/osint/, apps/web/features/osint/, drizzle/0026_osint.sql, scripts/e2e-osint.ts

## Deferred
Out of scope for this build pass, kept so the plan stays honest.
- **Analytics and error monitoring**: measure active bettors, volume and markets, and catch errors · needs a decision
- **Marketing site and SEO**: public landing, metadata and social cards · needs a decision
- **Mainnet migration**: turn fees on, plus KYC, geoblocking and age gating · needs a decision · GA
- **Mobile and PWA**: installable app for global reach · needs a decision
- **Voice control**: God's Eye View style voice navigation · needs a decision
- **Public repo and credit button**: flip the repo public and add a small repo link, right before release
- **Decentralized dispute resolution**: replace admin arbitration with a bonded escalation game (bond doubles per round, at most three rounds) and a random staked jury for the last round · needs a decision · from spec 0017
- **Key custody before mainnet**: a separate agent key with its own bond account, a multisig admin with time locked actions, and custody of the treasury and the seed reserve funding · needs a decision · GA · from specs 0017 and 0018
- **Peer to peer order book for pool shares**: let users trade pool shares with each other at their own prices, only if demand shows · needs a decision · from spec 0018
- **License cleanup of data sources**: adsb.fi, OpenSky, Open-Meteo and MLB are non commercial by their terms; settle before a commercial launch · needs a decision · from spec 0017
- **Legal review of listed OSINT channels**: channels of sanctioned or terror listed groups (Houthi spokesman, RSF Sudan) are included by the engineer's decision; review before mainnet or a public launch · needs a decision · from spec 0021

## Legend

- **Next step** = the first unticked box in a feature, always a command or a tracked milestone.
- **needs a decision** = run /architect first; otherwise straight to /develop, or /audit for standards and tooling. The tag drops once the spec is captured.
- **The decision box** = the one sub task per feature whose label ends with (spec). Every other box is an execution box.
- **Atomic build tasks live in the spec's Build plan, not here**: the scope carries only the milestone rollup that /architect fills in at spec capture.
- **Status** = planned, then in-progress, then done, plus existing (pre workflow) and dropped (de scoped, kept for history).
- **Workflow tier tag** beside a heading (e.g. · GA) sets that one feature's rigor above or below the project default; no tag inherits the default.
- **Workflow** (header line) is the project default, what runs after /develop: Beta = /check verify then /test. GA adds a fresh model /check review then /document. A feature built on an unratified decision (an Assumed spec) stays flagged, but that never blocks done.
- **Pointer line** (spec N · code in path) appears only once those exist: the spec link added by /architect, the code path by /develop.

## References
Where these recommendations come from. The intent and reasoning above stand on their own regardless.

**Project sources**
- TikTok-Battle-Bet (your local project): a working Solana devnet prediction market. Signed tick pull oracle, MarketMirror, the settle and refund ladder, multi lane RPC keys, session keys.
- Solana-Stock-Comparison (your local project): the Redis due queue scheduler, viewer aware polling, one subscription per channel fan out, confirm by polling.
- Polymarket-Bot (your local project): active only WebSocket subscription tied to open positions, batch flush, cache aside.
- God's Eye View (MIT): the live map and data layers, the Radio Browser module, and the roster of free public feeds.
- Osiris (MIT): a Next.js intelligence map with viewport aware progressive loading.
- WorldMonitor (AGPL): the global intelligence categories and a public data API.

**Practices and standards**
- Tracer Bullet: prove the whole pipe with a thin real thread, then thicken every segment.
- Foundations before features; the data model is the costliest thing to redo, so it is decided early and never skipped.
- Pull oracle: keep prices off chain, sign a tick, apply it only on a user trade, so thousands of updates cost no oracle fees and almost no RPC.
- Pure data resolution over model judgement, with a refund ladder when a feed fails.

**Links (web verified)**

Free data feeds:
- [GDELT Project](https://gdeltproject.org/)
- [GDELT DOC 2.0 API](https://blog.gdeltproject.org/gdelt-doc-2-0-api-debuts/)
- [CoinGecko keyless public API](https://docs.coingecko.com/docs/keyless-public-api)
- [Binance developer API](https://developers.binance.com/)
- [CoinCap](https://coincap.io/)
- [DIA free crypto API](https://www.diadata.org/free-crypto-api/)
- [USGS earthquake FDSN service](https://earthquake.usgs.gov/fdsnws/event/1/)
- [NASA FIRMS API](https://firms.modaps.eosdis.nasa.gov/api/)
- [adsb.lol](https://www.adsb.lol/)
- [Open-Meteo](https://open-meteo.com/)
- [CelesTrak](https://celestrak.org/)
- [Radio Browser API](https://docs.radio-browser.info/)
- [AISStream](https://aisstream.io/)

Solana and stack:
- [Solana developer docs](https://solana.com/docs)
- [Privy wallet auth](https://www.privy.io/)
- [Drizzle ORM](https://orm.drizzle.team/)
- [Railway](https://railway.com/)
- [Neon Postgres](https://neon.com/)
- [Arcjet rate limiting](https://docs.arcjet.com/rate-limiting/)

Source projects:
- [God's Eye View](https://github.com/bilawalsidhu/gods-eye-view)
- [Osiris](https://github.com/simplifaisoul/osiris)
- [WorldMonitor](https://github.com/koala73/worldmonitor)

Practices:
- [Tracer Bullet development](https://www.artima.com/articles/tracer-bullets-and-prototypes)
- [UMA optimistic oracle](https://docs.uma.xyz/protocol-overview/how-does-umas-oracle-work)
