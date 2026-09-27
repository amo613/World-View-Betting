---
name: nginx-setup
description: >-
  Set up or debug nginx as a reverse proxy, load balancer, or TLS terminator in
  front of one or more web apps — on a bare VPS or in Docker / Docker Compose.
  Use this whenever the user wants to put nginx in front of an app, add HTTPS/SSL
  (Let's Encrypt / certbot), load-balance or scale across backends, add caching,
  gzip/compression, rate limiting, or security headers, OR is debugging an nginx
  problem (502 / 503 / 504, proxy_pass routing, cert renewal, missing headers,
  CORS, WebSocket upgrades, or Docker upstream / DNS issues). Also use when the
  user asks whether nginx is even the right tool, or is choosing between nginx,
  Caddy, Traefik, or a managed / PaaS load balancer such as Railway. Trigger even
  if the user never says the word "nginx" but describes a reverse-proxy, TLS,
  load-balancing, caching, or rate-limiting need.
---

# nginx setup & hardening

This skill turns a vague goal ("put nginx in front of my app", "add HTTPS",
"handle more traffic") into a **correct, working** configuration — not just one
that boots. It exists because most nginx tutorials teach a config that *runs* but
quietly omits the things that make it correct: the `proxy_set_header` baseline,
DNS re-resolution in Docker, `add_header` inheritance, certificate renewal, and
honest high-availability. Each of those has a dedicated reference file here.

## How to use this skill

1. **Interview first, config second.** Ask the questions in *The interview*
   below before writing anything. Skip any question the conversation already
   answers — don't re-ask what the user told you.
2. **Route to the reference(s)** for the paths the answers select. Read a
   reference file only when its path is in play; each is self-contained.
3. **Assemble from `assets/`** templates and fill in the user's values.
4. **Apply the iron rules** (below) to every config regardless of path.
5. **Validate** before declaring done (`scripts/validate.sh` if a shell is
   available; otherwise walk the user through `nginx -t` + `curl -I`).
6. **Explain what you avoided.** When you hand over the config, name the traps it
   sidesteps in a sentence or two — that's the teaching value.

Prefer offering tappable/multiple-choice options for the interview when the
interface supports it; these questions have small, discrete answer sets.

## Step 0 — Is nginx even the right tool here?

Ask this *before* the rest. It is not discouragement; it is honesty, and the user
may still choose nginx for good reasons (learning, portability, IP protection).

- **Where do you host?** A managed platform / PaaS (Railway, Render, Fly, Vercel,
  a cloud with a managed load balancer) already terminates TLS, routes at the
  edge, and load-balances across replicas for you. There, running your *own*
  public nginx as the front door is usually duplicated work you'd have to
  maintain and can get wrong. See `references/ha-architecture.md` → "PaaS /
  Railway".
- **If the goal is just "HTTPS with no fuss":** **Caddy** and **Traefik** obtain
  and renew Let's Encrypt certificates automatically, with almost no config. The
  entire certbot section of this skill simply doesn't exist for them. Say so.
- **nginx still earns its place when** the user wants to *learn* it, wants a
  config they can carry to any host if they leave their platform, needs a
  reverse proxy to hide backend IPs / centralize a public entry point, or needs
  fine control over caching, rate limiting, and headers at the app boundary —
  including *inside* a single container (serve a built frontend as static files
  **and** proxy `/api` to a process in the same image).

State the trade-off in one or two sentences, then proceed with whatever the user
picks. Do not refuse to build nginx just because a managed option exists.

## The interview

Ask these; each answer changes the output. Batch related ones.

1. **Runtime.** Bare VPS (nginx installed on the host) / Docker Compose (nginx as
   a container) / local dev / a managed platform (→ Step 0)?
   → decides `localhost` vs Docker **service names**, `sites-available` vs
   `conf.d`, and the whole cert strategy. In containers, see
   `references/docker-dns.md` immediately — the #1 real-world failure lives there.
2. **What's behind nginx.** One app? A frontend + backend (+ admin) split by
   path? A **single-page app** (needs an `index.html` fallback)? Static files
   only? An API only? → decides the `location` blocks and SPA fallback.
   See `references/reverse-proxy.md`.
3. **Goal: just a proxy, or resilience / more load?** One backend instance → a
   plain reverse proxy is the whole job. "Survive a crash / handle load" → this
   is where tutorials go wrong: **load-balancing containers on one host does not
   give you high availability.** Read `references/ha-architecture.md` and be
   honest before building. Only if truly scaling, read
   `references/load-balancing.md`.
4. **TLS / HTTPS.** None (dev) / Let's Encrypt HTTP-01 (needs port 80) / DNS-01
   (wildcard, no port 80) / already behind Cloudflare / terminated at a managed
   LB? → decides cert acquisition and renewal. See `references/tls-certbot.md`.
5. **Traffic shape.** WebSockets or Server-Sent Events? Large file uploads? Long
   requests (>60s)? → decides the upgrade map, `client_max_body_size`, timeouts,
   and buffering. See `references/websockets.md` (defaults cause 413s and dropped
   sockets).
6. **Already behind a CDN or another proxy?** → you must restore the real client
   IP (`real_ip`) **and** lock the origin firewall to the CDN's ranges, or
   attackers spoof `X-Forwarded-For` past your rate limits. See
   `references/security.md` → "Real client IP".
7. **(Only if scaling) balancing algorithm & sessions.** round_robin (default) /
   least_conn (uneven response times) / ip_hash or sticky (stateful sessions) /
   hash (cache affinity) / geographic. **The honest note:** true "nearest
   server" routing is a **DNS / Anycast** concern (GeoDNS: Route 53 geoproximity,
   Cloudflare, NS1), **not** an nginx `upstream` setting — nginx's GeoIP2 can pick
   an upstream *group* but only *after* the request already reached that nginx, so
   it doesn't shorten the trip. If sessions are the reason for ip_hash, the real
   fix is to externalize state. See `references/load-balancing.md`.

## Routing table

| The user needs… | Read | Assemble from |
|---|---|---|
| Reverse proxy for one app / split by path / SPA | `reverse-proxy.md` | `assets/reverse-proxy.conf`, `assets/spa.conf`, `snippets/proxy-baseline.conf` |
| Runs in Docker / Compose | `docker-dns.md` | `assets/docker-compose.yml` |
| Load balancing / scaling backends | `load-balancing.md` | `assets/upstream.conf` |
| Real high availability | `ha-architecture.md` | `assets/keepalived.conf` |
| HTTPS / certbot / renewal | `tls-certbot.md` | `snippets/tls-intermediate.conf`, `scripts/cert-bootstrap.sh` |
| Security headers / hide backend / hardening | `security.md` | `snippets/security-headers.conf` |
| Caching | `caching.md` | (config inline in the reference) |
| Rate limiting | `rate-limiting.md` | (config inline in the reference) |
| WebSockets / SSE | `websockets.md` | `snippets/ws-upgrade.conf` |
| Debugging 502/503/504, headers, DNS | `troubleshooting.md` | `scripts/validate.sh` |

## Iron rules (apply to every config, every path)

These are the corrections to the common tutorial config. Follow them by default;
each links to the reference that explains *why*.

- **Always test before reload.** `nginx -t` (or `docker exec <c> nginx -t`), then
  `nginx -s reload` / `systemctl reload nginx`. **Reload, not restart** — reload
  keeps existing connections alive. A missing semicolon otherwise takes the site
  down. (`troubleshooting.md`)
- **Always set the proxy header baseline** on every `proxy_pass`: `Host`,
  `X-Real-IP`, `X-Forwarded-For`, `X-Forwarded-Proto`. Without them the backend
  sees only nginx's IP — logging, rate limits, and any IP logic break. Put them in
  `snippets/proxy-baseline.conf` and `include` it. (`reverse-proxy.md`)
- **The `proxy_pass` trailing slash decides URI rewriting.** `proxy_pass
  http://x:3001;` (no path) forwards the URI unchanged; `proxy_pass
  http://x:3001/;` (with `/`) strips the matched `location` prefix. Getting this
  wrong is the classic source of 404s. Regex locations **cannot** carry a URI —
  use `rewrite` there. (`reverse-proxy.md`)
- **In Docker, upstream hostnames go stale.** nginx resolves them once at startup
  and caches forever, so a restarted container's new IP yields 502s until reload.
  Use the resolver + variable pattern, or `resolve` + `zone` on nginx ≥ 1.27.3.
  (`docker-dns.md`)
- **`add_header` does not inherit — it replaces.** Any `add_header` in a nested
  block silently drops **all** headers inherited from the parent, and skips
  4xx/5xx unless you add `always`. Repeat headers per block, or use
  `add_header_inherit merge;` (nginx ≥ 1.29.3). (`security.md`)
- **Never expose backend ports.** In Compose use `expose:` (internal), not
  `ports:` (published), for the app / DB / admin once nginx fronts them. An admin
  UI like mongo-express must never be publicly reachable. Add a `default_server`
  that returns `444` for unknown hosts / direct-IP hits, and treat the firewall as
  the real boundary. (`security.md`)
- **One host is not high availability.** nginx over three containers on one VPS
  survives a crashed *process*, not a dead host. Real HA = backends on separate
  hosts + a managed L4 load balancer *or* keepalived + a floating IP, and state
  moved out of the app nodes. Say this plainly. (`ha-architecture.md`)
- **Rate limiting needs `burst` + `nodelay`.** A bare `limit_req` returns 503 to
  normal users on ordinary bursts. Use `burst=N nodelay` and
  `limit_req_status 429` for APIs. (`rate-limiting.md`)
- **Don't cache mutating or authenticated responses.** Cache one exact,
  safe-to-reuse `location`; leave the rest uncached, or you'll serve stale data.
  (`caching.md`)

## nginx version note (portability)

Two of the cleaner fixes above exist only in newer nginx:
`add_header_inherit merge;` (≥ 1.29.3) and `resolve` + `zone` on upstream servers
(≥ 1.27.3). **Default to the portable, older-compatible form** so the config runs
on whatever `apt install nginx` provides, and add a one-line "if your version is
≥ X, this is shorter" note beside it. For Docker, recommend **pinning a specific
recent tag** (e.g. `nginx:1.29-alpine`, not `latest`) — that gives both the
elegant syntax *and* reproducible builds. `nginx -v` reveals the running version.

## Deliverable

Hand over the actual files (config + `docker-compose.yml` where relevant), a short
note of the traps avoided, and — if a shell is available — run
`scripts/validate.sh`. If certificates are involved and this is a first-time
setup in Docker, decide whether `scripts/cert-bootstrap.sh` is needed (it solves
the "nginx won't start without a cert, cert needs nginx running" deadlock) and
say so.
