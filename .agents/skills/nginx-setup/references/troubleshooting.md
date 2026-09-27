# Troubleshooting

## First: read the status code — it says which layer failed

| Code | Meaning | Look at |
|---|---|---|
| **502** Bad Gateway | nginx reached no valid upstream: connection refused, DNS failure, or the backend crashed mid-response | Is the backend up and listening? Docker DNS stale? (`docker-dns.md`) |
| **503** Service Unavailable | No live upstreams (all failed passive health checks) **or** rate limit hit | `limit_req` config; are all backends marked down? |
| **504** Gateway Timeout | Upstream connected but didn't respond in time | `proxy_read_timeout`; a genuinely slow/hung backend |
| **413** Payload Too Large | Body exceeds `client_max_body_size` (default 1m) | Raise it on the upload route (`reverse-proxy.md`) |
| **400** Bad Request | Often a WebSocket upgrade missing HTTP/1.1 + headers, or malformed forwarded headers | `websockets.md`; the upgrade `map` |

## The diagnostic ladder (in order)

1. **Test the upstream directly**, bypassing nginx. From the nginx host/container:
   `curl -v http://127.0.0.1:3001/health` (host) or
   `docker exec <nginx> wget -qO- http://backend:3001/health`.
   Works → the problem is between nginx and the backend (config, DNS, network).
   Fails → the problem is the backend itself.
2. **Validate the config:** `nginx -t` (syntax only). If it passes but behavior is
   still wrong, **dump the effective config:** `nginx -T` shows the fully merged
   configuration nginx is actually running — invaluable for "which `location` /
   `add_header` actually won?".
3. **Read the error log:** `/var/log/nginx/error.log` (or `docker logs <nginx>`).
   The real cause is almost always there. Tell-tale lines:
   - `no live upstreams` → all backends failed passive checks.
   - `connect() failed (111: Connection refused)` → backend not listening / wrong
     port / listening on `127.0.0.1` inside its container instead of `0.0.0.0`.
   - `no resolver defined to resolve` → a variable in `proxy_pass` without a
     `resolver` directive (`docker-dns.md`).
   - `host not found in upstream` → upstream name unresolvable at start (container
     not up / wrong network / typo).
   - `upstream timed out` → raise `proxy_read_timeout`, or fix the slow backend.
4. **Check the box:** a 502 right after a deploy can be the OOM killer, a full
   disk, or file-descriptor limits — `free -h`, `df -h`, `dmesg | tail`.

## Common non-obvious causes

- **Stale upstream DNS in Docker** — the top cause of "502 only after a
  redeploy". See `docker-dns.md`.
- **Wrong Docker network** — nginx and backend not on the same network → name
  won't resolve / connection refused.
- **Backend bound to `127.0.0.1`** inside its container → unreachable from nginx;
  it must listen on `0.0.0.0`.
- **SELinux (RHEL/CentOS/Fedora/Rocky)** silently blocks nginx from making
  outbound connections → 502 with `Permission denied (13)` in the log. Fix:
  `sudo setsebool -P httpd_can_network_connect 1`.
- **`add_header` vanished on some routes** — the inheritance trap
  (`security.md`), not an nginx bug.
- **Cert path references a missing file** → nginx won't start at all (the
  chicken-and-egg; `tls-certbot.md`).

## Verify from the outside

```bash
curl -I  https://example.com            # status, redirect, and response headers
curl -Ik https://example.com            # -k: ignore cert (during setup/self-signed)
curl -I  http://example.com             # confirm the 301 → https redirect fires
```

`curl -I` reads the *live* response, so it catches header problems that config
inspection can't — e.g. a security header present in the config but dropped by a
`location` block before it reaches the browser.

## Reload safely, lint deeply

- **Reload, never restart** after config changes: `nginx -s reload` /
  `systemctl reload nginx` — reload keeps existing connections; restart drops
  them. Always `nginx -t` first.
- **Gixy** (`gixy /etc/nginx/nginx.conf`) is a security linter that finds issues
  `nginx -t` can't (the `add_header` redefinition, weak SSL, SSRF-prone patterns).
- `scripts/validate.sh` bundles `nginx -t` + `gixy` + `curl -I` into one check.
