# 0020 child. The rate limiting standard

## Summary

Web and engine share one limiter: a sliding window in Redis, run by one Lua script (a small program Redis runs atomically) whose text is identical in both languages. Every API route belongs to one class with its own numbers; signed in users count per user with a looser IP backstop, visitors count per IP. The map class grows with the layer registry so new layers never lock out real users. Until calibration every class only records what it would have limited.

## Standard definition

**Canonical pattern (web).** Every exported route handler is wrapped once, with its class:

```ts
// apps/web/app/api/markets/route.ts
import { protect } from "@/features/protection/protect";

export const GET = protect("public_read", async (req) => {
  // unchanged handler body
});
```

`protect(cls, handler)` passes the route context through (`(req, ctx)`) and does, in order: resolve the client IP (cross child contract 1) and, when the request carries a verified Privy session, the user id (`getViewer` is memoized per request with a `WeakMap` in `lib/auth.ts`, so the handler's own call costs nothing); skip the limiter for `/api/health`, exported `OPTIONS` handlers, the admin wallet (app limits only), IPs in `protection:allow`, and private, unique local, loopback or link local addresses; check the ban set (contract 7, when `bans` is `enforce`, else record `would_ban` hits); run the limiter for the class's rules; on a breach record the event and, in `enforce`, answer the 429 contract; otherwise call the handler and add the `RateLimit-*` headers to its response.

**Canonical pattern (engine).** The same algorithm in `apps/engine/src/protection/` with `include_str!` of the one Lua file; the engine uses it for the socket limits and `/internal/*` (see the realtime child).

**The algorithm.** A sliding window over two fixed windows: for a window of length `W` starting at `s`, the count is `current + previous × (W − (now − s)) / W`. The Lua script takes the keys of the current and previous window, the limit and the window length, and reads `now` from Redis (`TIME`) so instances with drifting clocks share one window (a test may pass `now` instead), reads both counts, computes the weighted count, increments the current window only when the request is allowed (so rejected requests do not extend a lockout), sets the expiry to `2W`, and returns `allowed, remaining, resetSeconds`. The script text lives in `packages/domain/src/protection/sliding-window.lua`; a TypeScript reference model of the same math runs the unit tests with a fixed clock, and a parity test runs both against the same cases (basis: the byte exact cross test rule in AGENTS.md, as for the pool math).

**Keys.** `rl:{rule}:u:{userId}:{windowStart}` for signed in requests, `rl:{rule}:ip:{ipKey}:{windowStart}` for visitors and for every IP backstop; `ipKey` is contract 2 (IPv4 address, IPv6 /64).

**Route classes and numbers** (starting values; the calibration run confirms or raises them before enforce):

| Class | Routes | Rule per user | Rule per IP |
|---|---|---|---|
| `public_read` | every `GET` not named below: `markets`, `markets/[id]/*` reads, `markets/viewers`, `news`, `news/[id]`, `events`, `country`, `prices`, `quotes/[symbol]`, `portfolio`, `account`, `session`, `me`, `leaderboard`, `creator/[wallet]`, `analysis`, `chat/rooms`, `chat/feed/*`, `chat/rooms/[room]/messages` (GET), `drafts/[id]`, `areas`, `follows`, `watchlist`, `me/*` (GET), `push` (GET) | 240 per minute | 240 per minute for visitors, 480 per minute backstop for signed in users |
| `map` | `map/[layer]`, `map/[layer]/[key]/track`, `map/instability` | the map budget | the map budget |
| `public_api` | `public/v1/*`, `mcp` | none (anonymous) | 60 per minute |
| `money` | `tx/build`, `tx/execute`, `faucet`, `markets/create`, `markets/free-form`, `markets/[id]/hints`, `drafts/[id]/confirm` | 20 per minute | 60 per minute |
| `social` | `chat/rooms/[room]/messages` (POST), `chat/messages/[id]/report`, `areas` (POST), `areas/[id]` (DELETE), `follows` (POST), `watchlist` (POST), `me/profile` (POST), `me/inbox` (POST), `me/telegram` (POST), `push` (POST, DELETE) | 30 per minute | 60 per minute |
| `proxy` | `rpc`, `geocode`, `radio/*` | 120 per minute (`rpc`), 20 (`geocode`), 60 (`radio`) per signed in user | 120 per minute (`rpc`), 20 (`geocode`), 60 (`radio`) |
| `admin` | `admin/*` | exempt for the admin wallet; 60 per minute for anyone else (who gets 403 anyway) | 60 per minute |
| `health` | `health` | exempt | exempt |

API requests without any `User-Agent` header use the `public_api` numbers whatever their route (the empty agent tag from the shield child). A request that fits two classes takes the stricter one. The chat limit (today 10 per minute per user in process memory) becomes the `social` class plus a `chat_post` rule of 10 per minute per user, kept at its current value.

**The map budget.** The map loads one request per active dynamic layer on every settled move or zoom (`useLiveLayerData`, debounced), so the request count scales with the number of layers, not with time. The budget per minute is computed from the registry at build time and exported from `packages/domain/src/protection/budget.ts`:

```
mapBudget = fetchableLayerCount × MAP_MOVES_PER_MINUTE × TABS
          = fetchableLayerCount × 30 × 2
```

`fetchableLayerCount` counts the registry's dynamic layers that `fetchableDynamicLayers` could fetch (every dynamic, non choropleth layer, since any can be switched on), plus 2 for `track` and `instability`. With today's registry (22 such layers) that is 24 × 30 × 2 = 1,440 per minute per subject. A new layer raises the budget without anyone touching a number, and a unit test fails if the formula and the registry disagree. `MAP_MOVES_PER_MINUTE` is confirmed by the load profile: the heavy session's highest observed moves per minute times 3 must stay below it (the same factor of 3 the calibration uses for every class). `mapBudget(count)` lives in `packages/domain/src/protection/budget.ts`; the web passes `count` from `features/map/registry.ts`, so the domain package never imports the web.

**Existing quotas.** These stay Postgres business rules with their history, unchanged, behind `protect()`: the faucet (1 grant per 8 hours per user under an advisory lock), free form markets (5 per user per day), hints (10 per hour and 3 per market per user), watch areas (10 per user). `protect()` limits the abuse rate; the quota decides the business rule.

**External proxies.**
- `geocode`: the normalized query (trimmed, lower case, collapsed spaces) is hashed; a hit in `geo:{hash}` answers without calling out (24 hours). A miss takes a slot in `rl:global:nominatim:{second}` (at most 1 per second for the whole platform, as the Nominatim usage policy requires, applied to whichever provider `GEOCODER_URL` names, Photon by default, since both ask for fair use); without a free slot within 1 s the route answers 503 `geocoder_busy` and the client shows its existing "try again" state.
- `rpc`: the class limit plus the existing method allowlist; no cache (chain reads must be fresh).
- `radio`: the class limit; the existing host guard stays.

**When Redis fails.** The limiter catches connection errors and timeouts (100 ms) and falls back to an in process sliding window per class and subject for every class (a bounded map of 10,000 entries, as the public API has today; with one web instance this limits exactly as Redis would). A circuit breaker skips Redis for 5 s after a failure, so an outage does not add 100 ms to every request. The Postgres quotas keep applying. A single warning per minute says the fallback is active. The ban check fails open in this state (the edge gate still holds). Redis runs with `--maxmemory 768mb --maxmemory-policy volatile-lru`, so under memory pressure it evicts keys with an expiry (counters, events, caches) instead of refusing writes.

**Modes.** `web_limits` in `protection:mode` (default `observe`): a breach records `would_limit` and the handler runs; `enforce` answers 429. The value is read at most every 5 s per process.

**The 429 contract.** Status 429, `Retry-After: <seconds>`, `RateLimit-Limit`, `RateLimit-Remaining`, `RateLimit-Reset`, body `{ "error": "rate_limited", "retryAfter": <seconds> }`. Successful responses carry the three `RateLimit-*` headers of the tightest rule that applied.

**The client.** The web's fetch helpers treat 429 as "wait and retry": background loads (map layers, the market list, ticks, viewers, the inbox) schedule their next attempt after `Retry-After` and keep the data they have; user actions (a trade, a post, the faucet, creating a market) show one plain notice ("Too many requests, try again in N seconds") and do not retry by themselves.

**Enforcement.** A unit test lists every `apps/web/app/api/**/route.ts`, reads its exported methods (except `OPTIONS`), and fails when a method is not wrapped in `protect()` or its route has no row in the class table. A new route cannot ship unclassified. The route `realtime/ticket` (realtime child) belongs to `social`.

**Replaces.** The ad hoc `allow()` in `features/public-api/reads.ts`, the in memory chat limiter in `features/chat/rateLimit.ts`, and the first `X-Forwarded-For` value as the client IP (`ipOf`).

**Rollout.** New code wraps immediately; existing routes are wrapped in slice 1 (one route) and slice 2 (all routes), all in observe mode.

**Exceptions.** `/api/health` and the admin wallet's app limits, both named above. None else.

## Short rationale

A sliding window gives the smoothest behavior for the least state (two counters per subject and rule, no burst at the minute boundary), and one atomic script avoids race conditions between replicas. Counting per user keeps limits fair behind shared addresses (offices, mobile carriers) and stops IP hopping; the IP backstop stops one account from being driven from many places at once. The map budget follows the real request pattern, one request per layer per move, which a fixed per minute number could not.
