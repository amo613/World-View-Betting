# Docker DNS & upstream re-resolution

The single most common nginx-in-Docker failure. Read this whenever nginx runs in
a container and proxies to other containers by service name.

## The problem

nginx resolves an upstream hostname **once** — at startup or reload — and caches
the result **indefinitely**. In Docker, a container's IP changes when it
restarts, redeploys, or scales. So after `docker compose up -d` recreates the
`backend` container, nginx keeps sending to the **old** IP and every request
returns **502 Bad Gateway** until you reload nginx. It looks like nginx is
"broken" after a deploy; really it's holding a stale address.

This bites in three situations: a backend container restarts/redeploys; you scale
replicas (`--scale`); or an optional upstream isn't running when nginx starts
(then nginx fails config test with `host not found in upstream`).

## Fix A — resolver + variable (portable, any nginx version)

Force per-request DNS resolution through Docker's embedded DNS server
(`127.0.0.11`) by putting the hostname in a **variable**:

```nginx
server {
    resolver 127.0.0.11 valid=10s ipv6=off;   # Docker's internal DNS; re-check every 10s
    set $upstream_backend backend;             # variable → resolved at request time
    location /api/ {
        proxy_pass http://$upstream_backend:3001;
        include snippets/proxy-baseline.conf;
    }
}
```

**Two caveats with this approach:**

1. **A variable in `proxy_pass` disables automatic prefix stripping.** nginx no
   longer knows the static `location` prefix to strip, so if you need the `/api`
   prefix removed, do it explicitly with `rewrite`:
   ```nginx
   location /api/ {
       rewrite ^/api/(.*) /$1 break;
       proxy_pass http://$upstream_backend:3001;
   }
   ```
2. `ipv6=off` avoids nginx trying an AAAA record Docker may not answer usefully.

**Podman:** the resolver is **not** `127.0.0.11` — it lives on the network
gateway. Either auto-detect it from `/etc/resolv.conf` at container start, or set
`resolver` to the gateway address. A hard-coded `127.0.0.11` fails on Podman.

## Fix B — `resolve` on the upstream (clean, nginx ≥ 1.27.3)

Since 1.27.3, open-source nginx re-resolves upstream server names in the
background — no variable, no lost prefix stripping. It **requires a shared-memory
`zone`** (otherwise: *"resolving names at run time requires upstream to be in
shared memory"*):

```nginx
resolver 127.0.0.11 valid=10s ipv6=off;

upstream backend_pool {
    zone backend_pool 64k;          # required for run-time resolution
    server backend:3001 resolve;    # re-resolved in the background
}
server {
    location /api/ {
        proxy_pass http://backend_pool/;   # normal prefix stripping works again
        include snippets/proxy-baseline.conf;
    }
}
```

This is the reason to pin a recent image tag (`nginx:1.29-alpine`) rather than
rely on whatever `apt` ships.

## The `--scale` interaction

`docker compose up --scale api=3` gives three containers sharing the name `api`.
A static `upstream { server api:3001; }` grabs one IP at startup and never sees
the others. To actually balance across replicas, use **Fix B** (`resolve` +
`zone`, so nginx re-reads all of the service's A records), or enumerate replicas
as distinct services (`api1`, `api2`, `api3`). See `load-balancing.md`.

## Also required for Docker networking to work at all

- **Same network.** nginx and the backends must share a Docker network, or the
  name won't resolve / the connection is refused (a different 502/`connection
  refused`). In Compose they share the default network unless you split them.
- **Backend must listen on `0.0.0.0`**, not `127.0.0.1`, inside its container —
  otherwise it's unreachable from the nginx container.
- **Startup ordering.** If nginx starts before the backend is ready you get
  transient 502s. Gate it: `depends_on:` with `condition: service_healthy` and a
  `healthcheck` on the backend service. This handles ordering; it does **not**
  replace the DNS re-resolution above, which handles *later* restarts.

## Quick diagnosis

```bash
# Is it a stale-DNS 502? Look for the tell-tale log lines:
docker exec <nginx> sh -c 'grep -E "no live upstreams|no resolver|host not found" /var/log/nginx/error.log | tail'
# Can nginx even reach the backend right now?
docker exec <nginx> sh -c 'wget -qO- http://backend:3001/health || echo UNREACHABLE'
```

See `troubleshooting.md` for 502 vs 503 vs 504.
