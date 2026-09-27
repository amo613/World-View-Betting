# High availability & correct topology

The honest counterweight to the "run three app containers behind one nginx"
tutorial. Read this whenever the user's goal is resilience or scale, and say the
uncomfortable part out loud before building.

## What a single host actually gives you

nginx load-balancing three containers on **one** VPS protects against **one
thing**: a single application *process* crashing (the others keep serving). It
does **nothing** for:

- the host dying (kernel panic, hardware, provider outage) — everything is gone,
- the host's network/disk saturating,
- a bad deploy taking the whole box down.

That's fine for a hobby project or an internal tool — just be clear it is **not**
high availability, it's process redundancy on a single point of failure.

## What real HA looks like

Two independent layers:

**1. Redundant backends on separate hosts.** Run the app on ≥ 2 machines. nginx
balances across their private addresses with passive health checks
(`max_fails` / `fail_timeout`, and a `backup` server). Now one host can die.

**2. A redundant front door.** A single nginx in front of those backends is now
*itself* the single point of failure. Fix it one of two ways:

- **Managed L4 load balancer (recommended in the cloud).** DigitalOcean LB,
  Hetzner LB, AWS NLB/ALB, GCP LB, etc. The provider makes it HA; you point it at
  your backend nodes (or at two nginx nodes). Simplest correct answer, and the one
  NGINX's own docs recommend in public clouds — cloud networks often don't permit
  the gratuitous-ARP tricks that floating IPs rely on.
- **keepalived + a floating/virtual IP (bare metal / self-managed).** Two+ nginx
  nodes share a VIP via VRRP. *Active-passive:* one holds the VIP, keepalived
  moves it to the standby on failure. *Active-active:* multiple VIPs spread across
  nodes, published via DNS round-robin. Template: `assets/keepalived.conf`.

```
                 ┌─ managed LB (HA by provider) ─┐        or   floating VIP (keepalived)
   Internet ─────┤                               ├──►  nginx node A ─┐
                 └───────────────────────────────┘      nginx node B ─┤
                                                                      ├─► app host 1
                                                                      ├─► app host 2
                                                                      └─► app host 3
```

## The rule that surprises people: state must leave the app nodes

The moment you have more than one backend, **you cannot keep state on a node**:

- Sessions → shared store (Redis / DB / signed stateless cookies), **not** local
  memory. This is what lets you drop `ip_hash` and balance freely.
- Uploads / user files → object storage (S3-compatible), not local disk.
- The **database is not a sibling container** on an app host in production — it's
  a managed instance or its own replicated cluster on separate hosts, with
  backups. An admin UI (mongo-express, pgAdmin) must never be publicly reachable
  (see `security.md`).

Also: **nginx nodes don't share config or state.** Each has its own copy — keep
them in sync with git / config management, and reload after changes.

## Health checks recap

OSS nginx = passive only. For active replacement of dead backends, lean on the
orchestrator/platform (Compose `healthcheck`, Swarm, Kubernetes, or your PaaS) —
see `load-balancing.md` → "Health checks".

## Orchestrators (pointer, not a full path)

For genuinely dynamic scaling, an orchestrator distributes replicas across nodes
and an ingress balances across them:

- **Docker Swarm** — closest to Compose; a service's routing mesh + VIP balances
  across replicas on all nodes. Realistic step up for a solo dev.
- **Kubernetes** — an Ingress controller (often ingress-nginx) does the L7 work;
  the concepts here map onto Ingress/Service/annotations. This skill doesn't build
  k8s manifests — if that's the target, say so and switch to Kubernetes-native
  tooling; the *nginx* knowledge here (headers, timeouts, rate limits, caching)
  still applies to the ingress config.

## PaaS / Railway (and why you often skip nginx there)

Managed platforms — **Railway**, Render, Fly.io, Vercel, App Platform — already
provide the redundant front door: they terminate TLS, route at the edge, and
load-balance across the replicas you scale to. So on Railway you normally **do
not** run your own public nginx as the load balancer/front door — the platform is
that. Trying to also run nginx as the entry point is duplicated, and you'd own
its failure modes.

nginx still has legitimate uses *on* a platform like Railway:

- **Inside a single service/container** — serve a built frontend as static files
  **and** proxy `/api` to a process in the same image (multi-process container),
  or add caching / gzip / rate-limiting / security headers right at the app
  boundary that the platform doesn't give you.
- **Portability** — a reverse-proxy config you can lift onto any VPS the day you
  leave the platform. This is a real reason to learn and keep an nginx config even
  if you don't strictly need it today.
- **Hiding backend IPs / a single controlled public entry point** across services
  you don't want individually exposed.

Decision: if the user wants a public LB/front door and is on Railway, tell them
the platform already does it and ask what nginx would add. If the answer is
learning, portability, in-container routing, or IP protection — build it, scoped
to that purpose, and don't pretend it's replacing Railway's edge.
