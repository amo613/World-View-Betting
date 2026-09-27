# 0020 child. Shield, strikes and bans

## Summary

ModSecurity with the OWASP Core Rule Set inspects every request at the edge and recognizes attack patterns (SQL injection, XSS, path traversal, remote code probes); our own rules add honeypot paths and known scanner tools. Every match reaches the engine as a security event; five strikes in ten minutes, or one honeypot hit, bans the IP, first for an hour, then for a day. The edge asks the engine before each request whether an IP is banned. The admin console shows all of it and switches it between observe and enforce.

## Design

**CRS setup.** The image's variables: `PARANOIA=1`, `BLOCKING_PARANOIA=1`, `ANOMALY_INBOUND=5` (the default inbound threshold), `ALLOWED_METHODS="GET HEAD POST OPTIONS DELETE"` (the CRS default forbids `DELETE`, which watch areas, push and the admin tab use), `MODSEC_RULE_ENGINE=DetectionOnly` until the switch to `On`, the audit log in JSON for relevant transactions only (`SecAuditEngine RelevantOnly`, `SecAuditLogFormat JSON`) written to a file for the forwarder, request body inspection on with a 256 KB limit matching the edge body limit, response body inspection off (`SecResponseBodyAccess Off`, so map JSON and the WebSocket upgrade are never buffered) and therefore no outbound threshold. Static asset locations run with `modsecurity off`. Paranoia level 1 is the CRS setting built to have almost no false positives on normal sites; higher levels come later only if the event log shows attacks slipping through.

**Exclusions** (`infra/edge/modsecurity/REQUEST-900-EXCLUSION-RULES-BEFORE-CRS.conf` and `RESPONSE-999-EXCLUSION-RULES-AFTER-CRS.conf`). Written narrowly, per path and per argument, never by switching a whole rule off everywhere:

| Path | Excluded from | Why |
|---|---|---|
| `POST /api/chat/rooms/*/messages` | SQLi and XSS rules on the `body` argument | chat is free text; React renders it escaped and the CSP blocks inline script |
| `POST /api/markets/create`, `POST /api/markets/free-form` | SQLi and XSS rules on question, rules and description fields | market questions contain words like "select", "drop" or "union" |
| `POST /api/markets/*/hints` | the same on the hint text and URL | evidence links and quotes |
| `POST /api/tx/build`, `POST /api/tx/execute` | rules that misread base64 transaction bytes | signed transactions are opaque base64 |
| `POST /api/rpc` | rules that misread JSON RPC parameters | base58 and base64 account data |
| `POST /api/push` | rules on the subscription keys | base64url keys |
| `GET /api/geocode`, market search | SQLi rules on `q` | place names and questions |
| `POST /api/mcp` | rules on JSON RPC arguments that are search text | tool arguments are free text |
| `GET /` with `privy_oauth_code` and `privy_oauth_state` | rules on these two arguments | the Privy sign in return carries opaque codes |

The exact CRS rule ids per row come from the observe period: each row is added only when the event log or the false positive corpus shows the match, and each addition gets a corpus line that proves it.

**Own rules** (`infra/edge/modsecurity/gev-rules.conf`, ids in the 9,500,000 range reserved for local rules):
- Honeypots: `/wp-admin`, `/wp-login.php`, `/xmlrpc.php`, `/.env`, `/.git/`, `/phpmyadmin`, `/pma`, `/server-status`, `/actuator`, `/cgi-bin/`, `/vendor/phpunit`, `/.aws/`, `/config.php` and their variants. The platform serves none of these, so a request for one is a scanner. Tag `honeypot`.
- Scanner user agents: sqlmap, nikto, masscan, zgrab, nuclei, dirbuster, gobuster, feroxbuster, wpscan, acunetix, nessus, openvas, whatweb, and a request whose user agent is only `curl` or `python-requests` hitting a honeypot. Tag `scanner`.
- Empty user agent on `/api/`: tagged `no_agent` for the app class switch (not a strike).
The start script renders these rules from `EDGE_MODE`: in `observe` they only log (`pass,log`); in `enforce` they carry `ctl:ruleEngine=On,deny,status:403`, so they block even while the CRS itself still runs `DetectionOnly`.

**Getting matches to the engine.** The engine needs every match to count strikes, in both modes. A small forwarder, started by the edge's entrypoint and restarted when it dies, reads two files: the JSON audit log (every transaction with a rule match) and the JSON access log lines whose limit status is `REJECTED` or `REJECTED_DRY_RUN`. It posts them in batches every second to `http://engine.railway.internal:8080/internal/shield-hit` with the edge secret, stamping each entry's mode: `EDGE_MODE` for own rules and edge limits, the audit entry's rule engine state (`DetectionOnly` means observe) for CRS rules. ModSecurity's own HTTP audit target is not used: it posts from the NGINX worker and would stall the edge during a scan, and it cannot add the edge secret. Losing entries during a forwarder restart costs strikes, never a block. The engine accepts only requests with a valid `X-Edge-Auth` (404 when no secret is set), reads the client IP, rule ids, tags, path, method and mode, and records the events (dedup per contract 5).

**Strikes and bans** (engine, `apps/engine/src/protection/bans.rs`, pure core tested with a fixed clock):
- A strike is an audit entry containing CRS rule 949110 (the inbound anomaly score reached the threshold; a would block in observe), a match of one of our scanner rules, or the third WebSocket abuse close within 10 minutes (`wsabuse:{ipKey}`). Matches below the threshold are events, not strikes. Strikes land in `strikes:{ipKey}` (members older than 10 minutes dropped on each write). Private, unique local, loopback and link local addresses never get strikes.
- 5 strikes within 10 minutes ban: level 1 (1 hour), or level 2 (24 hours) when `offenses:{ipKey}` shows a ban in the last 30 days.
- A honeypot hit bans at once with the same level rule.
- A ban writes `ban:ip:{ipKey}` and the `bans` index, increments `offenses:{ipKey}`, and records a `ban` event. Nothing bans an IP in `protection:allow` or a private address.
- In observe mode (`bans` field) the same logic records `would_ban` and writes no ban key. A manual ban from the admin tab always writes the ban, whatever the mode.

**The gate.** The edge runs `auth_request /_gate` on every proxied location except `/healthz` and the static asset locations. `/_gate` is internal, runs with `modsecurity off` and `proxy_pass_request_body off`, proxies to `engine/internal/gate` with the client IP and the edge secret, caches 204 and 403 answers 30 s per `$remote_addr`, uses a 100 ms connect and 200 ms read timeout, and sets `proxy_intercept_errors on` with `error_page 500 502 503 504 = @gate_open`, where `@gate_open` returns 204 and is never cached (fail open: `auth_request` would otherwise turn a timeout into a 500). `auth_request_set $ban_until $upstream_http_x_ban_until` carries the ban end. The engine answers 204 when the IP (as `ipKey`) has no ban, 403 with `X-Ban-Until` when it has one. The edge's `error_page 403` answers `{ "error": "banned", "until": <$ban_until> }` when `$ban_until` is set and `{ "error": "blocked" }` otherwise (a ModSecurity or own rule block). The build fails if the image's NGINX lacks the `auth_request` module (checked with `nginx -V`). Unbanning takes effect within 30 s at the edge and at once in the app.

**The app side.** `protect()` in the web and the socket handshake in the engine look up `ban:ip:{ipKey}` too, so a ban holds when the edge is bypassed (local, tests) or its cache is stale.

**Security events.** Every layer writes contract 5 events to the stream `sec:events` (`XADD` with `MAXLEN ~ 10000`, and a daily trim of entries older than 7 days), at most one per subject, rule and window, increments `sec:count:{YYYYMMDD}` for `rule|cls|status` (8 day expiry) and `sec:top:{YYYYMMDD}` for the IP (7 day expiry). The edge's limit rejections arrive through the forwarder as `limit` events with layer `edge`.

**Break glass.** `scripts/protection-unban.ts <ip>` connects to Redis through the Railway public URL, deletes `ban:ip:{ipKey}`, removes it from `bans`, records an `unban` event, and waits 30 s for the edge cache; it is how the engineer frees their own address when the gate blocks the admin tab, and how the live acceptance script unbans its probe.

**Admin Protection tab** (`apps/web/features/admin/protection/`, requireAdmin on every route):

| Route | Method | Inputs | Output |
|---|---|---|---|
| `/api/admin/protection` | GET | `day` (default today), `kind`, `layer`, `mode` | active bans, top IPs of the day, the latest 200 matching events, counts per rule, class and status for the day (`sec:count`), current modes (app from Redis, edge from `/healthz/deep`), allowlist |
| `/api/admin/protection/bans` | POST | `ip`, `hours` (1 to 720), `reason` | the ban |
| `/api/admin/protection/bans` | DELETE | `ip` | done; removes the ban key and index entry |
| `/api/admin/protection/allow` | POST, DELETE | `ip` (an address or an IPv6 /64) | the allowlist |
| `/api/admin/protection/mode` | POST | `layer` (`web_limits`, `ws_limits`, `bans`), `mode` | the modes |

Each admin action records an `admin` event with the admin's user id. The tab shows the edge modes (read from the edge's `/healthz/deep` answer) read only, with the note that switching them is a redeploy. IPs are shown in full to the admin; the tab never exposes them to anyone else.

## Short rationale

The CRS is the maintained open standard for recognizing attack patterns, so we tune exclusions instead of writing signatures. Counting strikes before banning keeps a single false positive from locking anyone out, while honeypots are unambiguous and ban at once. The gate keeps NGINX free of Redis and Lua: the engine, which already holds Redis and is fast, answers one tiny question per IP, cached at the edge, and failing open means an engine restart never takes the site down.
