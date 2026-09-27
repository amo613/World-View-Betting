# 0020. Platform protection and the NGINX edge

**Date**: 2026-09-26
**Status**: In Progress

## Summary

One front door now stands in front of the whole platform, and every entry point is protected with our own tools instead of Arcjet. A new NGINX service with ModSecurity and the OWASP Core Rule Set (a shared open source rule set that recognizes attack patterns such as SQL injection and XSS) becomes the only public address. Behind it, web and engine share one Redis rate limiter per route class and per user, a strike and ban system, the WebSocket limits and socket sign in that spec 0012 asked for, and a cleaned up Railway setup. Everything starts in observe mode (it only records what it would have blocked); we calibrate with real heavy use, then switch each layer to enforce one by one.

## Structure

- [0020-edge-nginx.md](0020-edge-nginx.md): the NGINX edge service: routing, real client IP, the edge secret, WebSocket pass through, coarse limits, micro cache, logs, stateless scaling, the local compose setup. Supports the single front door decision.
- [0020-rate-limiting.md](0020-rate-limiting.md): the one limiter standard for web and engine: algorithm, keys, route classes and numbers, the map budget, the Redis fallback, existing quotas, the RPC and geocoding proxies, the 429 contract. Supports the two layer protection decision.
- [0020-shield-and-bans.md](0020-shield-and-bans.md): ModSecurity with the CRS, own honeypot and scanner rules, strikes, bans, the gate, the security event log and the admin protection tab. Supports the shield and IP protection decision.
- [0020-realtime-gateway.md](0020-realtime-gateway.md): sockets per IP, the subscribe rate, socket sign in and owner channels (spec 0012 AC-8 and AC-9). Supports the realtime part of the protection decision.
- [0020-railway-infrastructure.md](0020-railway-infrastructure.md): the Railway changes: the edge service, private backends, domains, secrets, the Telegram variables, restart policy, volumes, cut over and rollback. Supports the infrastructure decision.
- [0020-verification.md](0020-verification.md): unit and integration tests, the attack and false positive corpora, the load profile, the calibration run and the live acceptance script. Supports every AC.

## Requirements

**User stories**:
- As a trader, I want the site to stay fast and never lock me out, however many layers I turn on and however much I move the map.
- As the operator, I want scrapers, scanners and attackers recognized and stopped before they reach the app or burn our Helius and Nominatim quotas.
- As the operator, I want to see what the protection did or would have done, and to ban, unban and switch modes from the admin console.
- As a developer building on our data, I want the public API, the MCP endpoint and the embed widget to stay open and fast.
- As the engineer, I want to learn NGINX by running a real reverse proxy in production that scales by changing one number.

**Acceptance criteria**:

Edge (NGINX):
- **AC-1**: A Railway service `edge` (the pinned `owasp/modsecurity-crs` nginx alpine image) is the only public entry to the app. The engine has no public domain; the web keeps its old domain only as a redirect (AC-24). The edge sends `/ws` to the engine and everything else to the web; the engine's admin, internal, `/templates/validate`, `/oracle/*`, `/viewers` and `/health` routes are not reachable from the internet. Static assets (`/_next/static/*`, `/map/*`, `/vendor/*`, `/sw.js`, `/favicon.ico`) pass without limits, gate or ModSecurity. Postgres, Redis and PgBouncer keep their existing TCP proxies for operations (unchanged by this spec).
- **AC-2**: The edge resolves the client IP from the value Railway appends to `X-Forwarded-For` (never a client supplied value, never Railway's `X-Real-IP`), sends the backends `X-Real-IP` and `X-Forwarded-For` set to that one value plus `X-Edge-Auth` carrying the current edge secret, and drops any incoming `X-Edge-Auth`. With `REQUIRE_EDGE=1` the web's middleware (its matcher covers every path except `/api/health`) answers a request without a valid `X-Edge-Auth` with a 308 redirect to the edge host for pages and 403 `edge_required` for `/api/*`, and the engine answers 403 on `/ws`. The engine's `/internal/*` always requires a valid `X-Edge-Auth`, and answers 404 when no edge secret is set. A request from outside with a forged `X-Forwarded-For` never changes the IP the app sees, and limits, strikes and bans never act on private, unique local, loopback or link local addresses.
- **AC-3**: The edge is stateless: all state that matters for correctness (bans, strikes, app limits, socket counts) lives in Redis behind the engine and web. Raising `numReplicas` of `edge` to 2 needs no other change, and the edge integration suite passes with two edge instances.
- **AC-4**: WebSockets pass through the edge (upgrade headers, a read timeout of one hour, above the 25 s ping), and the browser connects to `wss://<current host>/ws` on the same origin, with no engine URL built into the page.
- **AC-5**: The edge applies coarse limits per IP address (`limit_req` with burst and `nodelay`, and `limit_conn`; keyed per address, not per /64), a request body limit and timeouts (120 s for the long chain routes, 60 s elsewhere). An edge 429 carries `Retry-After: 1` and the AC-13 JSON body. Every edge limit and every own edge rule supports observe mode (`limit_req_dry_run`, `limit_conn_dry_run`, log only rules), switched by `EDGE_MODE`, and the edge's dry run rejections reach the event log (layer `edge`).
- **AC-6**: The edge caches `GET /api/public/v1/*` for 15 s and `GET /embed/market/*` for 30 s, keyed by the full URI, ignoring the backend's `Cache-Control` and `Expires` there, never storing a response that sets a cookie, never for requests carrying a cookie or an authorization header and never for other methods; it strips the `RateLimit-*` headers from these responses and reports `X-Cache-Status`. Cache hits count only against the edge `api` zone; a cached embed page may reuse its CSP nonce for up to 30 s (accepted).
- **AC-7**: The edge writes JSON access logs (time, request id, client IP, method, path, status, upstream time, cache status, limit outcome) to stdout and forwards `X-Request-Id` to the backends; `nginx -t` and Gixy (the NGINX security linter) pass on the config in the test suite.

Shield and bans:
- **AC-8**: ModSecurity with CRS 4 at paranoia level 1 inspects every request except static assets, with `DELETE` among the allowed methods and response body inspection off. With `MODSEC_RULE_ENGINE=DetectionOnly` it only records matches; with `On` it answers 403. Rule exclusions keep the product's legitimate traffic passing (chat bodies, market questions and rules, searches, JSON RPC bodies, signed transactions, push subscriptions, `DELETE` requests, the Privy sign in return with `privy_oauth_code` and `privy_oauth_state`), proven by the false positive corpus.
- **AC-9**: Own edge rules recognize honeypot paths (for example `/wp-admin`, `/wp-login.php`, `/.env`, `/.git/`, `/phpmyadmin`, `/xmlrpc.php`, `/server-status`) and known scanner user agents (for example sqlmap, nikto, masscan, zgrab, nuclei, dirbuster, gobuster, wpscan); with `EDGE_MODE=enforce` they deny even while the CRS still runs `DetectionOnly`. API requests without any user agent fall into the `public_api` class numbers.
- **AC-10**: Every shield, honeypot or scanner match reaches the engine as a security event with its mode (from `EDGE_MODE` for own rules, from the audit entry's rule engine state for the CRS). A strike is a CRS inbound anomaly block (rule 949110) or a scanner rule match. In enforce mode, 5 strikes within 10 minutes ban the IP (IPv4 address, IPv6 /64 network) for 1 hour; a ban while an earlier ban is on record within 30 days lasts 24 hours; a honeypot hit bans at once. In observe mode the same logic records `would_ban` and bans nothing. A manual ban from the admin always writes the ban.
- **AC-11**: The edge asks the engine's `/internal/gate` through `auth_request` before proxying (the answer cached 30 s per IP). A banned IP gets 403 with the body `{ "error": "banned", "until": ... }`; a ModSecurity or own rule 403 gets `{ "error": "blocked" }`. If the gate does not answer within 200 ms or fails, the edge lets the request through (never cached). The web and engine limiters also check the ban set, so a ban holds without the edge. `scripts/protection-unban.ts <ip>` lifts a ban directly in Redis as the break glass when the admin's own address is banned.
- **AC-12**: The admin console has a Protection tab: active bans (IP, reason, level, source, start, end), the day's top IPs, the latest 200 security events filterable by kind, layer and mode, would have blocked counts per rule, class and status per day (from `sec:count`), manual ban and unban, the allowlist, and the observe or enforce switch per app layer. Every admin action is itself a security event. The event stream holds one event per subject, rule and window, so a flood cannot wash out the history.

Rate limiting (app):
- **AC-13**: One limiter serves web and engine: a sliding window over two fixed windows in Redis, run atomically by one Lua script whose text is byte identical in both languages and which takes the time from Redis (`TIME`) unless a test passes it. Signed in requests count per user id plus a looser per IP backstop; anonymous requests count per IP (IPv4 address, IPv6 /64). A limited request gets 429 with `Retry-After`, `RateLimit-Limit`, `RateLimit-Remaining`, `RateLimit-Reset` and the body `{ "error": "rate_limited", "retryAfter": <seconds> }`.
- **AC-14**: Every API route belongs to exactly one class in one rule table, with the numbers in [0020-rate-limiting.md](0020-rate-limiting.md): public reads 240 per minute, the map class budget derived from the layer registry, the public API and MCP 60 per minute per IP, money and chain routes 20 per minute per user, social writes 30 per minute per user (both with a 60 per minute per IP backstop), the RPC proxy 120 per minute per IP, geocoding 20 per minute per IP. A test fails when a route has no class.
- **AC-15**: The existing quotas stay as Postgres business rules behind the limiter (faucet 1 per 8 hours, free form markets 5 per day, hints 10 per hour and 3 per market, 10 watch areas); the chat limit moves from process memory into the shared limiter.
- **AC-16**: When Redis is unreachable or slower than 100 ms, each process falls back to an in memory sliding window per class for every class (the Postgres quotas keep applying), a circuit breaker skips Redis for 5 s after a failure, and the fallback is logged once per minute, not per request. Redis runs with a memory cap and an eviction policy for keys with an expiry, so a flood of counters cannot fill it.
- **AC-17**: Each app layer (web limits, engine socket limits, bans) reads its mode from the Redis hash `protection:mode`, default `observe`. In observe mode a breach is recorded as a `would_limit` event and the request proceeds unchanged.
- **AC-18**: The web client honors 429: background loads (map layers, the market list, ticks, viewers) wait for `Retry-After` and try again without any visible error; a user action that hits 429 shows one plain notice with the wait time.
- **AC-19**: Geocoding results are cached 24 hours in Redis, and the platform sends at most 1 request per second to Nominatim in total; the RPC proxy keeps its method allowlist.

Realtime:
- **AC-20**: The gateway takes the client IP by contract 1. At most 20 open sockets per IP across all engine instances (a Redis sorted set with heartbeat scores and a 90 s key expiry), at most 60 subscribe or unsubscribe messages per 10 s per socket, at most 64 subscriptions per socket (kept), messages at most 4 KB. After a reconnect the client subscribes all its channels in one message, so a redeploy never trips the rate. A breach closes the socket with code 1008 and a reason; in observe mode it is recorded only.
- **AC-21**: Sockets authenticate as spec 0012 AC-9 asks, through a socket ticket: the web's `GET /api/realtime/ticket` verifies the Privy session and returns a ticket signed with `SOCKET_TICKET_SECRET` (user id, wallets, 10 minute expiry); the client sends it in a `{ "type": "auth" }` message; owner channels (a wallet's portfolio, a user's inbox) are served only when the ticket owns them; public channels stay anonymous; when the ticket expires, owner channels pause until a fresh ticket. The inbox channel is keyed by user id (`inbox:<userId>`) instead of the HMAC token, and `/api/me/inbox` returns the new key.

Railway:
- **AC-22**: `.railway/railway.ts` declares the `edge` service (from the day it first deploys), restart policy `ON_FAILURE` with 10 retries on engine, web and edge, the live Redis volume `redis-volume-at1m` as the Redis volume, `TELEGRAM_BOT_TOKEN` on engine and `TELEGRAM_BOT_USERNAME` on web (swapped from today), and every new secret as `preserve()`; domains, which the file cannot express, change through the Railway CLI. The orphan volumes `redis-volume` and `gev-db-volume` are deleted. After apply, `railway config plan` shows no change.
- **AC-23**: The web listens on `::` (both address families; the `startCommand` in `.railway/railway.ts` and the Dockerfile both say `-H ::`) so the edge reaches it over the private network; the engine keeps `[::]:8080`.
- **AC-24**: The cut over has no downtime: the edge goes live on its new domain while the old domains still work (the engineer adds the edge domain to Privy's allowed origins at that point); after the acceptance run passes, `REQUIRE_EDGE=1` turns the web's old domain into a redirect to the edge, the engine's public domain is removed, and the build time `NEXT_PUBLIC_REALTIME_WS_URL` goes in the same step. Unsetting `REQUIRE_EDGE` (and adding the engine domain back) is the rollback.

Verification:
- **AC-25**: Unit tests cover the limiter (window edges with a fixed clock, keys, IPv6 /64, admin exemption, fallback, observe mode), the Lua parity between TypeScript and Rust, the route class coverage, the map budget formula, strikes and ban escalation, the gate answers, the 429 contract, socket counting, the subscribe rate and the channel ownership rules.
- **AC-26**: `npm run test:edge` starts through Docker Compose on demand: a front NGINX standing in for Railway's edge (it appends to `X-Forwarded-For` and balances across edge instances), the edge, Redis, the engine in `ENGINE_MODE=protection` (only `/ws` and `/internal/*`, no Postgres, no loops), and a stub web that echoes the headers it receives; it checks: the header chain with a forged `X-Forwarded-For`, routing (`/ws` upgrade, private engine paths answer 404), edge limits and dry run, CRS blocking the attack corpus and passing the false positive corpus in enforce mode, micro cache hits, gate fail open, the edge secret requirement, static assets passing freely, and all of it again with two edge instances. The real web behind the edge is proven by the live run (AC-28).
- **AC-27**: A scripted heavy real session (a real browser, a cold load in two tabs, every layer on, constant map moves, playback, the market list, a market popup with ticks) runs 10 minutes and produces zero `would_limit` and zero `would_block` events; the calibration script ramps each class and each edge limit and reports the first rate at which each layer would act.
- **AC-28**: `scripts/e2e-protection.ts` runs live on Railway through the edge domain: the existing acceptance scripts still pass after the cut over (they talk to the chain, Postgres and Redis directly; `e2e-optimistic.ts` reaches the engine's admin actions through a new one shot `engine admin <market> <action>` instead of HTTP; `chat-ws-probe.ts` and `verify-reads.ts` point at the edge), a burst beyond each class yields `would_limit` in observe mode and 429 in enforce mode, an attack probe is recorded (observe) or blocked and banned (enforce) and then lifted with `scripts/protection-unban.ts`, and after the cut over the old web domain redirects and the engine's old domain no longer answers.

## Decision

**Chosen option**: Option 2: our own two layer protection behind a single NGINX edge.

The edge (NGINX with ModSecurity and the OWASP CRS) is the only public entry and handles coarse per IP limits, attack patterns, honeypots and scanners; the app handles the fine limits per route class and per user, bans and socket rules in Redis; every layer starts in observe mode and switches to enforce after calibration (basis: the scope's "Abuse protection (own)" item, spec 0012 AC-8 and AC-9, the engineer's nginx-setup skill, OWASP CRS anomaly scoring).

**Implementation skills**: `nginx-setup` (the engineer's own skill, `.agents/skills/nginx-setup/`) · `use-railway` (`railwayapp/railway-skills`, `.agents/skills/use-railway/`) · `redis-patterns` (`affaan-m/ecc`, `.agents/skills/redis-patterns/`) · `implementing-web-application-logging-with-modsecurity` (`mukul975/anthropic-cybersecurity-skills`, `.agents/skills/implementing-web-application-logging-with-modsecurity/`) · `axum-web-framework` (`manutej/luxor-claude-marketplace`, `.agents/skills/axum-web-framework/`) · `privy` (`privy-io/privy-agentic-wallets-skill`, `.agents/skills/privy/`) · `turborepo` (`vercel/turborepo`, `.agents/skills/turborepo/`)

### Cross child contracts

These hold across every child spec; a child may add detail but never contradict them.

1. **Client IP.** At the edge: the value Railway appends to `X-Forwarded-For` (NGINX realip with `real_ip_recursive off`, so the last value wins). In the web and the engine: `X-Real-IP` when `X-Edge-Auth` matches the edge secret, compared in constant time (in the web's middleware without `node:crypto`, since it runs on the Edge runtime); without an edge (local dev, `REQUIRE_EDGE` unset): the last `X-Forwarded-For` value, else the socket peer, else `127.0.0.1`. One function per language (`clientIp`), used by every limiter, ban check and event. Private, unique local, loopback and link local results are never limited, struck or banned.
2. **IP key.** IPv4 is the full address; IPv6 is the /64 network written as `2001:db8:1:2::/64`. Every Redis key, ban, event and allowlist entry uses this form.
3. **Edge secret.** `EDGE_SECRET` (at least 32 random bytes, base64url) is set on edge, web and engine. The edge sends it as `X-Edge-Auth` on every proxied request and on its calls to `/internal/*`. Web and engine accept a comma separated list (`current,next`) so a rotation never locks anyone out while the three services redeploy. `REQUIRE_EDGE=1` on web and engine makes a missing or wrong header a redirect or 403 (AC-2), and a missing `EDGE_SECRET` a startup failure.
4. **Modes.** `observe` records and never blocks; `enforce` blocks. The edge reads `EDGE_MODE` and `MODSEC_RULE_ENGINE` at start (a redeploy switches them). The app layers read `protection:mode` fields `web_limits`, `ws_limits`, `bans` on each check with a 5 s in process cache; a missing field means `observe`.
5. **Security event.** One shape everywhere: `{ ts, ip, userId?, kind, layer, mode, rule, cls?, route, status?, detail? }` with `kind` in `limit | shield | honeypot | scanner | ban | unban | ws | gate | admin`, `layer` in `edge | web | engine`, `mode` in `observe | enforce`, and `status` in `would_limit | limited | would_block | blocked | would_ban | banned`. Events go to the Redis stream `sec:events` at most once per subject, rule and window (the first breach of a window writes it, later ones only count), increment `sec:count:{YYYYMMDD}` for `rule|cls|status`, and increment `sec:top:{YYYYMMDD}` for the IP.
6. **Blocked answers.** 429 for limits (the AC-13 body and headers); 403 for shield, bans and the missing edge secret with the body `{ "error": "blocked" | "banned" | "edge_required", "until"?: <unix seconds> }`. No answer names the matched rule.
7. **Redis data model.** Exactly these keys, nothing else new; Postgres is unchanged.

| Object | Key | Contents | Expiry |
|---|---|---|---|
| Limit counter | `rl:{rule}:{u:<userId> or ip:<ipKey>}:{windowStart}` | count of the current and previous window | 2 × window |
| Ban | `ban:ip:{ipKey}` (hash) and the index `bans` (sorted set, score = end, expired members removed on each read and write) | reason, level (1 or 2), source (`shield`, `honeypot`, `scanner`, `admin`), start, end, by | until the end |
| Strikes | `strikes:{ipKey}` (sorted set of hit times) | shield and scanner hits in the last 10 minutes | 10 min |
| Offenses | `offenses:{ipKey}` | count of bans in the last 30 days | 30 days |
| Event log | stream `sec:events` | the security event (contract 5) | at most 10,000 entries and 7 days |
| Top IPs | `sec:top:{YYYYMMDD}` (sorted set) | hits per IP per day | 7 days |
| Daily counts | `sec:count:{YYYYMMDD}` (hash) | count per `rule|cls|status` | 8 days |
| Socket abuse | `wsabuse:{ipKey}` (sorted set of close times) | abuse closes in the last 10 minutes (3 make one strike) | 10 min |
| Modes | `protection:mode` (hash) | `web_limits`, `ws_limits`, `bans` | none |
| Allowlist | `protection:allow` (set) | IP keys exempt from app limits and bans | none |
| Sockets | `ws:ip:{ipKey}` (sorted set) | connection id → last heartbeat | members older than 90 s are dropped; the key expires 90 s after the last heartbeat |
| Geocoding cache | `geo:{sha256 of the normalized query}` | the geocoding result | 24 hours |
| Nominatim pace | `rl:global:nominatim:{second}` | requests this second | 2 s |

8. **Configuration.**

| Variable | Service | Purpose |
|---|---|---|
| `EDGE_SECRET` | edge, web, engine | contract 3 (`preserve()`) |
| `REQUIRE_EDGE` | web, engine | `1` on Railway: refuse requests without the edge secret |
| `EDGE_MODE` | edge | `observe` or `enforce` for NGINX limits and own rules |
| `MODSEC_RULE_ENGINE` | edge | `DetectionOnly` or `On` |
| `PARANOIA`, `BLOCKING_PARANOIA`, `ANOMALY_INBOUND` | edge | CRS level 1 and inbound threshold 5 (outbound inspection off) |
| `WEB_UPSTREAM`, `ENGINE_UPSTREAM` | edge | `web.railway.internal:3000`, `engine.railway.internal:8080` |
| `SOCKET_TICKET_SECRET` | web, engine | signs and verifies socket tickets (AC-21, `preserve()`) |
| `ENGINE_MODE` | engine | `full` (default) or `protection` (only `/ws` and `/internal/*`, for the Compose suite) |
| `EDGE_INTERNAL_URL` | web | `http://edge.railway.internal:8080`, for reading the edge modes from `/healthz/deep` |
| `PORT` | edge | `8080`, pinned |
| `ALLOWED_METHODS` | edge | `GET HEAD POST OPTIONS DELETE` |
| `TELEGRAM_BOT_TOKEN` | engine | moved from web (`preserve()`) |
| `TELEGRAM_BOT_USERNAME` | web | moved from engine (`preserve()`) |

### Value sourcing

| Action | Value | Source |
|---|---|---|
| any request at the edge | client IP | the last `X-Forwarded-For` value Railway appends (NGINX realip, contract 1) |
| any web or engine check | client IP | `X-Real-IP` with a valid `X-Edge-Auth`, else the local fallback (contract 1) |
| any limiter check | IP key | derived from the client IP (contract 2) |
| any limiter check | user id | the verified Privy session (`getViewer` on the web, the socket `auth` in the engine) |
| any limiter check | class and numbers | the rule table in `packages/domain/src/protection/` ([0020-rate-limiting.md](0020-rate-limiting.md)) |
| map class check | map budget | the registry's fetchable layer count × 30 × 2, computed at build time |
| any limiter check | mode | `protection:mode` in Redis, default `observe` (contract 4) |
| admin exemption | the admin wallet | `SOLANA_ADMIN_PUBKEY` via the existing `requireAdmin` / `isAdmin` check |
| 429 answer | `Retry-After`, `RateLimit-*` | the Lua script's `resetSeconds` and `remaining`, and the rule's limit |
| shield event | rule ids, tags, mode | the ModSecurity audit entry (or the forwarder's copy of it) |
| ban | level and end | `offenses:{ipKey}` count (0 → level 1, 1 hour; otherwise level 2, 24 hours) and the ban time |
| gate answer | banned or not, `until` | `ban:ip:{ipKey}` in Redis |
| socket limit | open sockets per IP | `ZCARD` of `ws:ip:{ipKey}` after dropping members older than 90 s |
| socket ticket | user id, wallets, expiry | `/api/realtime/ticket`: the verified Privy session (`getViewer`), its wallets, now + 10 minutes, signed with `SOCKET_TICKET_SECRET` |
| socket sign in | owner rights | the ticket's signature and expiry checked by the engine |
| shield event | mode | `EDGE_MODE` for own rules; the audit entry's rule engine state for CRS rules |
| strike | whether an event is one | CRS rule 949110 or one of our scanner rule ids |
| admin tab | would have blocked counts | the `sec:events` entries since the chosen time, grouped by `rule` and `cls` |
| admin tab | top IPs | `sec:top:{YYYYMMDD}` |
| geocoding answer | cached result | `geo:{sha256 of the normalized query}`; on a miss the provider's answer |
| edge mode shown in the admin tab | `EDGE_MODE`, `MODSEC_RULE_ENGINE` | the edge's `/healthz/deep` answer (read only) |

### Security model

- Only the edge serves the app publicly. The engine answers only on the private network; the web's old domain only redirects; with `REQUIRE_EDGE=1` both refuse any request that lacks the edge secret, so a leaked private address or a domain added back cannot bypass the protection. Postgres, Redis and PgBouncer keep their operational TCP proxies (untouched here).
- A client supplied identity header never identifies a user: the `x-gev-user-id` fallback in the admin and chat auth is removed (fixed on 2026-09-26 with a regression test).
- The edge secret is a shared secret between three services, set only on Railway (`preserve()`), compared in constant time, never logged, and rotated by setting it on all three and redeploying.
- `/internal/*` on the engine accepts only requests with the edge secret; the edge never routes it from outside.
- The admin Protection routes require the admin wallet (`requireAdmin`); every admin action is recorded as an event.
- Owner WebSocket channels require a valid socket ticket that owns them; tickets are short lived, signed, and minted only from a verified Privy session; public channels carry only public data.
- Personal data: IP addresses in Redis (7 days at most) and in the Railway logs, kept for security on legitimate interest under the GDPR; no IP reaches Postgres; the admin tab shows IPs only to the admin.

## Build plan

Tracer Bullet: slice 1 stands up one thin thread through every layer (edge, web limiter, Redis, events, admin) in observe mode on Railway next to the old domains; later slices thicken each segment; the cut over and the switch to enforce come last, backed by the calibration evidence.

**Done ahead of the build (2026-09-26)**: the `x-gev-user-id` identity fallback removed from `features/admin/auth.ts` and `features/chat/auth.ts`, with the regression test `features/admin/identity-header.test.ts` (security model).

**Slice 1: the thin thread (observe)**
1. Pure protection core in `packages/domain/src/protection/`: IP key normalization, the private address check, the sliding window Lua script (Redis `TIME` unless a test passes `now`) and its TypeScript reference model, the rule table types, `mapBudget(count)` (the web passes the count from `features/map/registry.ts`, so the domain never imports the web), the security event type; the Rust mirror in `apps/engine/src/protection/` loads the same Lua file with `include_str!`, the engine Dockerfile copies that one file and the engine's watch paths include it; parity tests. Satisfies **AC-13**, **AC-25**.
2. Web `features/protection/`: `clientIp`, the edge secret check (a list of accepted secrets), `getViewer` memoized per request (a `WeakMap` in `lib/auth.ts`), `protect(cls, handler)` passing the route context through, with the limiter, the bans lookup and events in observe mode; wrap `GET /api/markets` first; the middleware check for `REQUIRE_EDGE` with a matcher over every path except `/api/health`; the route coverage test (exported `OPTIONS` handlers exempt) with a temporary pending list. Satisfies **AC-2**, **AC-13**, **AC-17**, **AC-25**.
3. `infra/edge/`: Dockerfile on the pinned CRS image (the build fails if `nginx -V` lacks `auth_request`), the server template (proxy baseline headers, realip, `X-Edge-Auth`, `/ws` upgrade, route split, static asset locations, `/healthz`, `/healthz/deep` on the default server, `PORT=8080`), the resolver read from `/etc/resolv.conf` at start (IPv6 servers in brackets), `docker-compose.yml` with the front stand in, the engine in `ENGINE_MODE=protection` (added to the engine in this task) and the stub web; `npm run test:edge` with the header chain and routing checks. Satisfies **AC-1**, **AC-2**, **AC-4**, **AC-26**.
4. The web listens on `::` (Dockerfile and the `startCommand` in `.railway/railway.ts`); the realtime client uses `NEXT_PUBLIC_REALTIME_WS_URL` when it is set, else `wss://<host>/ws` (the variable stays set until task 22); the CSP `connect-src` adds the request host's `wss://`. Satisfies **AC-4**, **AC-23**.
5. Railway: the `edge` service declared in `.railway/railway.ts` (with the Redis volume renamed to the live `redis-volume-at1m` in the same change) and deployed with a new generated domain next to the old domains; `EDGE_SECRET` and `SOCKET_TICKET_SECRET` set; `/internal/*` requiring the secret from the first deploy; the Telegram variables swapped; the engineer adds the edge domain to Privy's allowed origins; verify the header chain live with a forged `X-Forwarded-For` from the laptop, and the private reach of the web on `::`. Satisfies **AC-1**, **AC-2**, **AC-22**, **AC-24**.
6. Admin Protection tab, first version: modes and the latest events. Satisfies **AC-12**.

**Slice 2: every route under the limiter (observe)**
7. Classify every `apps/web/app/api/**/route.ts` in the rule table (the pending list goes to zero); the map class budget; the money, social, proxy and admin classes with the per user keys and IP backstops; the admin wallet and the allowlist exemptions; the private address exemption. Satisfies **AC-14**, **AC-25**.
8. The chat limit into the shared limiter; the existing Postgres quotas stay behind the limiter unchanged. Satisfies **AC-15**.
9. The Redis fallback for every class with the 5 s circuit breaker and the once a minute log; Redis started with `--maxmemory 768mb --maxmemory-policy volatile-lru` in `.railway/railway.ts`. Satisfies **AC-16**.
10. Geocoding cache and the global pace of 1 request per second on the configured geocoding provider; the RPC proxy and radio classes. Satisfies **AC-19**.
11. The 429 contract everywhere and the client back off for background loads plus the plain notice for user actions. Satisfies **AC-13**, **AC-18**.

**Slice 3: shield and bans (observe)**
12. ModSecurity with the CRS in `DetectionOnly`, `ALLOWED_METHODS` with `DELETE`, response body inspection off, the exclusion files, the own rules (honeypots, scanner user agents, the empty user agent tag) rendered to deny when `EDGE_MODE=enforce`. Satisfies **AC-8**, **AC-9**.
13. The edge forwarder (started by the edge's entrypoint, restarted when it dies) reads the JSON audit log and the access log lines with a `REJECTED` limit status and posts them in batches every second to `/internal/shield-hit`, stamping the mode; strikes (rule 949110 and our scanner rules), escalation, `would_ban`, `wsabuse` and the event dedup with `sec:count` in the engine. Satisfies **AC-5**, **AC-10**, **AC-12**.
14. `/internal/gate` in the engine and `auth_request` at the edge (no body, ModSecurity off in the subrequest, intercepted errors mapped to an uncached allow, `auth_request_set` for the ban end, `banned` versus `blocked` bodies); the ban check in the web and engine limiters; `scripts/protection-unban.ts`. Satisfies **AC-11**.
15. The Protection tab complete: bans, top IPs, filters, daily counts, ban, unban, allowlist, audit of admin actions. Satisfies **AC-12**.

**Slice 4: realtime**
16. Socket counts per IP in Redis (with the key expiry), the subscribe rate, the 4 KB message limit (16 KB for `auth`), close code 1008, `wsabuse`, observe mode; the client subscribes all its channels in one message after a reconnect. Satisfies **AC-20**.
17. Socket tickets: `GET /api/realtime/ticket` on the web (the `social` class numbers), the engine verifies the signature and expiry, owner channels, the inbox as `inbox:<userId>` (the channel parser takes the rest of the name after `inbox:`, `/api/me/inbox` returns the new key, the HMAC token code removed), the portfolio for its owner only, pause on expiry, the client fetches a fresh ticket on `auth_expired` or sign in; frames use the gateway's existing `type` field and error frame. Satisfies **AC-21**.

**Slice 5: edge hardening**
18. Edge `limit_req` and `limit_conn` zones with dry run, the 429 body with `Retry-After`, the body limit, timeouts (120 s for `/api/tx/`, `/api/admin/`, `/api/faucet`, `/api/markets/create`, `/api/markets/free-form`, `/api/drafts/`), the micro cache for the public API and the embed widget, JSON logs with the request id, Gixy and `nginx -t` in `test:edge`, the two instance run. Satisfies **AC-3**, **AC-5**, **AC-6**, **AC-7**, **AC-26**.

**Slice 6: verification and calibration**
19. The attack corpus and the false positive corpus (sampled from real Railway data plus hand written hard cases, including `DELETE` requests and the Privy sign in return), wired into `test:edge` in enforce mode. Satisfies **AC-8**, **AC-26**.
20. The load profile (a real browser session with a cold load in two tabs, 10 minutes) and the calibration script (app events plus the forwarded edge rejections); the calibration session with the engineer; thresholds set from the report. Satisfies **AC-27**.
21. The one shot `engine admin <market> <action>` (no loops, like `engine void`) and `e2e-optimistic.ts` moved onto it; `chat-ws-probe.ts` and `verify-reads.ts` pointed at the edge; `scripts/e2e-protection.ts` live through the edge. Satisfies **AC-28**.

**Slice 7: cut over, clean up, enforce**
22. `REQUIRE_EDGE=1` on web and engine (the web's old domain now redirects), the engine's public domain removed through the Railway CLI, `NEXT_PUBLIC_REALTIME_WS_URL` removed and the web rebuilt; the acceptance scripts run again. Satisfies **AC-1**, **AC-2**, **AC-24**.
23. `.railway/railway.ts` restart policies on engine, web and edge; the two orphan volumes deleted; `railway config plan` clean. Satisfies **AC-22**.
24. Switch to enforce one layer at a time, each after a clean day in observe: web limits, socket limits, edge limits and own rules (`EDGE_MODE=enforce`), bans, then the CRS (`MODSEC_RULE_ENGINE=On`); run `e2e-protection.ts` in enforce mode after each switch. Satisfies **AC-5**, **AC-8**, **AC-9**, **AC-10**, **AC-17**, **AC-20**, **AC-28**.

## Migration plan

**Strategy**: strangler with switches. The edge runs next to the old public domains until it is proven; every protection layer runs in observe mode until the calibration shows it never touches real use.

**Phases**:
1. Edge live on a new domain, old domains untouched, everything observing (slices 1 to 5).
2. Calibration and live acceptance through the edge (slice 6).
3. Cut over: Privy origin, old domains removed, `REQUIRE_EDGE=1` (slice 7, task 22).
4. Enforce, layer by layer (slice 7, task 24).

**Rollback**: phase 1 and 2: delete the edge service, nothing else changed. Phase 3: unset `REQUIRE_EDGE` (the web's old domain serves pages again at once) and add the engine's public domain back with `NEXT_PUBLIC_REALTIME_WS_URL` pointing at it; Privy still lists the old domain. Phase 4: set the layer back to `observe` in the Protection tab (app layers, instant) or `EDGE_MODE=observe` and `MODSEC_RULE_ENGINE=DetectionOnly` (edge, one redeploy).

**Risks**: the Railway header behavior differs from the research (caught by the live header chain check in task 5 before anything relies on it); the private network reaches the web only after the switch to `::` (checked in task 5); a false positive in the CRS after enforce (the corpus plus a day of observe data first, and a one click way back); a ban of the engineer's own address during enforce tests (the admin allowlist and `scripts/protection-unban.ts`); many real users behind one shared address (offices, carrier NAT) meeting the per IP numbers, which a calibration from one laptop cannot show (kept as decided by the engineer; the event log shows it if it happens); the edge becomes a single point of failure (restart policy, health check, and one more replica is a config change).

## Consequences

**Positive**:
- One controlled public entry; web and engine can no longer be reached around the protection.
- Scrapers, scanners and floods are stopped at the edge or the limiter before they reach the database, the chain or paid quotas.
- The limits grow with the layer registry, so new map layers never lock out real users.
- Every block and would block is visible in one place, with a switch back per layer.
- The spec 0012 gaps (socket limits and socket sign in) are closed.

**Negative / tradeoffs**:
- One more service to run and pay for, and one more hop (about a millisecond inside the region).
- NGINX with ModSecurity is new operational knowledge; the CRS needs tuning when new request shapes appear (every new route with free text bodies needs a line in the false positive corpus).
- The gate adds a subrequest per request for IPs not in the 30 s cache.
- Every request now touches Redis once more; a Redis outage degrades money routes to 503.
- The site moves to a new URL; old links break after the cut over (Railway service domains cannot be moved between services).
- IP addresses are stored for up to 7 days in Redis and in the Railway logs (personal data under the GDPR, kept for security on legitimate interest).

**Neutral**:
- Railway's own edge stays in front of ours (TLS and its load balancing); NGINX here is our gate and our learning setup, not a replacement for it.
- No Postgres schema change.
- The inbox channel name changes from the HMAC token to the user id.

## Follow-up

- [ ] The engineer adds the new edge domain to Privy's allowed origins in task 5 (a dashboard step only the engineer can do).
- [ ] PgBouncer is unused by the apps but keeps a public TCP proxy on 5432; the engineer asked to leave PgBouncer unchanged for now, so this spec does not touch it.
- [ ] Add a line about security logging of IP addresses (7 days, legitimate interest) to the privacy notice when one exists.
- [ ] Spec 0004's build plan still mentions "Arcjet plus Postgres" for the faucet; the built limiter is our own Postgres one. Correct that line when 0004 is next touched.
- [ ] Spec 0012 gets a note that AC-8 and AC-9 are built under 0020 and that NGINX is decided here.
- [ ] `/sync` adds the skills `nginx-setup`, `use-railway`, `redis-patterns` and `implementing-web-application-logging-with-modsecurity`, the connected Railway MCP server, and the edge commands (`npm run test:edge`, the calibration and e2e protection scripts) to `AGENTS.md`.
- [ ] A custom domain later is a Railway domain change on `edge` plus a Privy origin; nothing else moves.

## Rationale

Reasoning, options and evidence: see [rationale.md](rationale.md).
