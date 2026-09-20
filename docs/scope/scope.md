# Scope: God's Eye View Prediction Market

A live map of the real world where people bet in Solana on real events, crypto and commodity prices, quakes, fires, flights, weather and world tensions, with every market resolved from free public data, not a paid oracle. For a global audience of world watchers and crypto native bettors. Devnet first, so the whole thing runs on chain with play money and the switch to mainnet is a value change, not a rebuild.

**Build approach:** Tracer Bullet (prove the whole pipe with one thin real thread through every layer, then thicken each segment).
**Workflow:** Beta (after /develop, run /check verify then /test). The project default; money and chain features carry a · GA tag for extra rigor. /architect is the recommended first stop for a feature with a real decision, but skippable when you already know the build. Any feature can carry its own tag to do more or less.

_These are recommendations to keep your build orderly, not requirements. Skip anything that does not fit: if you already know how to build a feature, use /develop and skip /architect. You decide when a feature is done._

## At a glance

| # | Feature | Phase | Status |
|---|---------|-------|--------|
| 1 | Stack and architecture | Foundation | in-progress |
| 2 | Coding standards and tooling | Foundation | planned |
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

## Foundations

### 1. Stack and architecture · in-progress · GA
Decide the whole stack and scaffold a runnable monorepo so every later slice builds on real structure. The backend is Rust for the engine, oracle and keeper to pair with the Rust Anchor program; the web app is TypeScript. (basis: foundations before features; your TikTok-Battle-Bet and Solana-Stock-Comparison monorepos.)
**Done when:** the stack is recorded in a spec, and the empty monorepo boots locally, builds, and connects to Postgres, Redis and a Solana devnet endpoint.
- [x] Decide the stack (spec): /architect stack and architecture
- [ ] Scaffold from the decision: /develop stack and architecture
- [ ] Smoke check it runs: /test
Spec [0001](../specs/0001-stack-and-architecture/index.md)

### 2. Coding standards and tooling
Capture conventions from the real scaffold, then install lint, format, type strictness and pre commit, so all later code follows one standard. (basis: capture from the real project, not guesses.)
**Done when:** root AGENTS.md reflects the real stack, and lint, format and pre commit run clean.
- [ ] Capture conventions and tooling: /audit

### 3. Data model · in-progress · GA
The core entities everything rests on: users and wallets, markets, outcomes, oracle bindings, positions, trades, claims, resolutions, refunds, feed cache, chat messages, moderation actions and fees, with map location and multi outcome. (basis: a wrong data model is the most expensive thing to redo.)
**Done when:** entities and relationships support every later slice (map, oracle, trading, fees, refunds, payouts, factory, chat, admin) without a breaking migration.
- [x] Design it (spec): /architect data model
- [ ] Build it: /develop data model
   - [ ] Migration pipeline plus markets, outcomes, bindings core (AC-1, AC-3, AC-6, AC-11, AC-15, AC-16)
   - [ ] Trading, positions, claims, and the two hypertables (AC-2, AC-4, AC-7, AC-13, AC-14)
   - [ ] Resolution, refunds, social, moderation, sync cursor (AC-5, AC-8, AC-9, AC-12)
   - [ ] Generate Drizzle and sqlx types from the one schema (AC-1, AC-10)
- [ ] Verify it: /check verify data model
- [ ] Test it: /test data model
- [ ] Review it (fresh model): /check review data model
- [ ] Document it: /document data model
Spec [0002](../specs/0002-data-model/index.md)

### 4. Design system and map UI foundation · in-progress
The dark Ground Station intelligence look, the map shell with 2D and 3D modes, base components, and a first class news shell, so every screen feels like one product and stays accessible. (basis: God's Eye View, Osiris and WorldMonitor visual language; every page depends on it.)
**Done when:** design.md covers tokens, type, color, spacing, icons and components, the map shell renders in 2D and 3D, news has a visible shell, and base components handle focus and keyboard.
- [x] Design it (spec): /architect design system and map UI foundation
- [ ] Build it: /develop design system and map UI foundation
   - [ ] design.md tokens as CSS variables, Tailwind wiring, IBM Plex fonts, Phosphor icons (AC-1, AC-2, AC-3, AC-9)
   - [ ] Base primitives, HUD shell, panel host, reticle, live data states (AC-4, AC-10, AC-12)
   - [ ] Map shell 2D and 3D, layer registry, exemplar layer, fly to, performance budget (AC-5, AC-6, AC-13)
   - [ ] News shell, liveline charts, responsive and accessibility pass (AC-7, AC-8, AC-11)
- [ ] Verify it: /check verify design system and map UI foundation
- [ ] Test it: /test design system and map UI foundation
Spec [0003](../specs/0003-design-system-map-ui/index.md)

## Slice 1: Core betting loop

### 5. Core betting loop · in-progress · GA
The thinnest real thread through every layer: sign in with a wallet, get TestUSDC from a faucet, buy and sell on one GDELT conflict market, let the signed data oracle settle it, and claim the payout. Domain agnostic so every later domain is just an adapter. This is the walking skeleton. (basis: Tracer Bullet proves the whole pipe with one narrow real thread; your TikTok-Battle-Bet settle, sell and claim flow.)
**Done when:** a user can sign in, faucet TestUSDC, buy and sell on one live GDELT market, and the market resolves from real data and pays out, on chain, end to end, and it is solvent.
- [x] Design it (spec): /architect core betting loop
- [ ] Build it: /develop core betting loop
   - [ ] Program: market, buy, sell (parimutuel, cost basis exit), solvency tests (AC-3, AC-4, AC-5, AC-9, AC-12)
   - [ ] Program: resolve (signed attestation), void, claim, refunds (AC-6, AC-7, AC-8)
   - [ ] Program: faucet and session keys, wallet SOL bootstrap (AC-1, AC-2, AC-13)
   - [ ] Engine: feed adapter interface, mock and GDELT adapters, keeper, finalized mirror (AC-6, AC-10, AC-11)
   - [ ] Web: login, market view, faucet, portfolio, claim, and the end to end devnet loop (AC-1, AC-4, AC-5, AC-8, AC-11, AC-13)
- [ ] Verify it: /check verify core betting loop
- [ ] Test it: /test core betting loop
- [ ] Review it (fresh model): /check review core betting loop
- [ ] Document it: /document core betting loop
Spec [0004](../specs/0004-core-betting-loop/index.md)

## Slice 2: Live map and real data

### 6. Live intelligence map layers · in-progress
Thicken the map from one pin to the God's Eye View style live world, loaded only for what is on screen. The layer set is broad, following WorldMonitor and God's Eye View: conflict zones and events, military bases, nuclear sites, fires, quakes, flights, shipping and tankers, cables, pipelines, chokepoints and trade routes, news markers, and a country instability choropleth. Clicking an event opens its geospatially linked markets and a create action. (basis: fork God's Eye View or Osiris, both MIT; Osiris viewport aware loading.)
**Done when:** the map shows the static layers and conflict now with a config driven registry, loads only the visible region and time window, dense layers aggregate, and clicking an event shows its linked markets and a create action.
- [x] Design it (spec): /architect live intelligence map layers
- [ ] Build it: /develop live intelligence map layers
   - [ ] Layer registry and archetype factory: point, path, choropleth, server aggregated dense (AC-1, AC-2)
   - [ ] Static and country polygon datasets as bundled PMTiles or GeoJSON with attribution (AC-1, AC-7, AC-9)
   - [ ] Dynamic pipeline: bbox plus time window, PostGIS index, server aggregation, proven on conflict (AC-3, AC-6, AC-13)
   - [ ] Market linking (ST_DWithin), click detail with linked markets and create action, reticle (AC-4, AC-5, AC-12)
   - [ ] Geocoder proxy and fly to, 2D and 3D parity, layer rail toggles (AC-10, AC-11, AC-12)
- [ ] Verify it: /check verify live intelligence map layers
- [ ] Test it: /test live intelligence map layers
Spec [0005](../specs/0005-live-map-layers/index.md)

### 7. Free data feeds and pull oracle · in-progress · GA
The data backbone: feed adapters over all the free public sources, WebSocket where free (AISStream, Binance) and a Redis due queue scheduler for the rest, plus the resolution oracle that fetches a market's bound feed on demand at resolve time and signs the attestation. News is a first class feed domain, WorldMonitor's categorized sources reimplemented in our engine, plus an own country instability index (display only for now). Prices resolve on a guarded median; the oracle is resolution only, pricing is the CPMM. (basis: your Solana-Stock-Comparison scheduler; free feeds GDELT, CoinGecko, Binance, DIA, USGS, NASA FIRMS, adsb.lol, AISStream, Open-Meteo, CelesTrak; WorldMonitor source breadth and CII; Pyth dropped because it is not free.)
**Done when:** the engine ingests the free feeds (WebSocket where free, scheduled otherwise), resolves a market by fetching its bound feed on demand with the median and snapshot guards, and signs an attestation the program accepts.
- [x] Design it (spec): /architect free data feeds and pull oracle
- [ ] Build it: /develop free data feeds and pull oracle
   - [ ] Adapter framework, feeds catalog, WebSocket ingestion with gap backfill (AC-1, AC-2, AC-9, AC-12)
   - [ ] Redis due queue scheduler, viewer aware and budgeted, with the poll adapters (AC-3)
   - [ ] Resolution oracle: on demand fetch, guarded median, frozen event snapshot, signed attestation (AC-4, AC-5, AC-6, AC-7)
   - [ ] News clustering, the display only instability index, and viewport gated cameras (AC-8, AC-10, AC-11)
- [ ] Verify it: /check verify free data feeds and pull oracle
- [ ] Test it: /test free data feeds and pull oracle
- [ ] Review it (fresh model): /check review free data feeds and pull oracle
- [ ] Document it: /document free data feeds and pull oracle
Spec [0006](../specs/0006-data-feeds-pull-oracle/index.md)
- [ ] Design it (spec): /architect free data feeds and pull oracle

## Slice 3: Full markets, resolution and refunds

### 8. Resolution, refunds and failure safety · in-progress · GA
The pure data settle rules for every market type, plus the refund ladder when a feed fails: resolve, retry, then void and refund, with permissionless claim cranks and an orphan sweep. (basis: your TikTok-Battle-Bet settle, void with refund of cost basis, and orphan sweep; you prefer pure data resolution over a model judge.)
**Done when:** markets settle deterministically from their bound feed, and any market that cannot resolve is voided and fully refunded, with no market stuck open.
- [x] Design it (spec): /architect resolution, refunds and failure safety
- [ ] Build it: /develop resolution, refunds and failure safety
   - [ ] Data model migration: resolution_attempts, refunds/resolutions/markets additions (AC-12)
   - [ ] Program: multi outcome resolve, void, claim, force_void, close, cost_basis_total, reason allowlist (AC-4, AC-5, AC-6, AC-7, AC-11, AC-13, AC-14)
   - [ ] Engine: single driver retry then void ladder and orphan sweep, end to end on one GDELT market (AC-1, AC-3, AC-8, AC-11, AC-12)
   - [ ] Creation time win condition partition validator (AC-2)
   - [ ] Flagged and suspended holds, admin void, resolution read endpoint (AC-9, AC-10, AC-12)
- [ ] Verify it: /check verify resolution, refunds and failure safety
- [ ] Test it: /test resolution, refunds and failure safety
- [ ] Review it (fresh model): /check review resolution, refunds and failure safety
- [ ] Document it: /document resolution, refunds and failure safety
Spec [0007](../specs/0007-resolution-refunds-failure-safety/index.md)

## Slice 4: Market supply

### 9. LLM market factory · in-progress
A cheap language model that reads the live feeds and drafts markets at scale, each bound to one numeric source, a threshold and a resolve time. The model authors only; data always resolves. (basis: your preference for data resolution; GDELT and price feeds give scalable market seeds.)
**Done when:** the factory produces valid, feed bound markets automatically, and every generated market is resolvable purely from data.
- [x] Design it (spec): /architect LLM market factory
- [ ] Build it: /develop LLM market factory
   - [ ] Data model migration: market_drafts fields plus market_generation_runs (AC-10, AC-13)
   - [ ] Engine: seed plus pre dedup, draft via OpenRouter authors only, code owned settlement params (AC-1, AC-2, AC-6)
   - [ ] Engine: validation, probe and undecidedness gate via the 0007 shared validator (AC-3, AC-4, AC-5, AC-9)
   - [ ] Engine: vault exposure gate plus disciplined idempotent auto publish with oracle_bindings (AC-7, AC-8)
   - [ ] Engine: cost and rate control, single run lock, content deny list, audit plus admin read endpoints (AC-10, AC-11, AC-12)
- [ ] Verify it: /check verify LLM market factory
- [ ] Test it: /test LLM market factory
Spec [0008](../specs/0008-llm-market-factory/index.md)

### 10. Community markets from templates · in-progress
Users open their own markets from resolvable templates bound to the same feeds, so the crowd adds markets without breaking pure data resolution. (basis: the Instagram wish people add things; templates keep user markets data resolvable.)
**Done when:** a user can create a market from a template, it binds to a real feed, and it trades and resolves like any other.
- [x] Design it (spec): /architect community markets from templates
- [ ] Build it: /develop community markets from templates
   - [ ] Data model plus the open_market creator extension: templates, regions, draft and grant tables, feeds.adapter_status, Creator PDA (AC-1, AC-5, AC-6, AC-8, AC-13)
   - [ ] Template shape, comparator mapping, first price latest and GDELT count templates (AC-1, AC-2)
   - [ ] Guided creation: API, typed validation, region resolve, uncertainty check, async draft status (AC-3, AC-4, AC-5, AC-7)
   - [ ] Auto publish with creator, shared vault gate with per source floors, anti spam limiter and ban check, seeded liquidity (AC-6, AC-8, AC-9, AC-10)
   - [ ] Creation UI, admin template and region management, broaden the palette as adapters are ported (AC-11, AC-12, AC-13)
- [ ] Verify it: /check verify community markets from templates
- [ ] Test it: /test community markets from templates
Spec [0009](../specs/0009-community-markets-templates/index.md)

## Slice 5: Trading economics

### 11. Trading, pricing and positions · in-progress · GA
The trading core: a pricing model (pot based or an automated market maker), buying and selling shares before resolution, and a portfolio view of open positions and payouts. (basis: your TikTok-Battle-Bet sellable positions and mirror pricing; the WAGR LMSR pattern as an option.)
**Done when:** users can buy and sell positions at a sensible price, see their portfolio, and settle at resolution.
- [x] Design it (spec): /architect trading, pricing and positions
- [ ] Build it: /develop trading, pricing and positions
   - [ ] Program: multi outcome CPMM (curve.rs to n reserves, buy and sell math, invariant, epsilon floor, uniform depth decay), LiteSVM tests (AC-1, AC-2, AC-3, AC-6, AC-7, AC-8)
   - [ ] Program: e_max and exposure over n, max slippage guards, cost_basis_removed, resolve and claim for n outcomes (AC-4, AC-5, AC-11, AC-12, AC-15)
   - [ ] Data and engine: trades.cost_basis_removed, mirror n reserves and per outcome ticks, sum to 1 normalization (AC-9, AC-10, AC-11)
   - [ ] Web: buy and sell ticket for n with price impact and slippage, portfolio with unrealized and realized P&L and history (AC-2, AC-3, AC-4, AC-10, AC-11)
   - [ ] cpmm.ts byte mirror and cross tests, then flip the multi outcome gates (AC-8, AC-13, AC-14)
- [ ] Verify it: /check verify trading, pricing and positions
- [ ] Test it: /test trading, pricing and positions
- [ ] Review it (fresh model): /check review trading, pricing and positions
- [ ] Document it: /document trading, pricing and positions
Spec [0010](../specs/0010-trading-pricing-positions/index.md)

### 12. Protocol fees and creator revenue share · in-progress · GA
A protocol trading fee split three ways: most of it to the liquidity vault depositors (the LP fee, exactly like TikTok-Battle-Bet's vault, where depositors earn the majority of fees), a share to the market creator (human created markets only, AI markets pay none), and a protocol share. Wired into the contract from day one and set to zero on devnet. (basis: your monetization choice and the TikTok-Battle-Bet vault fee model; building the fee path now makes the mainnet switch a value change, not a rebuild.)
**Done when:** fees compute per trade and split to LP depositors, the creator, and the protocol on chain, AI markets pay no creator share, and all are set to zero on devnet with a single switch for mainnet.
- [x] Design it (spec): /architect protocol fees and creator revenue share
- [ ] Build it: /develop protocol fees and creator revenue share
   - [ ] Data model migration: Config fee and share fields, LP shares, trades.lp_fee, lp_positions (AC-14)
   - [ ] Program: in curve fee on buy and sell plus the three way split, self trade and AI exclusion on the beneficial owner (AC-1, AC-2, AC-3, AC-4, AC-5, AC-10, AC-11, AC-12, AC-15)
   - [ ] Program: deposit_lp and withdraw_lp with first depositor, recap and revert guards (AC-7, AC-8, AC-13)
   - [ ] Program: claim_creator, credit_creators, withdraw_protocol, and the update_config mainnet switch (AC-6, AC-9)
   - [ ] Engine mirror plus web LP flow, creator claim, portfolio and the fee in the trade ticket (AC-7, AC-8, AC-9, AC-12), verified fee free at 0 (AC-11)
- [ ] Verify it: /check verify protocol fees and creator revenue share
- [ ] Test it: /test protocol fees and creator revenue share
- [ ] Review it (fresh model): /check review protocol fees and creator revenue share
- [ ] Document it: /document protocol fees and creator revenue share
Spec [0011](../specs/0011-protocol-fees-creator-share/index.md)

## Slice 6: Scale and realtime

### 13. Realtime and scale hardening · in-progress
Keep thousands of markets open cheaply: a Redis due queue scheduler with adaptive per market intervals, viewer aware polling, one subscription per channel WebSocket fan out, and multi lane RPC keys. (basis: your Solana-Stock-Comparison due queue scheduler and fan out; TikTok-Battle-Bet multi lane keys and batched account reads.)
**Done when:** many open markets update within a bounded request budget, watched markets refresh fastest, and a page full of viewers costs one upstream stream.
- [x] Design it (spec): /architect realtime and scale hardening
- [ ] Build it: /develop realtime and scale hardening
   - [ ] WS gateway, typed protocol, Privy socket auth, and one market odds channel end to end over Redis pub/sub (AC-1, AC-2, AC-3, AC-9)
   - [ ] Stateless fan out backbone, backpressure, conflation, heartbeat, and the own Redis limiter (AC-1, AC-4, AC-7, AC-8)
   - [ ] Viewer interest registry into the 0006 scheduler plus the viewer count channel (AC-5, AC-6)
   - [ ] Multi lane RPC, the batched incremental mirror via logs subscription, and the one RPC budget (AC-10, AC-11, AC-12)
   - [ ] Thicken channels (trades, portfolio, LP, lifecycle), map realtime by tile, scale metrics, and the reconnect story (AC-2, AC-3, AC-13, AC-14, AC-15)
- [ ] Verify it: /check verify realtime and scale hardening
- [ ] Test it: /test realtime and scale hardening
Spec [0012](../specs/0012-realtime-scale-hardening/index.md)

## Slice 7: Social and discovery

### 14. Chat and social layer · in-progress
In app chat and an activity feed around markets, so betting is social and sticky. (basis: the Instagram wish make a chat app inside it.)
**Done when:** users can chat in a market or a global room, see live activity, and messages persist and can be moderated.
- [x] Design it (spec): /architect chat and social layer
- [ ] Build it: /develop chat and social layer
   - [ ] Chat channels on the 0012 fan out, auth gate (view all, login for chat and trade), post to live delivery, one room end to end (AC-1, AC-2, AC-3, AC-13)
   - [ ] History read plus snapshot, presence roster and typing (wallet identity), send protections (rate limit, ban, denylist) (AC-4, AC-5, AC-6, AC-9, AC-12)
   - [ ] Report flow plus chat_reports migration, admin hide/delete/ban hooks with the message_hidden tombstone (AC-10, AC-11)
   - [ ] Global activity ticker (public, restrained) from the 0012 market event channels (AC-7)
   - [ ] For you feed: candidates, the versioned weighted ranker, diversity and cold start, the user feed channel, and the extensibility seams (AC-8, AC-14)
- [ ] Verify it: /check verify chat and social layer
- [ ] Test it: /test chat and social layer
Spec [0013](../specs/0013-chat-social-layer/index.md)

### 15. Radio stations module · in-progress
Geolocated live radio from the God's Eye View Radio Browser layer, playable from the map. (basis: the Instagram wish add radio towers for listening; Radio Browser is free and commercial ok.)
**Done when:** a user can pick a location and listen to a nearby live station from the map.
- [x] Design it (spec): /architect radio stations module
- [ ] Build it: /develop radio stations module
   - [ ] Engine Radio Browser proxy in the single worker: mirror rotation, User-Agent, has_geo_info catalog plus Redis GEO set (HTTPS playable only), host guard, resolve-and-count endpoint (AC-5, AC-6, AC-11)
   - [ ] Radio map layer on the 0005 registry (archetype, switch, cap): GEOSEARCH points or grid clusters, rail toggle off by default (AC-1)
   - [ ] Click to play plus the mini player (one stream, client-direct audio), near here, stream reliability with play timeout (AC-2, AC-3, AC-4, AC-7, AC-8)
   - [ ] Event tie in (play a nearby station) and the licensing and attribution posture (AC-9, AC-10)
- [ ] Verify it: /check verify radio stations module
- [ ] Test it: /test radio stations module
Spec [0014](../specs/0014-radio-stations-module/index.md)

## Slice 8: Operations

### 16. Admin and moderation · in-progress
A panel to review, suspend and void bad markets and control abuse, essential because the market factory can produce weak markets. (basis: an automated market factory needs a human emergency brake; you chose admin and moderation in v1.)
**Done when:** an admin can find, suspend and void a market, and act on reported chat or markets.
- [x] Design it (spec): /architect admin and moderation
- [ ] Build it: /develop admin and moderation
   - [ ] moderation_actions migration (extended enums plus detail) and market_reports; the suspend_market and unsuspend_market program instruction; the gated console shell, server-enforced is_admin, the engine signing model, audit on every action, market browser and suspend/unsuspend (AC-1, AC-3, AC-11, AC-12)
   - [ ] Void via the 0007 refund plus the dispute queues (flagged resolutions, chat reports, market reports) and the read-only factory monitoring (AC-3, AC-4, AC-5)
   - [ ] Chat moderation (hide, ban and unban as a soft off-chain block, no new kill switches) and template and region curation (AC-6, AC-7, AC-10)
   - [ ] Money actions: treasury withdraw to the admin wallet, update_config (mainnet switch plus oracle rotation), each with reason, confirm and audit; admin promotion with the last-admin guard (AC-2, AC-8, AC-9)
- [ ] Verify it: /check verify admin and moderation
- [ ] Test it: /test admin and moderation
Spec [0015](../specs/0015-admin-moderation/index.md)

### 17. Legal notice and terms
A clear not financial advice notice and simple terms of use, the minimal legal posture chosen for a devnet build. (basis: your minimal legal choice for devnet; KYC, geoblocking and age gating deferred to mainnet.)
**Done when:** users see a disclaimer and can read terms of use before betting.
- [ ] Build it: /develop legal notice and terms

## Deferred
Out of scope for this build pass, kept so the plan stays honest.
- **Analytics and error monitoring**: measure active bettors, volume and markets, and catch errors · needs a decision
- **Public API and MCP server**: let others read market and event data, with our own rate limiting and shield · needs a decision
- **Abuse protection (own)**: our own rate limiting, shield, and IP protection from the start, informed by Arcjet's public docs but not using Arcjet itself (its hosted tier is very rate limited); even the faucet uses our own Postgres based limiter · needs a decision
- **Multi language and RTL**: interface beyond English · needs a decision
- **Marketing site and SEO**: public landing, metadata and social cards · needs a decision
- **Mainnet migration**: turn fees on, plus KYC, geoblocking and age gating · needs a decision · GA
- **Mobile and PWA**: installable app for global reach · needs a decision
- **Voice control**: God's Eye View style voice navigation · needs a decision
- **Public repo and credit button**: flip the repo public and add a small repo link, right before release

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
