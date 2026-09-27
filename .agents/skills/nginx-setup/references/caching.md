# Proxy caching

nginx can store backend responses and serve repeats without hitting the app —
big win for hot, expensive, *safe-to-reuse* responses. The danger is caching the
wrong thing and serving stale or cross-user data.

## Setup

Declare the cache once in the **http** context (a shared-memory zone for keys +
an on-disk store for bodies):

```nginx
# http { } context
proxy_cache_path /var/cache/nginx/api
    keys_zone=api_cache:10m       # ~80,000 keys per 10 MB
    max_size=1g                   # cap the on-disk cache
    inactive=30m                  # evict entries not requested for 30 min
    use_temp_path=off;            # write straight into the cache dir
```

Then enable it on **only** the safe location:

```nginx
location = /api/reports/summary {          # exact match, GET, expensive, shared
    proxy_pass http://backend/reports/summary;
    proxy_cache api_cache;
    proxy_cache_valid 200 10m;             # cache 200s for 10 minutes
    proxy_cache_valid 404 1m;
    add_header X-Cache-Status $upstream_cache_status always;   # HIT/MISS/EXPIRED — for debugging
    include snippets/proxy-baseline.conf;
}
```

## What NOT to cache (the lesson that bites)

Cache a **specific, safe** endpoint; leave everything else uncached. If you cache
a broad `/api/`, then a POST creates a record and the next GET still serves the
**old** cached list — users see stale data, and worse, an authenticated response
cached for one user can be served to another.

Structure it so the cacheable route is an **exact** match and the rest is a
separate, uncached block:

```nginx
location = /api/reports/summary { proxy_cache api_cache; proxy_cache_valid 200 10m; proxy_pass http://backend/reports/summary; }
location /api/               { proxy_pass http://backend/; }   # everything else: no cache
```

Rules of thumb:
- Cache: GET/HEAD, public, identical for everyone, expensive to produce, changes
  slowly (product pages, reference data, static-ish JSON).
- Never cache: anything mutating (POST/PUT/DELETE — nginx won't by default),
  anything per-user/authenticated, anything that must be fresh.

## Bypass rules for auth/cookies

Skip the cache when a request is personalized, and don't store personalized
responses:

```nginx
proxy_cache_bypass $http_authorization $cookie_sessionid;   # don't SERVE from cache if set
proxy_no_cache     $http_authorization $cookie_sessionid;   # don't STORE if set
```

## Serve stale on backend trouble (resilience)

Keep serving a slightly old response while the backend errors or is slow —
smooths over blips and thundering herds:

```nginx
proxy_cache_use_stale error timeout updating http_500 http_502 http_503 http_504;
proxy_cache_background_update on;
proxy_cache_lock on;      # collapse concurrent misses into one backend request
```

## In Docker: the cache dir must be a volume

`proxy_cache_path` writes to disk inside the container; without a volume the
cache is lost on every recreate (and the path in `proxy_cache_path` must match the
mount):

```yaml
services:
  nginx:
    volumes:
      - nginx_cache:/var/cache/nginx
volumes:
  nginx_cache:
```

## Verify

`curl -I` the endpoint twice and watch `X-Cache-Status`: first `MISS`, then `HIT`.
If it never becomes `HIT`, a `Set-Cookie` or `Cache-Control: no-store` from the
backend, or a bypass condition, is preventing storage.
