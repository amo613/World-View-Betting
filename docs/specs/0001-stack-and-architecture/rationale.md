# 0001. Stack and architecture, decision record

Reasoning for [index.md](index.md). This file is the why. A build reads `index.md`, not this.

## Context

> ⚠️ Premise note: the product scope is everything in v1, which is large for one developer, and it puts real on chain money logic and a custom oracle in the first release. That is a real execution risk. The stack here is chosen to lower it: it reuses your proven TikTok-Battle-Bet and Solana-Stock-Comparison patterns wherever possible, so the hardest parts (RPC efficiency, refunds, the pull oracle) start from known good ground rather than fresh invention. It also keeps each runtime a single service, so the three way split is runtime forced, not premature microservices.

The project fuses a live world map with a Solana prediction market. It must keep many markets open at once without RPC costs exploding, resolve every market from free public data with no paid oracle, and run cheaply. It starts on Solana devnet with play money and later moves to mainnet, so the on chain design must be real from day one and the mainnet move should be mostly a configuration switch.

Three forces shape the foundation. First, cost: RPC and data must stay cheap even at high market counts, which favors keeping prices off chain and reusing the signed pull oracle pattern. Second, reuse: you already have a working Solana prediction market (TikTok-Battle-Bet) and a proven high throughput data engine (Solana-Stock-Comparison), so the stack should let us carry those patterns over. Third, your stated preference for a Rust backend to pair with the Rust Anchor program, on the condition that Rust can do everything required, which the landscape scan confirmed.

The runtimes are fixed points. The browser side must be JavaScript or TypeScript. The on chain program must be Rust. The only genuine language choice is the backend engine, and the map library is the only genuine framework choice on the client, since the rest of the client stack is settled by the Next.js and Solana ecosystems you already use.

## Options considered

### Option 1: Rust engine and Anchor program, TypeScript Next.js web, one polyglot monorepo

A TypeScript Next.js client with MapLibre and deck.gl, a Rust Axum engine for the oracle, keeper, scheduler and realtime, and a Rust Anchor program on devnet, sharing a Rust crate between engine and program, over Railway Postgres with TimescaleDB and Railway Redis.

**Pros**:
- One language across the engine and the program, with shared types through a crate, less drift between off chain and on chain logic.
- Top performance and low memory for the always on engine, cheap to run on Railway.
- Matches your Rust preference, and the landscape scan confirms Rust covers polling, Ed25519 tick signing, transaction building and `anchor-client`.

**Cons**:
- Two languages to build and operate.
- The engine patterns must be ported from TikTok-Battle-Bet's TypeScript to Rust; the patterns carry over, the code does not.

### Option 2: All TypeScript, fork the TikTok-Battle-Bet engine directly

A TypeScript engine (forking TikTok-Battle-Bet almost directly), a TypeScript Next.js client, and a Rust Anchor program, over the same Postgres and Redis.

**Pros**:
- Fastest path, the proven engine is reused nearly as is, including the pull oracle, multi lane keys and refund ladder.
- One language off chain, smaller surface for a solo developer.

**Cons**:
- No shared types with the Rust program, so off chain and on chain drift is easier.
- Less raw performance and higher memory than Rust, though the RPC efficiency is architectural, not language bound.
- Does not match your stated Rust preference.

### Option 3: Next.js full stack on serverless plus a managed oracle service

A single Next.js app on serverless functions, background work on serverless workers, and a third party prediction market or price oracle service.

**Pros**:
- Least infrastructure to operate.

**Cons**:
- Serverless is the wrong shape for this engine: the oracle poller, the price mirror, the keeper and the WebSocket server are long running and stateful, with persistent connections, which serverless handles badly (cold starts, execution limits, no persistent connections). This is the classic serverless for stateful workloads failure.
- A managed oracle costs money and breaks the free data goal.

## Rationale

Option 1 wins on the three forces from Context. It keeps the pull oracle and the RPC hardening we already know work, so cost control is inherited rather than reinvented. It pairs the engine with the program in one language with shared types, which reduces the most dangerous kind of bug in this system, an off chain and on chain mismatch in how a market is priced or settled. And it matches your Rust preference, which the landscape scan confirmed is fully capable here.

The honest tradeoff is speed. Option 2 would ship faster because it forks your TypeScript engine almost directly, and its performance would be fine, since the efficiency comes from the architecture (prices off chain, batched reads, viewer aware polling), not the language. You expressed a clear preference for Rust, and it is the more durable choice for a system whose off chain and on chain halves must agree exactly, so Option 1 is right, with one conscious cost: porting the proven patterns into Rust takes longer than reusing them in place. If that port proves slow in practice, Option 2 is the ready fallback, and the map and client work is identical either way.

Option 3 is rejected outright: serverless does not fit a long running stateful engine, and a paid oracle contradicts the free data goal.

## Landscape scan

Checked on 2026-09-19 (this space moves fast, verify current before relying on specifics):

- **Anchor and Solana**: Anchor 1.0.1 is the current major line (April 2026), with `@anchor-lang/core` replacing `@coral-xyz/anchor` and Surfpool replacing the old test validator; it wants anchor-cli 1.0.0, solana-cli 3.1.x and rustc 1.89 or newer. This is the same generation TikTok-Battle-Bet already uses.
- **Rust Solana backend**: `solana-sdk`, `solana-client`, `anchor-client` and `ed25519-dalek` are current and maintained, and 2026 services commonly run pure Rust with tokio and reqwest. Axum and Actix Web are both active; Axum was chosen for its tokio alignment and simpler API.
- **LLM providers**: Groq is very cheap and fast, DeepInfra is cheapest on open models, and OpenRouter is a routing layer over providers with about a 5.5 percent fee. OpenRouter was chosen for its swappable model selection.
- **Privy**: embedded wallets and session keys or delegated actions for Solana are production ready, matching the popup free trading pattern.
- **Map libraries**: MapLibre GL JS is free and fast for 2D vector maps, deck.gl is free for large overlays and offers a GlobeView for a globe without paid tiles, and CesiumJS gives a photorealistic 3D globe but the Google 3D tiles cost money. MapLibre plus deck.gl was chosen; a Cesium 3D mode is a possible later enhancement.

## References

**Project sources** (verifiable):
- Your local `TikTok-Battle-Bet`: the signed tick pull oracle, MarketMirror, multi lane RPC keys, the settle and refund ladder, session keys, Anchor 1.x with `@anchor-lang/core`.
- Your local `Solana-Stock-Comparison`: the Redis due queue scheduler, viewer aware polling, one subscription per channel fan out, confirm by polling, TimescaleDB on Railway.
- Your local `Polymarket-Bot`: active only WebSocket subscription and cache aside patterns.
- `docs/scope/scope.md`: the build approach (Tracer Bullet), the workflow tier (Beta with GA on money and chain features), and the free data and devnet first constraints.
- Installed skills that shaped this: `solana-dev`, `privy`, `postgres`, `setup-timescaledb-hypertables`, `turborepo`, `drizzle-orm-patterns`, `maplibre-tile-sources`, `deckgl`, `axum-web-framework`.

**Practices and standards**:
- Boring and proven technology over new and exciting, unless a constraint forces otherwise.
- One service per runtime boundary, not premature microservices; extract further only when a real bottleneck forces it.
- Pull oracle: keep prices off chain, sign a tick, apply it only on a user trade.
- Design for failure: a refund ladder that voids and refunds rather than leaving a market stuck.
- ORM for CRUD, SQL for complex queries; a relational database as the default store.

**Links** (web verified):
- [Anchor framework docs](https://www.anchor-lang.com/docs)
- [Anchor Rust client](https://www.anchor-lang.com/docs/clients/rust)
- [Anchor GitHub releases](https://github.com/solana-foundation/anchor/releases)
- [Solana developer docs](https://solana.com/docs)
- [Solana Anchor docs](https://solana.com/docs/programs/anchor)
- [solana-sdk docs](https://docs.rs/solana-sdk/latest)
- [solana-sdk GitHub](https://github.com/anza-xyz/solana-sdk)
- [Privy embedded wallets](https://docs.privy.io/wallets/overview/embedded)
- [Privy Solana usage](https://docs.privy.io/guide/expo/embedded/solana/usage)
- [Axum](https://github.com/tokio-rs/axum)
- [Actix Web](https://actix.rs)
- [OpenRouter](https://openrouter.ai)
- [Drizzle ORM](https://orm.drizzle.team/)
- [Railway](https://railway.com/)
- [TimescaleDB pg-aiguide](https://github.com/timescale/pg-aiguide)
- [MapLibre, deck.gl, Cesium comparison](https://npmtrends.com/cesium-vs-deck.gl-vs-maplibre-gl)
