# 0016. DB first platform correction: decision record

## Context

> ⚠️ Premise note: the topic bundles one architectural correction with four product decisions. This umbrella keeps them together because they share one cause (the web app was built as a live fetcher instead of a reader of the engine's mirror) and one build order (fast first). Each product decision is its own child so it can be built and verified alone. The engineer fixed all seven decisions before this spec; the spec designs around them and does not reopen them.

The specs 0002, 0004, 0005, 0006 and 0012 already describe a mirror architecture: the engine writes chain state and feed data into Postgres at finalized commitment, the web reads rows, Redis holds a write through snapshot, and a user facing read costs no RPC (0012 AC-10). The build did not follow that. Today the web app calls `getProgramAccounts` on every market list, reads the vault and balances from the chain per request, and fetches every map layer, news feed and country brief from the upstream sources inside the request, behind an in process cache that dies with every process restart. The engine writes only resolutions, scalar feed samples, drafts and the instability index; it never mirrors markets, positions, trades or LP state and never ingests geo events, and it is not running. The realtime socket is never connected in the web app. The app's `DATABASE_URL` points at a local docker Postgres although the project decided on Railway and the two Railway URLs sit unused in the environment.

The measured cost (see the audit below) is dominated by two things: the first hit of every route compiles its module graph in the Next dev server (12 to 60 seconds, the Anchor client alone accounts for most of the 60), and every read chains two to five network calls before it answers. Warm reads are fast, which says the fix is structural, not a tuning problem: precompute in the engine, read rows in the web, keep chain libraries out of read routes, and test against a production build.

The product side: the vault was built to spec 0011 AC-4 (fees raise NAV, no payout), but the engineer wants the TikTok Battle Bet model where fees are a separate claimable balance. Session keys exist on chain and in the build route but have no UI and no local signing path. Clicks on any feature open the side panel, where the engineer wants map anchored cards for everything except countries. Stocks, crypto, Google News and the webz.io Lite key are unused as sources. The UI reads as a small globe with plain panels.

## Options considered

### Option 1: Fix in place (tune caches, keep live reads)

Keep the web app as the fetcher; add longer caches, a production build, and pre warming.

**Pros**:
- Smallest change; the code already exists.
- Warm reads are already fast.

**Cons**:
- Still N viewers cost N upstream calls after every cache expiry; still RPC on every market list; still a cold cache after every deploy or restart.
- Contradicts specs 0002 and 0012 and the engineer's stated rule (all data from the database).
- Cannot give a country brief or a price history without computing them in the request.

### Option 2: Strangler correction to DB first (chosen)

The engine becomes the writer of every feed and chain table; the web becomes a reader; each route flips from live to rows behind a switch; the four product decisions land as children.

**Pros**:
- Matches the existing specs and the engineer's rule; every read is a row lookup.
- One upstream call per feed interval regardless of viewers; precomputed briefs and price history.
- Incremental: a route at a time, rollback by a switch.

**Cons**:
- The engine must run for the app to be live.
- More tables and one more writer (the web submit path) to keep idempotent.
- The vault and session children change the program and the trade path; real money code, needs the GA tests.

### Option 3: Replace directly (rewrite web reads and engine together, big bang)

**Pros**:
- Clean end state, no switch code.

**Cons**:
- Big bang cutovers of a live system fail more often than they succeed; nothing verifiable until the end.
- The engineer has been burned by unverified "done" claims; a switch per route lets each step be proven.

## Rationale

Option 2 follows from three forces in Context: the specs already prescribe the mirror (so this is a correction, not a new design), the measurements show warm reads are fast (so precomputation, not micro tuning, is the lever), and the engineer wants provable steps (so a per route switch beats a rewrite). Option 1 keeps the cause. Option 3 removes the safety net.

On the product decisions, where the engineer's preference departs from an existing spec, the spec is amended rather than argued: the fee vault replaces 0011 AC-4 because a visible, claimable fee balance is a product requirement the engineer holds strongly and TikTok Battle Bet already proves the accounting (a per share accumulator with a checkpoint per provider is exact and cheap). No spend cap on sessions is accepted because the program requires only a positive cap, so the maximum representable value is a faithful "no cap" on devnet; the mainnet consequence (a stolen session key could spend the whole balance for 24 hours) is recorded as a follow up, not hidden.

On sources, Google Finance is kept because the empirical check shows the page embeds the quote server side (the same numbers Finnhub returned, to the cent); it is fragile, so it is one voice in a median with Finnhub as the anchor and Yahoo as the second. webz.io Lite is spent on the twenty most unstable countries by our own index, never on click, because a click must never wait on an external request.

## Evidence: current state audit (2026-09-22)

Measured through the running dev server on port 3003, first hit then second hit (seconds):

| Route | Cold | Warm |
|---|---|---|
| `/api/markets` | 59.8 | 0.18 |
| `/api/vault` | 13.8 | 0.15 |
| `/api/news` | 12.1 | 0.01 |
| `/api/country` | 11.7 | 0.01 |
| `/api/markets/[id]/ticks` | 13.3 | 0.01 |
| `/api/map/flights` | 12.9 | 0.02 |
| `/api/map/quakes` | 1.0 | 0.01 |

Raw source costs measured outside Next: chain scans 150 to 270 ms each, vault reads about 110 ms each, USGS 70 ms, 28 RSS feeds 1.2 s cold, GDELT 0.5 s cold, one adsb.lol point call 150 ms, worldwide cameras 7.6 s cold, all near zero warm.

Data path classification of the web routes: markets, vault, account read the chain per request; every map layer, news and country route reads upstream per request; only chat, admin, faucet grants and ticks touch the database. Engine writes: resolutions, `feed_samples` (scalar), drafts, `country_instability`; no markets, positions, trades, LP rows, no geo events. Realtime: `NEXT_PUBLIC_REALTIME_WS_URL` unset, socket never mounted, status bar values hardcoded. Environment: `DATABASE_URL` is `localhost:5432` (docker), `RAILWAY_DATABASE_URL` and `RAILWAY_DATABASE_PUBLIC_URL` present but unread by code.

Source checks: Google Finance quote page returns the price server side (`$227.38` in the HTML while Finnhub reported `c=227.38`, previous close `222.27` in both). webz.io Lite: one request with three countries in a boolean `thread.country` filter returned `totalResults=25`, ten posts per page, a `next` token, per post `sentiment`, and `requestsLeft`. Google News RSS search returns one hundred items per country query, keyless. Yahoo Finance answered 429 during the burst test; it needs the cookie and crumb flow and a gentle rate.

TikTok Battle Bet reference (the engineer's own repo): vault with `fee_vault`, `acc_fee_per_share` (scale 1e12), `fee_checkpoint`, `claim_lp_fees`, fees swept on deposit and withdraw, 10 bps withdraw fee, keeper `vault_snapshots` for a seven day APR; sessions with a 24 hour browser key, local partial signing, revoke sweeping SOL; trades ingested by `recordTradesFromChain(signature)` from the execute route.

Program layout check (from the cross check against `programs/market/src/state.rs`): `LpVault._padding` is 64 bytes and the new vault fields need 32; `LpAccount._padding` is 32 bytes, `unlock_ts` replaces `deposited_ts` in place, and the three new provider fields need exactly 32. Both `LEN` values stay unchanged, so the vault change is a plain program upgrade with no account migration.

## Cross check

An independent Opus pass reviewed the draft for decision completeness and soundness and returned forty findings. All were applied to the children and `index.md`: mirror rows keyed by wallet public key with a read slot (the engine never sees a Privy identity); program events extended to carry every field the mirror needs; a `mirror_backlog` so a confirmed transaction is never lost; the vault relayout removed (fields fit the padding) and the APR restated as fee yield with a devnet fee of 150 bps so the child is verifiable; sessions with `i64::MAX`, saturating spend, owner rent and one session per owner; a `map_events_latest` table beside the history hypertable with per layer windows and retention and an empty result rule; per job freshness in `feed_jobs`; tiered quote and Google News cadences that fit the free limits; observed price selection rules; instrument symbol columns and a CoinGecko anchored crypto chain; the pinned webz query, field map and `requestsLeft` reconciliation; `markets.country`, a brief row for every country, per section freshness and the shared country key module; the `quotes` layer registry entry linking by instrument; the enum value in its own migration and a typed `READ_SOURCE`; the ESLint allow list as the only gate; one database round trip per read route with an in region p95; the bundle split moved to slice 1; the cameras table dropped and `vault_snapshots` made a plain table; and the security headers in the UI checklist.

## References

**Project sources** (verifiable, in this repo):
- `AGENTS.md`, the Clean Architecture and env validation rules
- Specs 0002 (access surface table, AC-9, AC-14), 0004 (AC-12, AC-14), 0005 (AC-3, AC-4, AC-6), 0006 (AC-1, AC-4, AC-8, AC-11), 0010 (AC-9, AC-11), 0011 (AC-4, AC-7, AC-8, AC-9), 0012 (AC-1, AC-3, AC-10, AC-11), 0003 (tokens, HUD inventory)
- `/Users/arminajdarpasic/WebstormProjects/TikTok-Battle-Bet`: `programs/battle/src/instructions/lp/*`, `utils/vault.rs`, `apps/web/features/vault/vault-panel.tsx`, `apps/web/lib/session-key.ts`, `packages/db/src/ingest.ts`
- Installed skills listed in the Decision

**Practices & standards**:
- Read model separated from the write path (CQRS in the small); one writer per table
- Idempotent ingestion keyed by transaction signature
- Strangler pattern with a per route read source switch
- MasterChef style per share reward accumulator for exact pro rata fee accounting
- Median of independent sources for a price oracle

**Links** (web verified during the design check):
- Railway PostgreSQL: https://docs.railway.com/databases/postgresql
- Railway PgBouncer connection pooling: https://docs.railway.com/databases/postgresql-pgbouncer
- webz.io News API Lite reference: https://docs.webz.io/reference/news-api-lite
- Finnhub free tier limits and CoinGecko keyless API: https://docs.coingecko.com/docs/keyless-public-api
- Binance REST limits: https://developers.binance.com/docs/binance-spot-api-docs/rest-api/limits
