# 0001. Adopt the foundational stack and architecture

**Date**: 2026-09-19
**Status**: In Progress

## Summary

This sets the whole technical foundation for the project. The web app is TypeScript on Next.js with a MapLibre and deck.gl map, the backend engine is Rust on Axum, and the on chain program is Rust on Anchor for Solana devnet. Data lives in Railway Postgres with the TimescaleDB extension, and Redis on Railway drives the scheduler and the live updates. The design leans hard on your proven patterns from TikTok-Battle-Bet and Solana-Stock-Comparison, so we build on known good ground instead of guessing. It is a polyglot monorepo, split into three services only because the runtimes force it (browser, server, chain), not because we want many services.

## Decision

**Chosen option**: Option 1: A Rust engine and Anchor program with a TypeScript Next.js web app, one polyglot monorepo, on Railway backing services.

We build a TypeScript Next.js web client, a Rust Axum engine for the oracle, keeper and realtime, and a Rust Anchor program on Solana devnet, sharing a Rust crate between engine and program, over Railway Postgres with TimescaleDB and Railway Redis. Prices stay off chain in a signed pull oracle, exactly as in TikTok-Battle-Bet, so many open markets cost almost no RPC and no oracle fees.

**Implementation skills**: `solana-dev` (`solana-foundation/solana-dev-skill`, `.agents/skills/solana-dev/`) · `privy` (`privy-io/privy-agentic-wallets-skill`, `.agents/skills/privy/`) · `postgres` (`timescale/pg-aiguide`, `.agents/skills/postgres/`) · `setup-timescaledb-hypertables` (`timescale/pg-aiguide`, `.agents/skills/setup-timescaledb-hypertables/`) · `turborepo` (`vercel/turborepo`, `.agents/skills/turborepo/`) · `drizzle-orm-patterns` (`giuseppe-trisciuoglio/developer-kit`, `.agents/skills/drizzle-orm-patterns/`) · `maplibre-tile-sources` (`maplibre/maplibre-agent-skills`, `.agents/skills/maplibre-tile-sources/`) · `deckgl` (`karlaugustnybo/deckgl-skill`, `.agents/skills/deckgl/`) · `axum-web-framework` (`manutej/luxor-claude-marketplace`, `.agents/skills/axum-web-framework/`)

## Proposed stack

| Layer | Choice | Reason |
|---|---|---|
| Web language | TypeScript | The browser and React ecosystem are TypeScript, and the map libraries are JavaScript. |
| Backend language | Rust | Top performance and low memory on Railway, and one language with the Anchor program so types can be shared. |
| Monorepo | npm workspaces plus Turborepo for the TypeScript side, a Cargo workspace for the Rust side, one repo | Matches your other projects, gives caching and clear boundaries across both languages. |
| Web framework | Next.js, App Router, React 19 | Matches your existing projects and Osiris, strong SSR and routing, easy Railway deploy. |
| Map | MapLibre GL JS plus deck.gl, with deck.gl GlobeView for a free 3D globe | Free and fast, no tile fees, the Osiris and WorldMonitor approach, and GlobeView gives a globe without paid Google tiles. |
| Backend engine | Rust with Axum | Hosts the oracle poller, the price mirror, the keeper and the WebSocket fan out in one fast service. |
| On chain program | Anchor 1.0.1 (`@anchor-lang/core`) on Solana devnet | The framework from TikTok-Battle-Bet, clear accounts, IDL and tests, fastest safe path. |
| Wallet auth | Privy, embedded wallets and session keys | Email or wallet login plus popup free trading through session keys, as in TikTok-Battle-Bet. |
| Primary database | Railway Postgres with the TimescaleDB extension | Relational data and time series (price ticks, feed history) in one store, cheap on Railway. |
| Database access | Drizzle ORM on the TypeScript side, sqlx on the Rust side; Drizzle Kit owns migrations | Typed access in each language against one schema, with a single source of truth for the schema. |
| Cache and realtime | Railway Redis plus WebSocket over Axum | Redis runs the due queue scheduler and pub sub, Axum serves the client fan out, co located and cheap. |
| Market factory LLM | OpenRouter, model chosen at runtime and swappable, called from the engine | One gateway, you pick and swap the cheapest fitting model without code changes. |
| Solana RPC | Helius devnet, multi lane keys (three keeper lanes plus one user transaction lane) | The anti rate limit pattern from TikTok-Battle-Bet keeps user trades off the keeper's limit. |
| Program tooling and tests | Surfpool local validator, LiteSVM plus cargo test for the program, Vitest for TypeScript | The Anchor 1.x toolchain plus fast in process program tests. |
| Hosting | Railway for the web app and the engine (Docker per service, set up later); the program deploys to devnet with `anchor deploy` | Your chosen host for the two long running services; the program is not a Railway service. |
| Observability | Structured logging (the `tracing` crate in Rust), a `/health` endpoint with per key RPC counters | Cheap visibility into RPC budget and failures from day one, as in your projects. |

## System shape

Three deployable units and two managed backing services, one repo:

1. **apps/web** (TypeScript, Next.js): the live map, the market and trading UI, chat, and Privy wallet login. Its API routes build the Solana instruction, take the browser signed transaction and submit it on the user transaction lane, and verify Privy sessions.
2. **apps/engine** (Rust, Axum): the oracle poller that reads free public feeds and signs Ed25519 price ticks, the in memory price mirror, the keeper that opens, resolves and voids markets over multi lane RPC, the Redis due queue scheduler, the WebSocket fan out, and the OpenRouter market factory.
3. **programs/market** (Rust, Anchor): the on chain program for markets, positions, buy and sell, resolve, void and refund, and fees, deployed to Solana devnet with `anchor deploy` (it is not a Railway service).

Backing services: Railway Postgres with TimescaleDB for relational data and time series, and Railway Redis for the scheduler and pub sub.

**Core data flow** (the cost saver): for the world event markets in this product the price is trade driven through a constant product market maker (spec 0004), so the on chain reserves are the price and update only on a trade; the oracle is used only for resolution, not for pricing, through a signed attestation the `resolve` instruction verifies. The signed tick on trade pricing pattern from TikTok-Battle-Bet applies only to a market that has a live model price, which world events do not, so it is not used here. The RPC efficiency comes instead from the mirror and its batched reads, the Redis due queue scheduler, and viewer aware polling. Resolution reads the bound feed deterministically; if a feed fails, the refund ladder voids the market and refunds, so nothing is stuck open.

**Who signs and submits what** (the trade path): a user trade is built as an instruction by the Next.js API, signed in the browser by the Privy embedded wallet or its session key, then submitted by the Next.js API using the dedicated user transaction RPC lane it holds. The engine's three keeper lanes sign only keeper authority instructions (open, resolve, void, credit), never user trades, so user activity never shares the keeper's rate limit.

**Identity, from login to chain**: a Privy user id (DID) maps to one stable embedded Solana public key, used directly as the on chain authority and PDA seed. The Postgres `users` table keys on the Privy DID and stores that public key for off chain joins. Session keys are scoped to buy and sell through Privy delegated signing, so popup free trading cannot move funds outside a trade.

**Schema ownership** (one DDL truth across two languages): Drizzle Kit owns the migrations and is the single source of the schema; the Rust engine uses sqlx with runtime checked queries, or a `.sqlx` query cache regenerated in CI after each migration, so Drizzle and sqlx never define the schema twice.

**Shared code and contracts**: a Rust crate under `crates/` re exports the program's real `#[account]` and instruction argument structs (not parallel copies), so the engine decodes on chain accounts with the identical layout; the whole Cargo workspace pins `solana-program` and `anchor-lang` to one version. The web client gets TypeScript types for the program from the Anchor IDL. The engine's own HTTP and WebSocket surface to the web client (the tick, the market list, message shapes) also gets generated TypeScript types, for example via `ts-rs`, so that boundary, the one the shared crate cannot cover, stays in sync too.

**Secrets** (Railway env per service, never in the repo): the engine holds the oracle Ed25519 signing key, the three keeper keypairs, the OpenRouter key, and its Helius keeper lane keys; the web app holds the Privy app secret and the user lane Helius key; the program deploy holds the upgrade authority. The on chain program reads the authorized oracle public key from an admin updatable config account, so the oracle key can rotate without a redeploy.

**Local development** (before Docker, which is a later Follow-up): run the program on a Surfpool local validator, with local Postgres and Redis from their CLIs, the engine via `cargo run`, and the web app via `next dev`, so all three units plus backing services run together on one machine.

**Monorepo layout** (target): `apps/web`, `apps/engine`, `programs/market`, `packages/*` for shared TypeScript (db, domain, ui), `crates/*` for shared Rust. Turborepo and npm workspaces drive the TypeScript side, a Cargo workspace drives the Rust side.

**Not premature microservices**: the split is by runtime boundary, browser TypeScript versus server Rust versus on chain Rust, which is the minimum the product forces. Each unit stays one cohesive service, and we extract nothing further until a real bottleneck demands it.

## Consequences

**Positive**:
- The RPC efficiency and refund safety are inherited from proven TikTok-Battle-Bet patterns, so the riskiest parts start on known good ground.
- Rust engine and program share types through one crate, cutting drift between off chain and on chain logic.
- Free map and free data feeds plus the pull oracle keep running costs very low, matching the free data goal.
- Devnet first means real on chain behavior with no money risk; the move to mainnet is mostly a configuration switch.

**Negative / tradeoffs**:
- Two languages raise the learning and build surface, and the engine patterns must be ported from TikTok-Battle-Bet's TypeScript to Rust, the patterns transfer but the code does not.
- A polyglot monorepo needs two toolchains wired together (Turborepo and Cargo), a bit more setup up front.
- TimescaleDB adds an extension to operate and understand beyond plain Postgres.
- OpenRouter adds a routing fee and a dependency in the market factory path.
- A single engine instance is a single point of failure for trading: if it is down, no fresh ticks are signed, so trades pause, and a redeploy drops live WebSocket connections until clients reconnect. Acceptable at devnet scale, revisit before mainnet.
- Signing keys and keeper keys are concentrated in the engine's environment; least privilege, key separation, and a multisig upgrade authority are deferred to the mainnet and GA path.

**Neutral**:
- Anchor 1.x uses `@anchor-lang/core` and Surfpool, the same generation as TikTok-Battle-Bet, so its gotchas are already known.
- Hosting is deferred, but the per service Docker shape is chosen now so later Railway deploys are straightforward.

## Follow-up

- [ ] After the scaffold exists, run `/audit` (scope Feature 2) to capture conventions and record the installed skills in the right `AGENTS.md`: project wide ones (`turborepo`, `drizzle-orm-patterns`, `postgres`) at root, area specific ones in nested files (`solana-dev` and Anchor in `programs/market/AGENTS.md` or `apps/engine/AGENTS.md`, `maplibre-tile-sources` and `deckgl` in `apps/web/AGENTS.md`, `privy` in the web auth area, `axum-web-framework` in `apps/engine/AGENTS.md`).
- [ ] The QuickNode Anchor skill could not be installed under `quicknode/solana-finance-claude-plugin@solana-anchor-claude-skill` (the repo exposes a skill named `solana`); Anchor conventions are covered by `solana-dev` for now, revisit if you want the QuickNode one.
- [ ] MCP servers were declined for now (TimescaleDB, Solana, MapLibre, Drizzle servers exist); reconsider once the schema and program stabilize, since a read only database or Solana MCP can help later builds.
- [ ] Obtain four Helius devnet RPC keys (three keeper lanes plus one dedicated user transaction lane) before wiring the keeper, per the TikTok-Battle-Bet multi lane pattern.
- [ ] Arcjet rate limiting is deferred (scope Deferred); add it when the public API or abuse control lands.
- [ ] Single engine instance is a single point of failure for trading and WebSocket connections; before mainnet add a health and staleness check, a client reconnect story, and a failover plan.
- [ ] Signing and keeper keys sit in one environment; before mainnet or real money, separate keys by least privilege, consider a secrets manager, and use a multisig program upgrade authority.
- [ ] TimescaleDB is chosen for tick and feed history; if it proves premature at devnet scale, plain Postgres now with a later hypertable migration is an acceptable fallback (a cheap change).
- [ ] A market the factory drafts with no resolvable feed must be held for admin review before it goes live; wire this into admin and moderation (scope Feature 16).
- [ ] News is a first class data domain, not just cameras: the engine reuses WorldMonitor's categorized news source list (World, Tech, Finance, Commodity, Energy, Good News), GDELT, and the country instability index, reimplemented in our own backend; detailed in the feeds feature (spec 0007) and carried in the data model (spec 0002, `news_items` and `country_instability`).

## Rationale

Reasoning, options considered, the landscape scan, and references: see [rationale.md](rationale.md).
