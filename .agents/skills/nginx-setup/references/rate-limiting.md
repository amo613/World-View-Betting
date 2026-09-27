# Rate limiting

nginx uses a leaky-bucket limiter. The default behavior rejects legitimate
traffic; the correct config allows normal bursts while still stopping abuse.

## Setup

Declare a zone in the **http** context (keyed on client IP), then apply it:

```nginx
# http { } context
limit_req_zone $binary_remote_addr zone=api_limit:10m rate=10r/s;
#              ^ 4 bytes/IPv4, ~160k IPs per 10 MB      ^ sustained average
```

```nginx
location /api/ {
    limit_req zone=api_limit burst=20 nodelay;   # see below — burst+nodelay is the point
    limit_req_status 429;                         # 429 Too Many Requests (default is 503)
    proxy_pass http://backend/;
    include snippets/proxy-baseline.conf;
}
```

## Why bare `limit_req` is wrong, and what `burst`/`nodelay` do

- **`limit_req zone=api_limit;` (no burst):** rejects any request arriving before
  the bucket leaks. At `10r/s` the bucket leaks one slot per 100 ms, so a page
  that fires two requests 10 ms apart gets the second one **503'd**. Correct for
  brute-force login protection, catastrophic for normal browsing or API batching.
- **`burst=20` (no nodelay):** excess requests are **queued and delayed** to the
  leak rate instead of rejected. But the 20th queued request waits up to ~2 s —
  users experience it as the app hanging, and clients may time out. The delay
  shows up in `$request_time`, not `$upstream_response_time`, which misleads you
  into blaming the backend.
- **`burst=20 nodelay` (use this):** excess requests are forwarded **immediately**
  (no artificial delay) while still consuming bucket slots; only requests beyond
  the burst capacity are rejected. This absorbs real bursts and still caps abuse.
- **`burst=20 delay=8`** (nginx ≥ 1.15.7): a middle ground — first 8 excess served
  immediately, the rest delayed, then rejected. Use when you want light smoothing.

Return **429**, not the default 503, for APIs — 429 means "you're rate-limited"
(clients/back-off logic understand it) vs 503 "service unavailable" (looks like an
outage).

## The caveat behind a CDN / proxy

If nginx is behind Cloudflare / a load balancer, `$binary_remote_addr` is the
**proxy's** IP — so *every* user shares one bucket and you rate-limit the whole
site at once. Restore the real client IP **first** (`realip` module — see
`security.md`), then the zone keys on the actual visitor. And remember the
spoofing risk: without a locked-down origin firewall, `X-Forwarded-For` can be
forged to dodge the limit.

## Connection limits (complementary)

`limit_req` caps request *rate*; `limit_conn` caps concurrent *connections* per
key (useful against slow-loris-style abuse and download hogs):

```nginx
limit_conn_zone $binary_remote_addr zone=conn_limit:10m;
location / { limit_conn conn_limit 20; }
```

## Tuning & observability

- Different limits for different routes: a strict zone on `/login`
  (`rate=5r/m`), a looser one on `/api/`. You can apply several `limit_req`
  directives; the most restrictive wins.
- `limit_req_log_level warn;` logs throttling as warnings; the log line's
  `excess` value shows how far over the limit a client is.
- Zone sizing: `10m` ≈ 160k IPv4 states — plenty for most sites; size up only for
  very large unique-IP volumes.
