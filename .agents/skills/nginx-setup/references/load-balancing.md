# Load balancing

An `upstream` block groups backends; a `proxy_pass` to that group distributes
requests. **Read `ha-architecture.md` alongside this** — balancing is only useful
if the backends are actually independent (separate hosts, shared state
externalized). Balancing containers on one VPS does not give you availability.

```nginx
upstream backend_pool {
    server backend1:3001;
    server backend2:3001;
    server backend3:3001;
}
server {
    location /api/ {
        proxy_pass http://backend_pool/;
        include snippets/proxy-baseline.conf;
    }
}
```

## Algorithms (which exist in open-source nginx)

Put the directive at the top of the `upstream` block. Round-robin is the default
and has no directive.

| Method | Directive | Use it when | OSS? |
|---|---|---|---|
| Round-robin | *(default)* | Uniform requests, stateless backends | yes |
| Least connections | `least_conn;` | Response times vary a lot (uploads, reports) | yes |
| IP hash | `ip_hash;` | Sticky sessions by client IP (see caveat) | yes |
| Generic hash | `hash $key [consistent];` | Cache affinity by a key you choose | yes |
| Random | `random [two [least_conn]];` | Many LBs share one backend pool | yes |
| Least time | `least_time header\|last_byte;` | Latency-optimal | Plus, or OSS ≥ 1.31.0 |

`weight=`, `backup`, `down`, `max_fails`, `fail_timeout` work with all of them:

```nginx
upstream backend_pool {
    least_conn;
    server backend1:3001 weight=3;              # 3× the share (bigger box)
    server backend2:3001;
    server backend3:3001 max_fails=3 fail_timeout=30s;
    server backend4:3001 backup;                # only used when others are down
    # server backend5:3001 down;                # taken out for maintenance
}
```

### The `ip_hash` / sticky-session caveat

`ip_hash` pins a client to a backend so local session state survives. But it's a
band-aid: uneven distribution (many users behind one NAT/CDN IP land on one
node), and it breaks when nodes change. **The real fix is to make backends
stateless** — store sessions in a shared store (Redis, DB, signed cookies) so any
node can serve any request, then use `least_conn` or round-robin. Cookie-based
sticky sessions (`sticky`) are NGINX **Plus** only; `ip_hash` is the OSS
equivalent.

## Health checks: passive only in open-source

Open-source nginx has **passive** checks: it marks a server failed after
`max_fails` failures within `fail_timeout`, stops sending to it, then retries
later. **Active** health checks (a periodic probe via the `health_check`
directive + a `match` block + a shared-memory `zone`) are NGINX **Plus** only.

OSS workarounds when you need active-style probing:
- Let the orchestrator/platform health-check and replace unhealthy backends
  (Compose `healthcheck`, Swarm, Kubernetes, Railway).
- A third-party module (`nginx_upstream_check_module`) if you build nginx.
- An external script that rewrites the upstream file + reloads on failure.

```nginx
upstream backend_pool {
    server backend1:3001 max_fails=3 fail_timeout=30s;
    server backend2:3001 max_fails=3 fail_timeout=30s;
}
```

## The Docker `--scale` gotcha

Enumerating replicas by distinct names (`backend1`, `backend2`, …) as above is
explicit and predictable. But if you run `docker compose up --scale api=3`, all
three share the service name `api`. A **static** `upstream { server api:3001; }`
resolves that name **once at startup** and sticks to whatever IP(s) it got —
scaling up or down isn't noticed without a reload. Options:

1. Enumerate replicas as separate services with distinct names (most predictable
   for a fixed small count).
2. Use runtime DNS re-resolution so nginx re-reads the service's records — see
   `docker-dns.md` (`resolver` + variable, or `resolve` + `zone` on ≥ 1.27.3).
3. Let Docker/Swarm's own service VIP do L4 balancing and point nginx at the
   single service name — but then Docker balances, not nginx.

## "Nearest server" is a DNS/network problem, not an upstream setting

If the goal is routing users to the geographically closest region, nginx
`upstream` is the wrong layer. The decision of *which datacenter a user even
reaches* happens at:

- **GeoDNS** — the authoritative nameserver returns a region-specific IP based on
  the resolver's location: AWS Route 53 (geolocation / geoproximity),
  Cloudflare Load Balancing, NS1. This is the usual answer.
- **Anycast** — one IP announced from many locations; the network routes to the
  nearest (Cloudflare, and providers that offer BGP Anycast).

nginx's **GeoIP2** module (`ngx_http_geoip2_module` + a MaxMind database) can put
the client's continent/country into a variable and pick an upstream **group** via
`map`:

```nginx
# needs the geoip2 dynamic module + a GeoLite2 database
map $geoip2_continent_code $regional_pool {
    default us_pool;
    EU      eu_pool;
    AS      asia_pool;
}
server { location / { proxy_pass http://$regional_pool; } }
```

But this only helps **after** the request already arrived at *this* nginx, so it
does nothing to shorten the trip — it's for content differentiation, access
control, or steering within one entry point, not latency-optimal global routing.
Be honest about this distinction with the user. For true multi-region, put GeoDNS
or Anycast in front, and let a per-region nginx do the L7 balancing described
above within its region.
