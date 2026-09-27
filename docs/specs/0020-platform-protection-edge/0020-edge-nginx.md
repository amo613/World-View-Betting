# 0020 child. The NGINX edge

## Summary

A new Railway service `edge` runs NGINX with ModSecurity and the OWASP CRS and becomes the only public address of the platform. It finds the real visitor IP, adds the edge secret, sends `/ws` to the engine and everything else to the web, applies coarse per IP limits, caches the public API and the embed widget for a few seconds, and writes JSON logs. It holds no state that matters, so a second instance is a number in the Railway config. The same config runs locally in Docker Compose, only on demand for tests and learning.

## Design

**Image and layout.** `infra/edge/Dockerfile` builds `FROM owasp/modsecurity-crs:<CRS version>-nginx-alpine-<build date>`, pinned to one exact tag (CRS 4.x, nginx 1.30.x at the time of writing), never `latest`. Files:

| Path | Purpose |
|---|---|
| `infra/edge/Dockerfile` | the pinned image plus our templates, snippets, rules and the start script |
| `infra/edge/templates/conf.d/default.conf.template` | the server block; the image's entrypoint fills `${VARS}` from the environment at start |
| `infra/edge/snippets/proxy-baseline.conf` | `Host`, `X-Real-IP`, `X-Forwarded-For`, `X-Forwarded-Proto`, `X-Forwarded-Host`, `X-Request-Id`, `X-Edge-Auth` |
| `infra/edge/snippets/ws-upgrade.conf` | the `Upgrade` and `Connection` map and the long read timeout |
| `infra/edge/snippets/limits.conf` | the `limit_req_zone` and `limit_conn_zone` declarations and the dry run switch |
| `infra/edge/modsecurity/` | CRS exclusions before and after the CRS, and our own rules (see the shield child) |
| `infra/edge/docker-entrypoint.d/10-resolver.sh` | writes the `resolver` line from `/etc/resolv.conf` and the mode switches before NGINX starts |
| `infra/edge/docker-compose.yml` | edge, Redis, web and engine for `npm run test:edge`; started on demand, never left running |

The nginx-setup iron rules apply to every line: test before reload, the proxy header baseline on every `proxy_pass`, the trailing slash rule, runtime DNS for upstreams, `add_header` does not inherit, never expose backend ports, `burst` with `nodelay` and status 429 (basis: the engineer's nginx-setup skill).

**Listening.** The edge listens on `${PORT}` for IPv4 and `[::]:${PORT}` for IPv6, with `PORT=8080` pinned on the service so the web can reach it privately as `edge.railway.internal:8080`. `server_tokens off`. The `default_server` answers `/healthz` and `/healthz/deep` (so private callers using the internal host name reach them) and returns 444 (the connection is dropped) for everything else on an unknown host.

**Upstreams and DNS.** Upstreams are addressed through variables (`set $web ${WEB_UPSTREAM}; proxy_pass http://$web;`) so NGINX resolves `web.railway.internal` and `engine.railway.internal` at request time with the resolver from `/etc/resolv.conf` (`valid=10s`, `ipv6=on`; the start script writes IPv6 server addresses in brackets, as NGINX requires). A backend redeploy with a new private address therefore never leaves the edge with a stale address (the Docker DNS trap from the skill). The private DNS server address is not hard coded because Railway does not document it; reading it at start is correct on Railway and in Compose alike.

**Routing.**

| Location | Upstream | Notes |
|---|---|---|
| `= /healthz` | none | returns 200 `ok`; the Railway health check; skips the gate and limits |
| `= /healthz/deep` | none | checks both upstreams and reports `EDGE_MODE` and `MODSEC_RULE_ENGINE`; only on the default server (private host), 404 on the public host |
| `^~ /_next/static/`, `^~ /map/`, `^~ /vendor/`, `= /sw.js`, `= /favicon.ico` | web | static assets: no `limit_req`, no gate, `modsecurity off`; the `conn` limit still applies |
| `= /ws` | engine | WebSocket upgrade; `proxy_read_timeout 3600s`, `proxy_send_timeout 3600s`; gate applies to the upgrade request |
| `/api/` | web | API limit zones; micro cache only for `/api/public/v1/` |
| `/embed/market/` | web | micro cache 30 s |
| `/` | web | page limit zones |

Nothing else reaches the engine: its admin routes, `/internal/*`, `/templates/validate`, `/oracle/*`, `/viewers` and `/health` are only on the private network (the web calls them there). A request for `/internal/` from outside gets 404 at the edge.

**Real client IP.** Railway's edge appends the connecting client's address to `X-Forwarded-For`, so the last value is the only trustworthy one; a client can prepend anything, and Railway's own `X-Real-IP` carries an edge address, not the client (basis: Railway edge networking docs and Railway staff answers, see rationale). The edge is only reachable through Railway's edge, so it trusts its direct peer for this one header:

```nginx
set_real_ip_from 0.0.0.0/0;
set_real_ip_from ::/0;
real_ip_header X-Forwarded-For;
real_ip_recursive off;   # the last value, the one Railway appended
```

Build task 5 proves this live before anything depends on it: a request from the laptop with `X-Forwarded-For: 203.0.113.9` must log the laptop's real public address as the client. If Railway turns out to add its own hop after the client, the config switches to `real_ip_recursive on` with `set_real_ip_from` limited to Railway's private ranges, and the same check must pass.

**Headers to the backends** (`proxy-baseline.conf`, included in every proxied location): `X-Real-IP $remote_addr` and `X-Forwarded-For $remote_addr` (overwritten, one value), `X-Forwarded-Proto https`, `X-Forwarded-Host $host`, `Host $host`, `X-Request-Id $request_id`, `X-Edge-Auth ${EDGE_SECRET}` (set after clearing any incoming value). Security headers (CSP, frame options) stay in the Next.js middleware as their single owner; the edge adds none, so the `add_header` inheritance trap cannot drop them.

**Coarse limits** (`limits.conf`). The edge is the flood guard; the app decides the normal cases, so the edge numbers sit well above the app numbers:

| Zone | Key | Rate | Applied to |
|---|---|---|---|
| `pages` | `$binary_remote_addr` | 10 r/s, burst 60, nodelay | `/` and `/embed/` |
| `api` | `$binary_remote_addr` | 40 r/s, burst 400, nodelay | `/api/` (the map class alone can burst about 30 requests per map move) |
| `ws` | `$binary_remote_addr` | 2 r/s, burst 20, nodelay | `/ws` upgrades |
| `conn` (`limit_conn`) | `$binary_remote_addr` | 100 connections | all locations |

`limit_req_status 429; limit_conn_status 429;` and `error_page 429` answers `Retry-After: 1` with the body `{ "error": "rate_limited", "retryAfter": 1 }`, so the web client's back off works the same for edge and app limits. The zones key per address (`$binary_remote_addr`), not per IPv6 /64; the /64 rule lives in the app layer. With `EDGE_MODE=observe` the start script adds `limit_req_dry_run on; limit_conn_dry_run on;` (NGINX 1.17.1 and 1.17.6 or newer), so NGINX logs `$limit_req_status` (`REJECTED_DRY_RUN`) and passes the request. These numbers are the starting point; the calibration run sets the final ones. The edge forwarder (shield child) posts every access log line with a `REJECTED` or `REJECTED_DRY_RUN` limit status to the engine as a `limit` event with layer `edge`, so edge limits show up in the event log and the calibration report.

**Other limits.** `client_max_body_size 256k` (the largest legitimate body is a signed transaction or a push subscription, both far smaller), `client_body_timeout 15s`, `client_header_timeout 15s`, `keepalive_timeout 65s`, `proxy_connect_timeout 3s`, `proxy_read_timeout 60s` for HTTP, and 120 s for `/api/tx/`, `/api/admin/`, `/api/faucet`, `/api/markets/create`, `/api/markets/free-form` and `/api/drafts/` (a transaction's confirmation polling alone can take 60 s and admin chain actions up to 90 s; cutting them off would make users resend a trade that already landed).

**Micro cache.** One `proxy_cache_path` zone on the container disk (small, per instance; losing it on a restart costs nothing). `GET /api/public/v1/*` valid 15 s, `GET /embed/market/*` valid 30 s, key `$scheme$host$request_uri`; in these two locations only, `proxy_ignore_headers Cache-Control Expires` (the web marks both `no-store` for browsers, which must not stop the edge), responses with `Set-Cookie` never stored, `proxy_hide_header` for `RateLimit-Limit`, `RateLimit-Remaining` and `RateLimit-Reset` (a cached copy must not replay the first caller's numbers), `proxy_cache_bypass` and `proxy_no_cache` when a `Cookie` or `Authorization` header is present, `proxy_cache_lock on` so a burst of identical requests reaches the web once, `add_header X-Cache-Status $upstream_cache_status always`. A cache hit never reaches the app, so it counts only against the edge `api` zone; a cached embed page may carry the same CSP nonce for up to 30 s, which is accepted for a read only widget. No other location caches (basis: nginx-setup, never cache authenticated or mutating responses).

**Logs.** A JSON `log_format` with time, `$request_id`, `$remote_addr`, method, URI without the query for API paths, status, `$request_time`, `$upstream_response_time`, `$upstream_cache_status`, `$limit_req_status`, `$limit_conn_status`, and the gate result. Access log and error log go to stdout and stderr for the Railway logs.

**Health.** Railway's health check hits `/healthz` (the edge alone). `/healthz/deep` (default server only, so only the private network reaches it) checks both upstreams and reports the edge modes; the web reads it through `EDGE_INTERNAL_URL` for the admin tab, and the Compose suite reads it directly.

**Stateless scaling.** Nothing an instance holds matters for correctness: the NGINX limit zones and the micro cache are per instance by design (a coarse layer and a short cache), and every authoritative decision (bans, strikes, app limits, socket counts) lives in Redis behind the engine and web. Scaling out is `numReplicas: 2` on `edge` in `.railway/railway.ts`; the per instance edge limits then allow up to twice the rate from one IP, which the app limits still hold. The integration suite runs once with two edge instances behind a small round robin in Compose to prove it.

**Local.** `infra/edge/docker-compose.yml` starts, only for `npm run test:edge` and for trying things out by hand:
- `front`: a plain NGINX standing in for Railway's edge, which appends to `X-Forwarded-For` (`$proxy_add_x_forwarded_for`) and round robins across the edge instances;
- `edge` (one or two instances);
- `redis`;
- `engine` from its real image in `ENGINE_MODE=protection` (only `/ws` and `/internal/*`, Redis only, no Postgres, no keeper, agents or ingest, so it never competes with the Railway engine);
- `web`: a tiny stub that echoes the request headers it receives and serves a static asset, standing in for the real web (which needs the Railway database and is proven by the live run).
The command brings it up, runs the suite and takes it down. Nothing in development or on Railway depends on it running.

## Short rationale

NGINX is not needed to balance load on Railway (Railway's edge already terminates TLS and balances replicas); it earns its place here as the one controlled entry, the home of the WAF, the flood guard in front of the app, a config that moves to any host, and the engineer's learning setup. The official CRS image carries NGINX, ModSecurity v3 and the CRS maintained together, so we configure rather than compile. Reading the resolver at start and resolving upstreams per request avoids the most common NGINX failure on container platforms.
