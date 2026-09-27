# 0012. Realtime and scale hardening

**Date**: 2026-09-20
**Status**: In Progress

## Summary

This adds the live push layer and the scale hardening the earlier specs deferred to it. A client facing WebSocket layer fans one upstream source per channel out to every viewer, so a page full of people watching a market costs one upstream stream, not one per person. Clients get a snapshot when they subscribe, then live deltas, best effort, because the real truth stays on chain plus the poll mirror (spec 0004). The engine runs as one instance on devnet but is built to scale out by instance count, and it hardens the parts that must survive thousands of markets: a viewer aware scheduler (closing the loop spec 0006 left open), multi lane RPC so a keeper storm cannot starve user actions, and a batched incremental mirror.

## Requirements

**User stories**:
- As a bettor, I want the odds, my positions, and a market's activity to update live without a refresh, so trading feels immediate.
- As the product, I want a page full of viewers on a hot market to cost one upstream stream, and thousands of open markets to update within a fixed request budget, so the system stays cheap at scale.
- As the team, I want to run one engine on devnet but scale out by adding instances later without a rewrite, and to see from metrics when that moment arrives.

**Acceptance criteria** (the contract):
- **AC-1**: A client facing WebSocket layer fans one upstream source per channel out to all its subscribers, so N viewers of a market cost one upstream stream and one mirror read path, not N.
- **AC-2**: The client subscribes to channels with a fixed key grammar: `market:{id}:odds`, `market:{id}:trades`, `market:{id}:lifecycle`, `market:{id}:viewers`, `user:{id}:portfolio`, `user:{id}:lp`, and `map:{layer}:{tile}` (a discrete slippy map tile z/x/y, never a raw per viewer bounding box, so overlapping viewports share channels). Each channel is either a state channel, whose value supersedes the one before it (odds and reserves, viewer count, portfolio, LP and earnings, a map tile's layer state), or an event channel, whose every message is distinct and kept (the trade feed, lifecycle transitions). Every message has a typed schema generated for the web client (ts-rs), matching the shared crate boundary from spec 0001. The channel catalog in the feature design lists each channel's kind, auth, and source.
- **AC-3**: On subscribe the client first receives a version stamped snapshot (from the mirror's write through Redis cache), then version stamped deltas, and it discards any delta at or below the snapshot version, so it never applies a delta to an unknown or older base. On a state channel, rapid updates conflate to the latest (a newer value supersedes the one before it); an event channel (trades, lifecycle) never conflates, every message is delivered in order. On reconnect the client re subscribes and gets a fresh snapshot. There is no missed update guarantee, because the on chain state plus the poll mirror (spec 0004) are the source of truth. The monotonic version is the Solana finalized slot for on chain derived channels and a per channel sequence for registry derived channels.
- **AC-4**: The fan out is Redis publish and subscribe backed and the WebSocket gateway is stateless: no client is pinned to one instance for correctness. The engine splits into two roles, a stateless gateway (N replicas, scales with viewers) and a single active worker (keeper, scheduler, mirror, factory, guarded by a Redis lease), so it runs as one process both roles on devnet and scales out by running more gateway replicas behind the platform load balancer (Railway) plus one worker, not a rewrite. See the deployment topology in the feature design.
- **AC-5**: WebSocket subscriptions maintain a viewer interest registry in Redis that feeds the spec 0006 scheduler's priority and adaptive interval: an open or watched market or map layer marks its bound sources due sooner and refreshes fastest, and interest decays to baseline when the last viewer leaves. This supplies the viewer signal spec 0006 left to this feature.
- **AC-6**: Each market channel carries a lightweight live viewer count derived from the registry, pushed like any other value; it is display only and never a pricing or settlement input.
- **AC-7**: Each connection has a bounded send queue. On a state channel a slow consumer's updates conflate to the latest; on an event channel the server never silently drops a message, it keeps delivering within the queue bound and, once the consumer falls too far behind, disconnects it with a gap signal so it reconnects and re snapshots. One slow client never blocks the fan out or other clients.
- **AC-8**: An own limiter (Redis, consistent with the faucet's Postgres limiter, not a third party) enforces max connections per IP, max subscriptions per connection, a subscribe rate limit, and heartbeat with an idle timeout; abusive or dead connections are dropped. The per IP limit uses the real client IP from the trusted proxy's forwarded header (`X-Forwarded-For` or `X-Real-IP`), not the socket peer, so it still works behind a load balancer.
- **AC-9**: A socket authenticates with the client's Privy session (a short lived token). The gateway maps the channel key to one of three auth classes: `owner` (a `user:{id}:*` channel, served only when the authenticated subject equals `{id}`), `authenticated` (any signed in socket, used by the chat and presence channels spec 0013 adds), and `public` (every other channel, read only), so anonymous visitors can still watch odds, trades, viewer count, lifecycle, and map. If the token expires mid socket, the socket stays open and public channels keep flowing, but new `owner` and `authenticated` subscriptions are refused and open ones pause until the client re authenticates.
- **AC-10**: The engine uses three keeper Helius RPC lanes by operation class, each with its own rate limit, exponential backoff, and failover: (1) market lifecycle writes (open_market, resolve, void, force_void), (2) permissionless cranks and batch settlement (claim cranks, credit_creators, orphan sweep), and (3) mirror reads (batched getMultipleAccounts plus the program logs subscription). The web app keeps its separate user submit lane from spec 0001 (a distinct key in a distinct service), so a keeper storm on the engine's lanes cannot starve a user's trade submission; user facing data reads cost no RPC, because they are served from the fan out snapshot cache.
- **AC-11**: The mirror indexer (spec 0004) discovers which accounts changed from the program logs subscription at finalized commitment (a user trade is submitted by the web app per spec 0001, so the engine learns of it from the finalized logs, not from having sent it), reads those touched accounts in batches (getMultipleAccounts), advances the spec 0002 sync cursor, and publishes version stamped deltas to Redis; a slow cursor based reconciliation sweep backstops any missed log. Reading up to about ten thousand markets never re reads every account each tick.
- **AC-12**: The engine's RPC lanes (mirror reads plus keeper writes) respect one RPC request budget with per lane caps; the free feed budget stays owned by spec 0006 (its per source limits), and this feature only supplies the viewer signal that reprioritizes it. Watched markets get the fastest mirror cadence within the RPC budget, and it holds at the target scale (about ten thousand markets, a thousand or more concurrent viewers) because reads are incremental and batched and viewers cost no RPC; see the budget sizing in the feature design.
- **AC-13**: Active map layers in the visible viewport receive live updates over the fan out (conflict events, ships, flights), scoped to bounding box plus active layer channels; static and large layers keep the viewport load path from specs 0005 and 0006; leaving the viewport or disabling a layer unsubscribes.
- **AC-14**: The engine exposes scale metrics: live connection count, subscriptions per channel, fan out ratio (subscribers over upstreams), conflated and dropped message counts, per lane RPC utilization and backoff or error rate, scheduler budget saturation, push latency, and snapshot build time, enough to see when to add an instance.
- **AC-15**: On an engine redeploy or a dropped connection, clients reconnect with jittered exponential backoff, re subscribe, and get fresh snapshots; the reconnect herd is bounded so a restart does not stampede the engine. A gateway drains gracefully on shutdown (stops accepting new sockets, lets clients reconnect elsewhere) and reports readiness on `/healthz` so the load balancer routes only to ready instances. This is the devnet mitigation of the spec 0001 single instance failure point; true multi instance failover is the later scale out step.

## Options considered

Reasoning and alternatives: see [rationale.md](rationale.md).

## Decision

**Chosen option**: Option 1: A Redis publish and subscribe backed, stateless WebSocket fan out with snapshot then delta channels, a viewer interest registry feeding the scheduler, and multi lane batched RPC, designed to scale out by instance count.

**Implementation skills**: `axum-web-framework` (`manutej/luxor-claude-marketplace`, `.agents/skills/axum-web-framework/`) · `solana-dev` (`solana-foundation/solana-dev-skill`, `.agents/skills/solana-dev/`)

## Rationale

Reasoning: see [rationale.md](rationale.md).

## Feature design

**Data model sketch**:
Realtime state is ephemeral and lives in Redis, not new SQL tables, so this feature needs no migration.
- Redis: one publish and subscribe channel per channel key; a viewer interest registry keyed `viewers:market:{id}` (a sorted set whose members are live connection ids scored by last heartbeat), and the equivalent per map tile, so an entry expires when its heartbeat lapses and a periodic reaper drops lapsed members, and a crashed instance or an ungraceful disconnect can never leave a market falsely hot; per channel conflation buffers holding only the latest value for state channels; rate limiter counters (connections per IP, subscriptions per connection, subscribe rate); and the mirror's write through snapshot cache (latest reserves, odds, positions, LP values per market or user), populated by the mirror on each delta so a reconnect reads warm Redis rather than Postgres, with a TTL only as a safety net and a single flight rebuild on a cold key. The spec 0006 scheduler reads the live viewer count under the same `viewers:market:{id}` key schema.
- Reuses spec 0002 tables as the source the snapshot is built from: `markets`, `market_outcomes`, `positions`, `trades`, `price_ticks`, `lp_positions`, and the sync cursor the incremental mirror advances. No new persistent tables. Scale metrics go to the observability sink (AC-14), not a domain table.

**State transitions**:
- Connection: `connecting` → `authenticated` (or anonymous, public channels only) → `subscribed` → (`live` ⇄ `conflating` ⇄ `lagging`) → `draining` → `closed`. A connection that stays `lagging` past the queue bound is dropped from `draining`.
- Subscription (per channel): `requested` → `snapshot_sent` → `live` → `unsubscribed`. A delta is never sent before `snapshot_sent`.

**API surface** (a WebSocket message protocol plus two service HTTP endpoints):
| Endpoint | Method | Key inputs | Key outputs | Auth | Key errors |
|---|---|---|---|---|---|
| `/ws` | GET (upgrade) | `Privy token` (opt, for user channels) | upgraded socket | Privy token or anonymous | 401 bad token, 429 too many connections |
| client to server `subscribe` | msg | `channel:string` | `snapshot` then `delta` stream | per channel | 403 not owner, 404 unknown channel, 429 too many subscriptions |
| client to server `unsubscribe` | msg | `channel:string` | subscription ends | per channel | 404 not subscribed |
| client to server `ping` | msg | none | `pong` | none | idle timeout closes the socket |
| server to client `snapshot` | msg | none | `channel`, full `state`, `version` (slot or seq) | n/a | client re snapshots on reconnect |
| server to client `delta` | msg | none | `channel`, `patch` or latest value, `version` | n/a | discarded if `version` at or below the snapshot; state deltas conflate, event deltas never drop |
| server to client `viewer_count` | msg | none | `market`, `n` | n/a | display only |
| `GET /healthz` | GET | none | liveness | none | 503 not ready |
| `GET /metrics` | GET | none | the AC-14 scale metrics | service scoped | 403 outside the service |

**Channel catalog** (the fixed key grammar, its kind, and who may read it):
| Channel key | Kind | Auth | Carries | Source |
|---|---|---|---|---|
| `market:{id}:odds` | state | public | reserves and marginal prices | mirror (specs 0004, 0010) |
| `market:{id}:trades` | event | public | each new trade | `trades` rows (spec 0002) |
| `market:{id}:lifecycle` | event | public | open, resolved, voided transitions | `resolutions`, `markets` (spec 0007) |
| `market:{id}:viewers` | state | public | live viewer count | viewer registry (this spec) |
| `user:{id}:portfolio` | state | owner | positions, unrealized and realized profit and loss | `positions`, `price_ticks` (spec 0010) |
| `user:{id}:lp` | state | owner | LP value, net asset value, earnings | `lp_positions`, net asset value (spec 0011) |
| `map:{layer}:{tile}` | state | public | active layer features in a discrete tile | adapters (specs 0005, 0006) |

Spec 0013 adds `authenticated` class channels (`chat:{room}` events, `presence:{room}` state) for the chat and social layer; they are not public and require any signed in socket.

**Value sourcing**:
| Action | Value produced / displayed | Source |
|---|---|---|
| Snapshot on subscribe | latest reserves, odds, positions, LP values | the mirror's Redis snapshot cache, built from the spec 0002 tables at finalized commitment via the spec 0004, 0010, 0011 read paths |
| Live odds or reserves delta | the new price and reserves | the spec 0004 mirror, published after a finalized trade |
| Trade feed | each new trade | `trades` rows mirrored (spec 0002) |
| Portfolio and profit and loss delta | position value, unrealized and realized profit and loss | `positions` plus `price_ticks`, the spec 0010 read path |
| LP and earnings delta | LP position value, net asset value, earnings | `lp_positions` plus net asset value, the spec 0011 read path |
| Market lifecycle | resolved or voided state | `resolutions` and `markets` rows (spec 0007) |
| Viewer count | approximate number watching a market | the Redis viewer interest registry, deduped by connection per market (this spec) |
| Scheduler priority | which sources are due soonest | the viewer interest registry feeds the spec 0006 scheduler |
| Discover touched accounts | which market accounts changed | the program logs subscription at finalized commitment (spec 0004 mirror), backstopped by the spec 0002 sync cursor sweep |
| Populate the snapshot cache | the warm snapshot | write through by the mirror on each delta, single flight rebuild on a cold key |
| Per user channel authorization | the owner of a portfolio or LP channel | the Privy session subject (user id) on the socket (AC-9) |
| Map live events | conflict events, ships, flights in view | the spec 0005 and 0006 adapters publish to the discrete `map:{layer}:{tile}` channels covering the viewport |

**Key invariants**:
- One upstream per channel; adding subscribers never adds upstreams.
- The gateway is stateless; correctness never depends on which instance a client connects to.
- The on chain state plus the poll mirror are the source of truth; a pushed value is a fast cache, never authoritative, and never a settlement or pricing input.
- Every snapshot and delta carries a monotonic version; a snapshot precedes any delta, and a client discards a delta at or below the snapshot version, so it never applies one to an unknown or older base.
- Conflation applies only to state channels and only ever drops a superseded intermediate value, never the latest; an event channel (trades, lifecycle) never drops a message.
- A viewer registry entry expires without a heartbeat, so a crashed instance or a dropped socket cannot leave a market falsely hot.
- The viewer count and any presence signal are display and scheduler priority only, never a money input.
- User channels require ownership; public channels are read only.
- The engine's RPC lane budget is owned here; the free feed budget stays spec 0006's; the two are separate pools, not merged.
- The marginal prices pushed still sum to 1 (spec 0010's invariant); this layer transports them, it does not recompute them.

**Security model**:
- Socket auth via a Privy short lived token; per user channels are scoped to the authenticated subject and refused to anyone else; public channels are open to anonymous clients (read only).
- Own Redis rate limiter: connections per IP, subscriptions per connection, subscribe rate, plus heartbeat and idle timeout. No third party limiter (consistent with the faucet).
- Feed and market data are public; no personal data on public channels; portfolio and LP channels carry only the owner's own values.
- The engine's three keeper RPC lanes are isolated from the web app's user submit lane (a separate key in a separate service, per spec 0001), so keeper load cannot degrade a user's trade submission; user data reads cost no RPC. Engine RPC keys live only in the engine environment, the user submit key only in the web app per spec 0001.
- A Privy token expiring mid socket does not drop the socket; it only blocks new user channel subscriptions and pauses open user channels until re authentication, while public channels continue.
- No compliance scope on devnet (play money); revisit for mainnet alongside the spec 0001 failover work.

**Deployment topology**:
- Two roles, one binary. The gateway role is stateless and runs as N replicas: it accepts WebSocket connections, serves snapshots from Redis, fans out, and enforces the limiter. The worker role runs exactly once (a Redis lease elects one active, the rest stand by): the keeper, the scheduler driver, the mirror (the program logs subscription), the market factory, and the orphan sweep, since two active copies would double submit transactions or double read RPC.
- Devnet runs one process as both roles. Scaling out is a deploy change, not a rewrite: run the gateway as N replicas behind the platform load balancer (Railway, which terminates TLS and load balances WebSockets) and the worker as one lease guarded deployment; both roles share Redis and Postgres.
- Proxy ready by contract, so nginx or a cloud load balancer drops in later as pure config: the gateway needs no sticky sessions (state is in Redis), reads the real client IP from the trusted forwarded header (AC-8), exposes `/healthz`, drains gracefully on shutdown (AC-15), and keeps its heartbeat interval below any proxy idle timeout.

**Configuration required**:
- `REDIS_URL`: the publish and subscribe bus, the registries, the limiter, and the snapshot cache (exists, spec 0001).
- `SOLANA_RPC_URL` plus the three keeper lane URLs `HELIUS_KEEPER_WRITE_RPC_URL`, `HELIUS_KEEPER_CRANK_RPC_URL`, `HELIUS_KEEPER_READ_RPC_URL` (one per operation class). The web app's user submit lane is not an engine variable; it stays where spec 0001 puts it, in the web app.
- `WS_MAX_CONNS_PER_IP`, `WS_MAX_SUBS_PER_CONN`, `WS_SUBSCRIBE_RATE`, `WS_HEARTBEAT_SECS`, `WS_IDLE_TIMEOUT_SECS`, `WS_SEND_QUEUE_MAX`: connection limits and backpressure.
- `TRUST_PROXY_HEADERS` plus the trusted hop count or proxy CIDR: tells the gateway to read the real client IP from `X-Forwarded-For` or `X-Real-IP` behind the load balancer, so the per IP limit is correct (AC-8).
- `WS_CONFLATE_WINDOW_MS`: the conflation window.
- `SNAPSHOT_TTL_SECS`: a safety net TTL on the write through snapshot cache (the mirror keeps it warm; the TTL only bounds a stale key).
- `RPC_LANE_BUDGET` plus per lane rate caps: the engine's RPC budget only; the free feed budget stays spec 0006's.
- `RECONNECT_BACKOFF_BASE_MS`, `RECONNECT_BACKOFF_MAX_MS`, `RECONNECT_JITTER` (client): the jittered reconnect.

**Budget sizing** (back of envelope, tuned later): user trades are discovered from the finalized program logs, so trade driven mirror reads scale with trade volume, not market count. At a peak of tens of trades a second the touched accounts batch into a handful of getMultipleAccounts calls a second. A slow reconciliation sweep over ten thousand open market accounts is ten thousand divided by one hundred per batch, so about one hundred calls a sweep, at one sweep every few minutes, under one call a second. Viewers cost zero RPC, they read the write through snapshot cache over the fan out. So the engine's RPC lanes stay well inside typical Helius devnet limits at ten thousand markets and a thousand or more viewers; exact per lane caps are tuned against real load.

**Critical test scenarios**:
- Happy path: two browsers watch one market; a trade in one appears live in the other within the push latency, and both cost one upstream stream, verifies **AC-1**, **AC-3**.
- Fan out ratio: one thousand simulated subscribers spread over one hundred markets produce about one hundred upstreams, not one thousand, verifies **AC-1**, **AC-12**.
- Backpressure: a deliberately slow consumer conflates, then is dropped, without stalling other clients, verifies **AC-7**.
- Viewer aware: opening a market moves its sources to the front of the scheduler so it refreshes fastest, and closing it decays to baseline, verifies **AC-5**.
- Auth: an anonymous client is refused a portfolio channel but served the odds channel, verifies **AC-9**.
- Lane isolation: a keeper burst on the keeper lanes does not raise user lane latency, verifies **AC-10**.
- Incremental mirror: with about ten thousand markets, a single trade re reads only the touched accounts, not all, verifies **AC-11**.
- Scale out: a second gateway instance serves the same channels with no client stickiness, verifies **AC-4**.
- Reconnect herd: an engine restart reconnects clients on jittered backoff, reading the warm write through cache without a Postgres stampede, verifies **AC-15**.
- Conflation by kind: under load the odds channel conflates to the latest while the trade feed still delivers every trade in order, verifies **AC-3**, **AC-7**.
- Map fan out: two viewers with overlapping viewports share the tile channels covering the overlap, so the overlap costs one upstream, verifies **AC-1**, **AC-13**.
- Snapshot and delta race: a delta whose version predates the snapshot is discarded, verifies **AC-3**.
- Registry cleanup: an instance crash expires its viewer entries so the affected markets cool in the scheduler, verifies **AC-5**.

## Build plan

Ordered as a Tracer Bullet: a thin thread through every layer first (one market, one channel, snapshot then delta, authed socket), then thicken each segment.

1. WebSocket gateway skeleton, the typed message protocol (ts-rs), Privy socket auth, and one channel (per market odds and reserves) end to end: the mirror publishes to a Redis channel, the gateway relays, the web client subscribes and gets a snapshot then deltas on one market, satisfies **AC-1**, **AC-2** (partial), **AC-3**, **AC-9**.
2. The Redis publish and subscribe fan out backbone plus a stateless gateway, with the fan out ratio proven (many subscribers, one upstream), satisfies **AC-1**, **AC-4**.
3. Backpressure, conflation, heartbeat, and the own Redis limiter (connection, subscription, and subscribe rate limits, idle timeout), satisfies **AC-7**, **AC-8**.
4. The viewer interest registry wired into the spec 0006 scheduler priority, plus the per market viewer count channel, satisfies **AC-5**, **AC-6**.
5. The multi lane RPC policy plus the batched incremental mirror (getMultipleAccounts, changed only via the sync cursor) and the one global request budget across scheduler and RPC, satisfies **AC-10**, **AC-11**, **AC-12**.
6. Thicken the channel set: the trade feed, per user portfolio and profit and loss, per user LP and earnings, and the market lifecycle push, satisfies **AC-2** (rest), **AC-3**.
7. Map realtime over the fan out: viewport plus active layer channels for conflict events, ships, and flights, satisfies **AC-13**.
8. Scale observability metrics and the reconnect and redeploy story (jittered backoff, bounded herd), satisfies **AC-14**, **AC-15**.

## Consequences

**Positive**:
- Trading feels live; a page of viewers costs one upstream; thousands of markets stay within a fixed budget.
- Scaling out is a replica count change, not a rewrite, so devnet runs one instance and mainnet is a deploy change (answers the spec 0001 single instance note).
- The viewer signal finally closes the spec 0006 scheduler loop, so watched markets genuinely refresh fastest.
- The engine's keeper lanes are isolated from the web app's user submit lane, so a keeper storm cannot starve user trade submission, and user data reads cost no RPC.
- The write through snapshot cache means a reconnect storm reads warm Redis, not Postgres.
- The platform load balancer (Railway) gives WebSocket aware load balancing and TLS for free, and the proxy ready contract means nginx or a cloud load balancer later is config, not a rewrite.

**Negative / tradeoffs**:
- A WebSocket fan out, a Redis publish and subscribe backbone, connection state and backpressure handling, and multi lane RPC are real operational surface to run and watch.
- Best effort delivery means a client can briefly show a stale value between a missed delta and the next snapshot; acceptable because the chain is the truth.
- Conflation hides intermediate ticks; fine for odds, and the trade feed plus `trades` stays the authoritative per trade record.
- On devnet one process runs both roles, so it is still the live single point of failure; this feature makes the gateway N replica ready and the worker lease guarded, but does not run multiple instances yet.

**Neutral**:
- Redis now carries more roles (publish and subscribe, registries, limiter, snapshot cache) on top of the scheduler; watch its load.
- Multi instance is a config and deploy change when the metrics say so.
- This feature owns the engine's RPC budget; the free feed budget stays spec 0006's, so the two evolve independently.
- Durable message replay and an SSE or long poll transport fallback are deliberately deferred.

## Follow-up

- [ ] Numbering: this is spec 0012 (feature 13). Specs 0004, 0010, 0011 forward reference live push as "spec 0012", so those pointers are now correct. Spec 0002 lists "0012" among program specs that define on chain accounts, which is wrong (0012 is engine plus web, not a program spec); correct that list when spec 0002 is next touched.
- [ ] Run one engine instance on devnet; add instances only when the fan out ratio, connection count, or budget saturation metrics say so. True multi instance failover is the mainnet step flagged in spec 0001.
- [ ] Presence beyond a viewer count (who is online per market) belongs to feature 14 (chat and social), not here.
- [ ] Durable message replay (a last event id) and an SSE or long poll transport fallback are deferred; revisit if best effort delivery proves insufficient.
- [ ] Tune the RPC lane budget, the conflation window, the connection limits, and the per lane caps against real devnet load.
- [ ] Pick the map tile zoom (or an H3 resolution) per layer for the `map:{layer}:{tile}` channels, and the reconciliation sweep cadence, against real map and trade load.
- [ ] Self hosted nginx or a cloud load balancer is deferred; the app is proxy ready so it is config, not a rewrite. A local `nginx-setup.skill` (in the engineer's Downloads) documents the nginx config for that step.
- [ ] Decided in [spec 0020](../0020-platform-protection-edge/index.md) (2026-09-26): the NGINX edge, and the AC-8 socket limits and AC-9 socket sign in (through a socket ticket) are built there.
- [ ] `AGENTS.md` does not exist yet (created by /audit for feature 2); record the `axum-web-framework` and `solana-dev` skills that shape this feature there when it lands.

## Rationale

Reasoning, options, and references: see [rationale.md](rationale.md).
