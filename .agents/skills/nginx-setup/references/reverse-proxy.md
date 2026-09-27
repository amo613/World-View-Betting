# Reverse proxy

The core job: nginx receives every request and forwards it to one or more
backends, adding TLS, caching, and headers along the way. This file covers the
routing rules and the header baseline that most tutorials get wrong.

## The `proxy_pass` trailing slash — the rule that causes most 404s

Whether nginx **rewrites the path** depends entirely on whether `proxy_pass`
contains a URI (anything after `host:port`, *including a bare `/`*).

- **No URI** (`proxy_pass http://backend:3001;`): the original request URI is
  forwarded **unchanged**. A request to `/api/users` reaches the backend as
  `/api/users`.
- **Has a URI** (`proxy_pass http://backend:3001/;`): nginx **strips the part
  that matched the `location`** and replaces it with the URI. With
  `location /api/`, a request to `/api/users` reaches the backend as `/users`.

```nginx
# Backend already expects /api/users → forward as-is, NO trailing slash:
location /api/ { proxy_pass http://backend:3001; }      # → /api/users

# Backend expects /users (no /api prefix) → strip it, WITH trailing slash:
location /api/ { proxy_pass http://backend:3001/; }     # → /users
```

Decide by what the backend actually expects. When unsure, prove it: point at a
path-echo endpoint or read the backend's access log — guessing the slash is
slower than checking once.

**Gotcha — a bare mismatch concatenates.** `location /api { proxy_pass
http://backend:3001; }` (no trailing slash on either) forwarding `/api/users`
sends `/api/users`, but subtle prefix mismatches can produce `/apiusers`. Keep
the trailing-slash state consistent between `location` and `proxy_pass`.

**Gotcha — regex locations can't carry a URI.** With `location ~ ^/foo/(.*)`,
nginx has no static prefix to strip, so `proxy_pass http://backend/$1;` with
variables is required, and captured variables are URL-**decoded** (re-encode with
`set` if the path may contain reserved characters). If you use a variable in
`proxy_pass`, you also lose automatic prefix stripping — handle the path
explicitly with `rewrite`.

## The header baseline — non-negotiable on every `proxy_pass`

Without these, the backend sees only nginx's address. Logging, rate limits,
audit trails, redirect URLs, and `secure`-cookie decisions all break. Keep them
in a snippet and `include` it in every proxying `location` (see
`assets/snippets/proxy-baseline.conf`):

```nginx
proxy_set_header Host              $host;
proxy_set_header X-Real-IP         $remote_addr;
proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;  # appends, keeps chain
proxy_set_header X-Forwarded-Proto $scheme;                     # http vs https
proxy_set_header X-Forwarded-Host  $host;
```

The backend framework must be told to trust these (e.g. Express `trust proxy`,
Django `SECURE_PROXY_SSL_HEADER`) or it still won't see the real scheme/IP.

## Single-page apps (React / Vue / Svelte builds)

An SPA serves one `index.html` and does client-side routing. Deep links like
`/dashboard/settings` are **not** files on disk, so a naive config 404s on
refresh. Fall back to `index.html`:

```nginx
location / {
    root  /usr/share/nginx/html;
    try_files $uri $uri/ /index.html;   # unknown paths → index.html, SPA routes it
}
```

Hashed build assets can be cached hard; `index.html` must not be, or users get a
stale shell after a deploy:

```nginx
location = /index.html { add_header Cache-Control "no-store" always; }
location /assets/      { expires 1y; add_header Cache-Control "public, immutable"; }
```

(Note the `add_header` inheritance trap — see `security.md` — when you add
per-location headers alongside a server-level security header set.)

## Splitting one domain across several backends by path

The common shape: SPA at `/`, API at `/api`, an admin tool at `/admin`.

```nginx
location /        { proxy_pass http://frontend:3000; }
location /api/    { proxy_pass http://backend:3001/; }
location /admin/  { proxy_pass http://admin:8081/; }
```

**Gotcha — apps that assume they live at `/`.** A tool proxied under a sub-path
(`/admin`) but hard-coded to build links/asset URLs from `/` will break: its CSS
and JS 404. Two fixes, in order of preference:

1. Tell the app its base path via its own config/env (e.g. mongo-express:
   `ME_CONFIG_SITE_BASEURL=/admin/`; most frameworks have a "base href" /
   "public path" setting). This is an application concern, not an nginx one.
2. Only if the app can't be told: rewrite its responses with `sub_filter`
   (fragile; last resort).

## Timeouts, body size, buffering (defaults bite)

nginx defaults are conservative and cause avoidable errors:

```nginx
client_max_body_size 25m;      # default 1m → uploads over 1 MB return 413
proxy_connect_timeout 5s;
proxy_send_timeout   60s;
proxy_read_timeout   60s;      # default 60s → long backend responses return 504
```

For streaming / SSE / long-poll, disable response buffering on that location
(`proxy_buffering off;`) — see `websockets.md`. For everything else, leave
buffering on (it shields the backend from slow clients).

## Keep-alive to upstreams (a common, cheap win)

By default nginx opens a fresh TCP connection to the backend per request. Reuse
them:

```nginx
upstream backend {
    server backend:3001;
    keepalive 32;                 # idle connections to keep open
}
server {
    location /api/ {
        proxy_pass http://backend/;
        proxy_http_version 1.1;   # required for keepalive
        proxy_set_header Connection "";   # clear the "close" default
        include snippets/proxy-baseline.conf;
    }
}
```

Note `proxy_set_header Connection ""` here conflicts with the WebSocket
`Connection "upgrade"` — if the same location serves both, use the upgrade `map`
from `websockets.md` instead.

## In Docker, `localhost` is a trap

Inside the nginx container, `localhost` / `127.0.0.1` means the **nginx container
itself**, not your app. Use the Compose **service name** (`http://backend:3001`)
and read `docker-dns.md` for the DNS re-resolution that keeps it working across
restarts.
