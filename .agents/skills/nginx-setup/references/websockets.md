# WebSockets & Server-Sent Events

Both keep a long-lived connection open. nginx's proxying defaults (HTTP/1.0, 60 s
read timeout, response buffering) break them, so these need deliberate handling.

## WebSockets

A WebSocket starts as an HTTP request with `Upgrade: websocket` and switches
protocol (101). nginx must pass the upgrade headers **and** speak HTTP/1.1.

The robust pattern uses a `map` so the same location works for *both* WebSocket
and normal HTTP traffic — a hard-coded `Connection "upgrade"` breaks plain
requests (and keep-alive). Put the map in the **http** context (see
`assets/snippets/ws-upgrade.conf`):

```nginx
# http { } context — declared once
map $http_upgrade $connection_upgrade {
    default upgrade;   # WebSocket request → "upgrade"
    ''      close;     # normal request    → "close"
}
```

```nginx
location /ws/ {
    proxy_pass http://backend:3001;
    proxy_http_version 1.1;                        # REQUIRED — default 1.0 breaks upgrades
    proxy_set_header Upgrade    $http_upgrade;
    proxy_set_header Connection $connection_upgrade;   # from the map, not hard-coded
    proxy_read_timeout  3600s;                     # default 60s would drop idle sockets
    proxy_send_timeout  3600s;
    include snippets/proxy-baseline.conf;          # Host, X-Real-IP, X-Forwarded-*
}
```

If the WebSocket path also passes through caching, add
`proxy_cache_bypass $http_upgrade;` so upgrades are never cached.

**Symptoms of getting it wrong:** the client's WebSocket connection fails with a
`400 Bad Request` or `426`/`502`, or connects and then drops after ~60 s of idle
(the read-timeout default). The `proxy_http_version 1.1` line is the most common
omission.

## Socket.IO

Socket.IO falls back between WebSocket and HTTP long-polling and uses its own
path. Proxy `/socket.io/` with the same upgrade block above. If you run multiple
Socket.IO backend instances, it needs sticky routing (`ip_hash`) **or** a shared
adapter (e.g. Redis) — otherwise a client's polling and socket requests hit
different nodes. Prefer the shared adapter (see `load-balancing.md` on
externalizing state).

## Server-Sent Events (SSE) / streaming / long-poll

SSE is a one-way stream of events over a normal HTTP response that stays open. The
killer here is **buffering**: nginx buffers the response by default, so the client
receives nothing until the buffer fills. Disable buffering on the streaming
location and lengthen the read timeout:

```nginx
location /events {
    proxy_pass http://backend:3001;
    proxy_http_version 1.1;
    proxy_set_header Connection "";     # keep the upstream connection alive, not "close"
    proxy_buffering off;                # stream events through immediately
    proxy_cache off;
    proxy_read_timeout 3600s;
    chunked_transfer_encoding on;
    include snippets/proxy-baseline.conf;
}
```

Some setups also send `X-Accel-Buffering: no` from the backend on SSE responses,
which tells nginx to disable buffering for that response specifically.

## Chunked / streamed responses generally

For any endpoint that streams a large or slowly-generated body (exports, LLM
token streams), the same two levers apply: `proxy_buffering off;` so bytes reach
the client as they're produced, and a generous `proxy_read_timeout` so nginx
doesn't cut a slow producer off. Leave buffering **on** everywhere else — it
protects the backend from slow clients.
