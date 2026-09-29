# God's Eye View Prediction Market

A Solana devnet prediction market fused with a live world map. People bet on real world events, prices, quakes, fires, flights, weather, and world tensions, every market resolved from free public data, not a paid oracle. Devnet first, so the mainnet switch is a value change, not a rebuild.

## Stack

- **Language / Runtime**: TypeScript (web) and Rust (engine and program); Node 20+.
- **Framework**: Next.js (web), Axum (engine: oracle, keeper, optimistic resolution agent, scheduler, WebSocket fan out), Anchor (Solana devnet program `2ZEq8L6JRFbgKbiLHM9cBPPjCuBEC5yBbeTt1F4ti8t9`, parimutuel pools).
- **Key dependencies**: MapLibre GL (map), Privy (wallet auth + session keys), Drizzle Kit + tokio-postgres (one Postgres schema, two languages), Railway Postgres + Redis, Helius RPC, OpenRouter (the agent model `AGENT_MODEL`: free form rules, AI approval, free form judgment; and the price market factory), a self hosted SearXNG for evidence search (Parallel as reserve).
- **Package manager**: npm workspaces + Turborepo (TypeScript), Cargo workspace (Rust). Monorepo: `apps/web`, `apps/engine`, the Anchor program, and a shared Rust crate.

## Build approach

Tracer Bullet: prove the whole pipe with one thin real thread through every layer, then thicken each segment.

## Commands

- Install `npm install`; web dev `npm run web` (port 3003); lint `npm run lint`; typecheck `npm run typecheck`.
- Tests: `npm test` (TypeScript), `cargo test -p engine -p pool -p shared -p market` and `cargo clippy -p engine -- -D warnings` (Rust; `pool` holds the byte exact vector test), `npm run program:build` then `npm run test:program` (LiteSVM), `npm run test:edge` (the edge in Docker Compose).
- Engine: `cargo build -p engine --release && ./target/release/engine` from the repo root (reads `.env.local`; `OPENROUTER_API_KEY`, `AGENT_MODEL`, `SEARXNG_URL` and `CONGRESS_GOV_API_KEY` are required). One shot: `engine probe` (every event source once, spec 0017 Part 1), `engine factory-events`, `engine factory`.
- Prod web: `NEXT_DIST_DIR=.next-prod npm run -w @gev/web build`, then `cd apps/web && NEXT_DIST_DIR=.next-prod npx next start -p 3004`.
- Database: Railway only. `npm run migrate -- drizzle/<file>.sql` applies a hand written migration; `npx tsx scripts/db-query.ts "<select>"` reads.
- Devnet acceptance (engine running): `scripts/e2e.ts` (pools), `scripts/e2e-optimistic.ts` (proposals, disputes, truth posts), `scripts/e2e-free-form.ts [--resolve]` (free form and AI approval), `scripts/e2e-events.ts [--flights]` (two keys, scheduled events, polls, grace with `KEEPER_GRACE_SECS=600`, hints, attention, flights), `scripts/e2e-exits.ts` (exit orders and the crank), each via `npx tsx --tsconfig apps/web/tsconfig.json <script>`.
- SearXNG runs locally in Docker (`infra/searxng`, container `gev-searxng`); on Railway it is the private service `searxng`.
- Deploy: Railway project `gods-eye-view` (europe-west4, next to Postgres). `engine` and `web` build from GitHub `amo613/World-View-Betting` branch `main` on every push (Dockerfiles `apps/engine/Dockerfile`, `apps/web/Dockerfile`, build context the repo root). The whole project is code in `.railway/railway.ts` (`railway config plan`, then `railway config apply`; omitting a resource deletes it). Secrets are `preserve()` there and set on Railway only (`railway variables --service <name> --set`). Health: engine `/health`, web `/api/health`.
- Devnet upkeep: `scripts/fund-reserve.ts <tUSDC>` tops up the seed reserve; `scripts/mirror-repair.ts` re-queues the transactions of final markets missing their resolution row. Keep a laptop awake during long runs (`caffeinate -ims -t 43200 &`).

## Specs

Stored in `docs/specs/`. Format: `docs/specs/NNNN-title/index.md`. The feature plan lives in `docs/scope/`.

## Rules

- Architecture is Clean Architecture across the polyglot: the domain and money logic stays pure, with no framework, ORM, RPC, or I/O inside it; adapters and infrastructure sit at the edges and depend inward (dependency inversion), never the reverse. This is the domain agnostic adapter core the specs already use.
- Organize by feature (folder by feature): a feature's code lives together; the Clean Architecture layer boundaries hold within and across features.
- Code the simplest thing that works: YAGNI, KISS, DRY, no speculative abstraction. The yagni, kiss, dry, karpathy-guidelines, and ponytail skills are the concrete style.
- Types are strict for all new code (no `any` in TypeScript; Rust is strict), with gradual tolerance only at an unavoidable third party or generated boundary.
- Money and chain code is reused byte for byte where a spec says so (TikTok-Battle-Bet `curve.rs` and `cpmm.ts`), and carries the most tests.
- One consistent error handling pattern per language (Result and typed errors in Rust, typed errors in TypeScript); no silent failures.
- Validate every required env var at startup and fail fast if a key or URL is missing. Secrets live only in the environment, never in the repo (`.env.local` is gitignored).
- Document the public surfaces: the engine HTTP and WebSocket API (typed via ts-rs) and the program instructions (the Anchor IDL).

## Tooling

_Chosen here, installed by `/develop tooling`._

- Lint and format: ESLint + Prettier (TypeScript), rustfmt + clippy (Rust).
- Pre-commit: lint + format + typecheck on every commit.
- Tests: unit + integration, maximum coverage, written before and alongside every implementation and change, so the engine, the programs (LiteSVM), and the web are always known good; money and chain paths get byte exact cross tests. The runner is set up by `/test`.
- CI: GitHub Actions is deferred until after V1 is tested; until then run lint, typecheck, and tests locally.

## Git

- integration: on (repo initialized on `main`)
- branch prefix: feat/
- commit: hold all commits and the push until V1 is complete; do not commit per milestone, commit and push once V1 stands.

## Agent skills

Stack:

- [axum-web-framework](.agents/skills/axum-web-framework/): `manutej/luxor-claude-marketplace`, the Rust Axum engine (WebSocket and HTTP).
- [solana-dev](.agents/skills/solana-dev/): `solana-foundation/solana-dev-skill`, Solana and Anchor program patterns, RPC, and tests.
- [drizzle-orm-patterns](.agents/skills/drizzle-orm-patterns/): `giuseppe-trisciuoglio/developer-kit`, Drizzle schema and migrations (the one schema source).
- [postgres](.agents/skills/postgres/) and [setup-timescaledb-hypertables](.agents/skills/setup-timescaledb-hypertables/): `timescale/pg-aiguide`, Postgres and TimescaleDB hypertables.
- [privy](.agents/skills/privy/): `privy-io/privy-agentic-wallets-skill`, Privy wallet auth and session keys.
- [deckgl](.agents/skills/deckgl/) (+ basemap, core, custom-layer, layers, react): `karlaugustnybo/deckgl-skill`, and [maplibre-tile-sources](.agents/skills/maplibre-tile-sources/): `maplibre/maplibre-agent-skills`, the MapLibre + deck.gl map.
- [turborepo](.agents/skills/turborepo/): `vercel/turborepo`, the Turborepo monorepo tasks.

Evidence and research (spec 0017, for the agent's sources and for research sessions):

- [searxng-search](.agents/skills/searxng-search/): `ypares/agent-skills`, searching through the local SearXNG instance.
- [parallel-web-search](.agents/skills/parallel-web-search/) and [parallel-web-extract](.agents/skills/parallel-web-extract/): `parallel-web/parallel-agent-skills`, the Parallel search reserve and URL extraction.
- [youtube-transcript](.agents/skills/youtube-transcript/): `intellectronica/agent-skills`, YouTube captions and transcripts.

Code style and architecture:

- [yagni](.agents/skills/yagni/), kiss, dry, solid, law-of-demeter, separation-of-concerns, convention-over-configuration, boy-scout-rule, detect-stack: `jordancoin/codingskills`, the clean code and Clean Architecture principles.
- [karpathy-guidelines](.agents/skills/karpathy-guidelines/): `szkocot/andrej-karpathy-skills`, clear, surgical coding guidelines.
- [ponytail](.agents/skills/ponytail/) (+ audit, debt, gain, help, review): `dietrichgebert/ponytail`, the laziest working solution, YAGNI first review.

Not installed (candidates for a later look): a Next.js web framework skill, and skills for Redis and OpenRouter.

## Context files

<!-- Nested AGENTS.md files are listed here as they are created. Per workspace docs (apps/web, apps/engine, the program) come once the monorepo is scaffolded. -->

_Drafted by /audit from the repo, worth a quick human pass. Edit freely: once a line stops matching this draft, later runs treat it as curated and will flag rather than overwrite it._
