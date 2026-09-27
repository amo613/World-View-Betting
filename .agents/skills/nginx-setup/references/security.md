# Security & hardening

## The `add_header` inheritance trap (the silent one)

`add_header` does **not** merge across blocks. If a `location` (or nested
`server`) defines **any** `add_header`, it **discards every `add_header`
inherited from its parent** — not the matching one, *all* of them. No warning, no
log. This is how sites end up with security headers on most pages but missing on
"just one route" — exactly where an app also sets its own header.

```nginx
server {
    add_header X-Frame-Options "SAMEORIGIN" always;
    add_header X-Content-Type-Options "nosniff" always;

    location /api/ {
        add_header X-Custom "v" always;   # ← X-Frame-Options and nosniff are now GONE here
    }
}
```

Three ways to handle it:

1. **Repeat every header** in each block that adds one. Verbose but portable;
   leave a comment that the repetition is load-bearing.
2. **`add_header_inherit merge;`** (nginx ≥ 1.29.3) makes nested blocks merge
   instead of replace. Cleanest — but check `nginx -v` first; most distro
   packages are older.
3. **`more_set_headers`** from the `headers-more` module — merges naturally, can
   set headers on error responses, and can override an upstream's header.

**`always` matters.** Without it, `add_header` is skipped on 4xx/5xx responses —
so your error and "starting up" pages ship with no protection headers. Add
`always` to every security header.

**The double-header trap.** If the backend *also* sets, say, `X-Frame-Options`,
the client receives two contradictory values and browsers treat that as *no*
directive. When fronting apps you don't control, conditionally add only if the
upstream didn't, via a `map` on `$upstream_http_x_frame_options` (or use
`more_set_headers`, which overrides).

## The security header set

Put these in `assets/snippets/security-headers.conf` and `include` it (mind the
inheritance rule above):

```nginx
server_tokens off;   # hide the nginx version in the Server header and error pages

add_header X-Content-Type-Options "nosniff" always;
add_header X-Frame-Options "SAMEORIGIN" always;           # or DENY if never framed
add_header Referrer-Policy "strict-origin-when-cross-origin" always;
add_header Permissions-Policy "geolocation=(), microphone=(), camera=()" always;
# HSTS lives in the TLS config (tls-certbot.md), not here.
```

**Content-Security-Policy is deliberately omitted from the default set.** CSP must
be tailored to what your app actually loads — a blanket `default-src 'self'`
breaks any external CDN, font, analytics, or embed and blanks the page. Only add
CSP when you can enumerate the app's sources (and for inline scripts, generate a
per-request nonce). Adding a wrong CSP is worse than none.

## Hide the backends — the boundary the config can't replace

- **Don't publish backend ports.** In Compose, use `expose:` (network-internal),
  **not** `ports:` (published to the host/internet), for the app, DB, and any
  admin UI once nginx fronts them. Otherwise the "security layer" is trivially
  bypassed by hitting `:3001` directly.
- **Admin UIs are never public.** mongo-express, pgAdmin, Adminer, dashboards —
  behind auth and network-restricted, or not exposed at all.
- **Reject unknown hosts / direct-IP hits** with a catch-all default server that
  drops the connection without replying:
  ```nginx
  server {
      listen 80 default_server;
      listen 443 ssl default_server;   # needs a (any) cert to bind 443
      server_name _;
      ssl_reject_handshake on;         # nginx ≥ 1.19.4, for the 443 block
      return 444;                      # closes the connection, no response
  }
  ```
- **The firewall is the real boundary.** `ufw` / cloud security groups: allow only
  80/443 (and SSH) inbound to the public host. nginx rules are defense in depth,
  not a substitute.

## Real client IP behind a CDN / proxy

When Cloudflare / a load balancer / a CDN connects to your origin first,
`$remote_addr` is *their* IP — so logs, rate limits, and `deny` rules all point at
the proxy. Restore the real IP with the `realip` module, **trusting the header
only from the proxy's ranges**:

```nginx
# Cloudflare (keep the range list updated from cloudflare.com/ips):
set_real_ip_from 173.245.48.0/20;
set_real_ip_from 103.21.244.0/22;
# ... all Cloudflare ranges ...
real_ip_header CF-Connecting-IP;        # or X-Forwarded-For for a generic proxy/LB
```

**Security-critical:** this is a trust decision, not just logging. If your origin
is **still directly reachable**, an attacker can spoof `X-Forwarded-For` /
`CF-Connecting-IP` and bypass your rate limits and IP bans. So: restrict the
origin firewall to the CDN's ranges (close the direct path) **and** only
`set_real_ip_from` addresses you actually trust. Getting the network boundary
right comes first; the header trust second.

## Lint the config

Run **Gixy** (`gixy`, the nginx security linter) against the assembled config — it
catches the `add_header` redefinition trap, weak SSL, and other misconfigurations
that `nginx -t` (syntax only) won't. `scripts/validate.sh` runs it if present.
