# 0020. Platform protection and the NGINX edge: rationale

## Context

> ⚠️ Premise note: NGINX on Railway does not replace Railway's own edge, which already terminates TLS and balances replicas; running NGINX as a load balancer there would be duplicated work. Its value here is different and real: one controlled public entry that cannot be walked around, the home of a web application firewall, a flood guard in front of the app, a config that moves to any host, and the engineer's explicit wish to learn it in production. The spec builds it for those reasons and does not pretend it replaces Railway's edge. (basis: the engineer's nginx-setup skill, "PaaS / Railway")

The platform is public on the internet: a Next.js web app and a Rust engine, each with its own public Railway domain, serving 81 API routes, a WebSocket gateway, a public read API, an MCP endpoint and an embeddable widget. Protection today is a set of separate limiters, each built for one feature: the faucet and the market creation quotas in Postgres, hints counted in Postgres, the public API counted per IP in Redis, and chat counted in the memory of one process (spec 0013 asked for Redis). Most routes, including the proxies that spend our Helius RPC quota and Nominatim's goodwill, have no limit at all. The web takes the client IP from the first `X-Forwarded-For` value, which any client can set, so even the one IP limit that exists can be dodged by sending a fake header.

Spec 0012 required socket limits per IP, a subscribe rate and socket sign in (AC-8, AC-9); the gateway has only a cap of 64 subscriptions per socket and an idle timeout, reads no client IP, and protects the inbox only by a secret channel name while any wallet's portfolio channel is open to anyone. The scope keeps "Abuse protection (own)" as an undecided item: our own rate limiting, shield and IP protection, not Arcjet, whose hosted tier is itself heavily rate limited.

The forces: real users must never be locked out, and the map multiplies requests with every layer turned on (one request per active layer per map move), with more layers planned; the project stores ephemeral data in Redis and keeps Postgres small; secrets never enter the repository; the only users today are the engineer and the agent, so thresholds cannot be learned from traffic and have to be measured by deliberate heavy use; and the Railway project file has drifted from what runs (a volume under a different name, two orphan volumes, two swapped Telegram variables).

Without a decision, one scraper can pull every market and layer at full speed, one script can burn the Helius and Nominatim quotas, scanners probe freely, the IP limit can be forged, and the spec 0012 gaps stay open.

## Options considered

### Option 1: Fix in place, app only

Keep web and engine public; add the shared Redis limiter, bans and socket rules in the app only; no edge.

**Pros**:
- Fewest moving parts: no new service, no new hop.
- Per user limits are natural in the app, which knows the Privy session.

**Cons**:
- No attack pattern recognition beyond what the app writes itself; every probe reaches Node and Rust.
- Floods are handled by the application runtime, the most expensive place to reject them.
- The client IP still has to be derived from a header Railway appends to, with no single place enforcing the rule.
- Nothing for the engineer to learn about reverse proxies, which was an explicit goal.

### Option 2: Own two layer protection behind a single NGINX edge (chosen)

A new Railway service runs NGINX with ModSecurity and the OWASP CRS as the only public entry; web and engine become private; the app keeps the fine per class and per user limits, bans and socket rules in Redis; everything starts in observe mode.

**Pros**:
- One entry that cannot be bypassed; attack patterns and floods stop before the app.
- A maintained rule set for SQL injection, XSS, traversal and scanners instead of home made signatures.
- The app layer still protects every route when the edge is absent (local, tests) and holds the per user rules.
- Observe mode and calibration make the thresholds measurements, not guesses.
- A portable NGINX config and a real learning setup.

**Cons**:
- A new service to operate, pay for and keep patched; one more hop.
- CRS tuning work whenever a new free text body appears.
- The site moves to a new domain.

### Option 3: A managed edge in front (for example Cloudflare)

Put a CDN with a managed WAF, bot management and rate limiting in front of Railway.

**Pros**:
- The strongest protection per hour of work, including network level floods.
- Global caching and TLS handled by the provider.

**Cons**:
- A third party in the request path and a custom domain with its DNS at the provider, both new dependencies.
- The better WAF and bot features are paid tiers; the free tier's rule and rate limit counts are small.
- Nothing about NGINX is learned, and the protection lives in a dashboard, not in the repository.
- It contradicts the project's stance of own infrastructure over hosted limiters (the same reason Arcjet was set aside).

### Option 4: Arcjet

Use Arcjet's SDK for rate limiting, shield and bot detection in the web app.

**Pros**:
- A ready SDK with shield, bot and rate limit rules in a few lines.

**Cons**:
- Already rejected in the scope: the hosted decision service is itself rate limited on the tiers this project would use.
- Covers only the web app, not the engine or the socket.
- Adds a network call per request to an outside service.

## Rationale

Option 2 is the only one that satisfies every force at once. The engineer's hard rule is that real users are never blocked while scrapers and attackers are, and that is a calibration problem as much as a tooling one: the design therefore starts every layer in observe mode, measures a real heavy session, and ties the map budget to the layer registry so new layers raise it by themselves. The two layers split the work where each is strongest: NGINX with the CRS rejects floods and known attack shapes cheaply and before any application code runs, while the app, which knows the signed in user, applies fair per user limits that survive shared addresses and IP hopping.

Option 1 fails the goals of stopping probes before the app and of learning NGINX, and it leaves the header trust spread over two codebases. Option 3 would be the strongest pure protection but trades the project's own infrastructure stance and the learning goal for a third party dependency and a custom domain; it stays the natural next step if network level floods ever appear, and the edge design does not block adding it later in front. Option 4 was set aside before and covers only half the platform.

The gate keeps NGINX free of Lua and Redis clients: the engine, already holding Redis, answers one small question per IP, cached at the edge for 30 s, and failing open means an engine restart never takes the site down. Keeping the site's state in Redis and nothing essential in the edge is what lets the engineer scale by changing one number, as asked.

## Evidence

### Route inventory (2026-09-26)

81 API routes under `apps/web/app/api`. Limited today: `faucet` (1 per 8 hours per user, Postgres advisory lock), `markets/free-form` (5 per day per user), `markets/[id]/hints` (10 per hour and 3 per market per user), `areas` (10 per user), `chat/rooms/[room]/messages` POST (10 per minute per user, process memory), `public/v1/*` and `mcp` (60 per minute per IP, Redis with a memory fallback, IP from the first `X-Forwarded-For`). Unlimited: every other read, `tx/build`, `tx/execute`, `rpc` (forwards to Helius with a method allowlist), `geocode` (forwards to Photon and Nominatim), `radio/*` (forwards to radio browser), all social writes. Input validation uses zod; SQL goes through Drizzle parameters (no `sql.raw` with user input found); no `dangerouslySetInnerHTML`. Engine routes: `/health`, `/oracle/readout/:id`, `/ws`, `/viewers`, `/templates/validate` without authentication; `/admin/market/:id/*` behind `x-admin-secret`. The gateway: 64 subscriptions per socket, ping every 25 s, idle close after 90 s, no client IP, no socket authentication, the inbox keyed by an HMAC token.

### Cross check (2026-09-26)

An independent Opus review of the draft found 27 completeness gaps and 10 soundness issues; the engineer chose to apply the recommended fixes, keep the per IP numbers as decided, and fall back to memory for every class when Redis fails. It also found a live hole outside this spec's scope: `features/admin/auth.ts` and `features/chat/auth.ts` accepted an `x-gev-user-id` header as the user when no Privy session was present, and user ids are public through chat messages, so anyone could act as the admin. The fallback was removed the same day with a regression test. The socket sign in moved from sending the Privy token over the socket to a short lived ticket minted by the web, which avoids loading the Privy SDK on every visit and keeps socket messages small.

### Railway state (2026-09-26)

Restart policy `ON_FAILURE` with 10 retries already live on engine, web, Redis and searxng. Volumes: `redis-volume-at1m` (5 GB, 172 MB used, on Redis at `/data`), `postgres-volume` (1.5 GB used), and two attached to nothing: `redis-volume` (98 KB) and `gev-db-volume` (54 MB, from the deleted TimescaleDB container). `TELEGRAM_BOT_TOKEN` sits on web and `TELEGRAM_BOT_USERNAME` on engine, the reverse of what the code reads. The engine binds `[::]:8080` and the web already calls it over the private network; the web binds `0.0.0.0` only.

### Research findings (2026-09-26)

- Railway's edge appends the client address to `X-Forwarded-For`; a client supplied value stays in front of it, so only the last value is trustworthy. Railway's `X-Real-IP` carries an edge address, not the client's. Confidence medium (Railway staff answers and edge docs), hence the live check in build task 5.
- Railway private networking resolves `<service>.railway.internal`; the DNS server address is not documented, hence reading it from `/etc/resolv.conf` at start.
- Railway's public HTTP limits: 60 s idle on HTTP/1.1, 15 minutes per active request; WebSockets are exempt from the duration limits.
- The `owasp/modsecurity-crs` image ships CRS 4 (4.29 at the time of writing), NGINX 1.30 and ModSecurity 3.0; tags follow `<version>-nginx-alpine-<build date>`; it reads `BACKEND`, `PORT`, `PARANOIA`, `BLOCKING_PARANOIA`, `ANOMALY_INBOUND`, `MODSEC_RULE_ENGINE` and templates from `/etc/nginx/templates/`. Whether its NGINX includes `auth_request` was not confirmed; build task 3 checks `nginx -V` and adds the module if missing.
- `limit_req_dry_run` exists since NGINX 1.17.1 and `limit_conn_dry_run` since 1.17.6.
- Nominatim allows at most 1 request per second and requires caching of results.

## References

**Project sources**:
- `AGENTS.md`: Clean Architecture, fail fast env validation, byte exact cross tests, secrets only in the environment.
- Spec 0012: AC-8 (socket limits, real client IP) and AC-9 (socket sign in); the proxy ready contract and the deferred NGINX follow up item.
- Spec 0004 (the faucet's Postgres limiter), spec 0009 (market creation quotas), spec 0013 (chat limits in Redis), spec 0019 AC-30 (public API, MCP, embed).
- The scope's Deferred items "Abuse protection (own)" and "Public API and MCP server".
- The engineer's `nginx-setup` skill (`.agents/skills/nginx-setup/`): the iron rules, rate limiting, real client IP, Docker DNS, PaaS guidance.
- The project memory rule that ephemeral data lives in Redis and Postgres stays small.

**Practices & standards**:
- OWASP Core Rule Set with anomaly scoring and paranoia levels; narrow rule exclusions per path and argument.
- Sliding window rate limiting over two fixed windows; 429 with `Retry-After` and the `RateLimit` header fields.
- Trust the proxy's appended forwarding value only from the proxy you control; never the leftmost value.
- Strangler migration with observe mode switches; fail open for availability critical checks.
- IPv6 abuse handling per /64 network.

**Links** (web verified on 2026-09-26):
- Railway edge networking: https://docs.railway.com/networking/edge-networking
- Railway public networking specs and limits: https://docs.railway.com/networking/public-networking/specs-and-limits
- Railway private networking: https://docs.railway.com/reference/private-networking
- Railway Help Station, which header to rely on for the client IP: https://station.railway.com/questions/which-header-should-i-rely-on-for-real-c-d78a6f96
- Railway Help Station, `X-Forwarded-For` and `X-Real-IP` at the edge proxy: https://station.railway.com/questions/edge-proxy-x-forwarded-for-and-x-real-ip-c5a50049
- OWASP CRS Docker image: https://github.com/coreruleset/modsecurity-crs-docker
- NGINX `limit_req` module (dry run): https://nginx.org/en/docs/http/ngx_http_limit_req_module.html
- Nominatim usage policy: https://operations.osmfoundation.org/policies/nominatim/
