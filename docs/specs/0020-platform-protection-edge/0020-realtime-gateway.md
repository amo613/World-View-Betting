# 0020 child. Realtime gateway limits and socket sign in

## Summary

The WebSocket gateway gets the limits spec 0012 AC-8 asked for (sockets per IP, a subscribe rate, the real client IP) and the socket sign in of AC-9. A signed in browser fetches a short lived socket ticket from the web and sends it over the socket, and private channels (a wallet's portfolio, a user's inbox) only flow to their owner. Public channels (odds, trades, the map, lifecycle) stay open to everyone without a login.

## Design

**Client IP.** On the upgrade request, by cross child contract 1: `X-Real-IP` when `X-Edge-Auth` carries a valid edge secret; without an edge (`REQUIRE_EDGE` unset), the last `X-Forwarded-For` value, else the socket peer (axum `ConnectInfo`), else `127.0.0.1`. Normalized to `ipKey` (contract 2). Private addresses are never limited. The upgrade itself checks the ban set (403 before the upgrade when banned and `bans` is `enforce`).

**Sockets per IP.** On connect the gateway adds its connection id to `ws:ip:{ipKey}` with the current time as score, drops members older than 90 s, sets the key to expire in 90 s, and counts; above 20 it closes the new socket with code 1008 and the reason `too_many_connections` (enforce) or records `would_limit` and keeps it (observe). Every ping (25 s) refreshes the member's score and the key's expiry; a clean close removes the member; a crashed instance's members age out after 90 s. This works across engine instances because the set lives in Redis.

**Per socket rules** (in process, no Redis round trip):
- At most 60 `subscribe` or `unsubscribe` messages per 10 s (a sliding window in memory per socket). A message may carry many channels (the gateway already accepts an array); it counts as one message.
- After a reconnect the web client subscribes all its channels in one message, so a redeploy of the engine or the edge never trips the rate.
- At most 64 subscriptions (kept from today).
- A text message longer than 4 KB (16 KB for an `auth` message), a binary message, or JSON that does not parse as a known command counts as abuse.
- Any breach closes with 1008 and a reason (`subscribe_rate`, `too_many_subscriptions`, `message_too_large`, `bad_message`) in enforce mode and records a `ws` event plus a member in `wsabuse:{ipKey}`; the third abuse close of one IP within 10 minutes counts as one strike (shield child).
- The mode is `ws_limits` in `protection:mode`, read at most every 5 s.

**Socket tickets** (spec 0012 AC-9, without loading Privy in the browser for it):
- `GET /api/realtime/ticket` on the web (class `social`) verifies the Privy session with `getViewer` and answers `{ ticket, exp }`, where the ticket is `base64url(payload).base64url(HMAC-SHA256(payload, SOCKET_TICKET_SECRET))` and the payload is `{ "sub": <userId>, "wallets": [<addresses>], "exp": <now + 600> }`. A signed out request gets 401.
- The client sends `{ "type": "auth", "ticket": "<ticket>" }` right after the socket opens when signed in, again after a fresh sign in, and again after `auth_expired` (fetching a new ticket first). The ticket never goes into the URL, so it never lands in access logs.
- The engine verifies the signature (constant time, accepting the current and the next secret during a rotation) and the expiry, stores the user id, the wallets and the expiry on the socket, and answers `{ "type": "auth_ok", "exp": <unix seconds> }`; a bad ticket answers the gateway's existing error frame with code 401 and the socket stays anonymous.
- Channel classes: `owner` channels are `user:{wallet}:portfolio` (served only when the wallet is in the socket's ticket) and `inbox:{userId}` (served only to that user); every other channel is `public`. A subscription to an owner channel without the right ticket answers the error frame with code 401 for that channel and is not added.
- When the ticket expires, owner subscriptions pause (no deliveries) and the gateway sends `{ "type": "auth_expired" }`; a new `auth` resumes them. Public channels never pause.

**The inbox key.** The inbox channel becomes `inbox:{userId}`. User ids contain colons (`did:privy:...`), so the channel parser takes everything after the first `inbox:` as the id instead of splitting on every colon; the web's channel pattern in `features/realtime/channels.ts` accepts the same form; `/api/me/inbox` returns the new key; the engine's alert delivery publishes to it; the HMAC inbox token code is removed from engine and web.

**Same origin.** The client uses `NEXT_PUBLIC_REALTIME_WS_URL` when it is set, else `wss://${location.host}/ws`. The variable stays set until the cut over (task 22) so pages on the web's old domain keep their socket; after it, every page connects to the edge's `/ws`. The CSP `connect-src` adds `wss://<request host>` next to `'self'`.

**Configuration.** `SOCKET_TICKET_SECRET` on web and engine (`preserve()`), validated at start on both (a missing secret stops the service, per the project's fail fast rule).

## Short rationale

Counting sockets in a Redis sorted set with heartbeat scores reuses the viewer registry pattern the gateway already runs and survives crashed instances without cleanup. A socket ticket minted by the web keeps the Privy SDK out of the page load (it loads only on a user action), avoids depending on whether the Privy cookie is readable by scripts, keeps socket messages small, and lets the engine verify a signature instead of Privy's keys; it is short lived and derived only from a verified Privy session, which is what spec 0012 AC-9 asks for. Keying the inbox by user id behind that check replaces a secret channel name that anyone holding the name could read.
