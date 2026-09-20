# 0012. Realtime and scale hardening, decision record

Reasoning for [index.md](index.md). This file is the why.

## Context

The product is thousands of live markets on a live world map. The trading specs so far mirror on chain state by polling and explicitly defer live push to this spec: spec 0004 mirrors CPMM reserves at finalized commitment by polling, spec 0010 pushes odds nowhere yet, and spec 0011 leaves LP and earnings values to poll too. Trading needs to feel immediate, which polling cannot deliver on its own.

Forces:
- **Scale target.** The engineer set the design target at about ten thousand open markets and a thousand or more concurrent viewers, that is, design toward mainnet load, not only devnet. That pulls horizontal scale readiness forward into this feature rather than leaving it for later.
- **Cost discipline.** A page full of viewers must cost one upstream stream, and thousands of markets must update within a fixed request budget. This is the scope's "done when", and it rules out any per viewer upstream.
- **A half built loop.** Spec 0006 built the poll scheduler with viewer aware priority but left the viewer signal (who is watching what) to this feature. Until the WebSocket layer supplies it, "watched markets refresh fastest" is not real.
- **A known single point of failure.** Spec 0001 fixed the transport (Axum WebSocket plus Redis publish and subscribe) and flagged the single engine instance as a known failure point to revisit before mainnet. A redeploy drops live connections until clients reconnect.
- **The money truth is elsewhere.** The authoritative state is on chain plus the poll mirror. A realtime layer is a fast cache over that truth, never a new source of it, which lowers the correctness bar for delivery.
- **Reuse.** Solana-Stock-Comparison already runs a Redis due queue scheduler and a one subscription per channel fan out; TikTok-Battle-Bet already runs multi lane RPC keys and batched account reads; Polymarket-Bot runs active only WebSocket subscriptions tied to open positions. This feature should wire those proven patterns together, not invent new ones.

## Options considered

### Option 1: A Redis publish and subscribe backed, stateless WebSocket fan out, snapshot then delta channels, a viewer registry feeding the scheduler, and multi lane batched RPC

One upstream per channel, fanned out over Redis publish and subscribe to every subscriber; the gateway holds no client state that correctness depends on; clients get a snapshot then best effort deltas with conflation; a viewer interest registry feeds the spec 0006 scheduler; multi lane RPC isolates the user lane from keeper bursts and the mirror reads in batches, incrementally.

**Pros**:
- One upstream per channel, so viewers scale without new upstreams, meeting the budget.
- Horizontally scalable by instance count from day one, so devnet runs one instance and mainnet is a deploy change, not a rewrite.
- Reuses the proven Solana-Stock-Comparison fan out and scheduler and the TikTok-Battle-Bet multi lane keys and batched reads.
- Closes the spec 0006 viewer loop, and best effort over an on chain truth is simple and safe.

**Cons**:
- Real operational surface: publish and subscribe, backpressure, connection state, and lanes to run and watch.
- Best effort delivery means brief staleness is possible between a missed delta and the next snapshot.
- Redis gains several roles (publish and subscribe, registries, limiter, snapshot cache) on top of the scheduler.

### Option 2: Per connection direct subscriptions, no fan out

Each viewer opens its own upstream to the source or mirror; no shared channel registry.

**Pros**:
- The simplest to reason about; each client is fully independent.

**Cons**:
- N viewers means N upstreams, which blows the request budget and directly defeats the scope's "one upstream per page of viewers" at a thousand or more viewers. It does not scale, so it fails the central force.

### Option 3: A durable, guaranteed delivery event log

Give every client a replayable stream with a last event id, or run a broker such as Kafka or NATS JetStream, so no update is ever missed.

**Pros**:
- No missed updates; replayable and audit friendly.

**Cons**:
- Heavy new infrastructure to operate, for correctness the system already has: the chain plus the poll mirror are the durable truth, so a missed delta self heals on the next snapshot. Premature for devnet.

### Option 4: A hosted realtime service

Use a managed realtime product (for example Pusher, Ably, or Supabase Realtime) for the fan out.

**Pros**:
- No fan out or backpressure code to run; it scales for you.

**Cons**:
- A paid external dependency that conflicts with the project's own infrastructure and cost free stance (own limiter over Arcjet, Railway Redis already present), adds a vendor into the display layer of the money path, and cannot host the viewer to scheduler feedback loop the engine needs.

## Rationale

Option 1 is chosen because it is the only one that meets the scale force (about ten thousand markets, a thousand or more viewers) within a fixed budget while reusing patterns the engineer already trusts. One upstream per channel plus a stateless gateway over Redis publish and subscribe means viewers scale without upstreams and instances scale by replica count, so devnet runs one instance and mainnet is a deploy count change, honoring the project's "value change, not a rebuild" stance and directly answering spec 0001's single point of failure note. Snapshot then best effort delta with conflation is safe precisely because the on chain state and the poll mirror (spec 0004) remain the source of truth: a dropped delta self heals at the next snapshot, so the heavy guaranteed delivery option buys correctness the system already has. The viewer interest registry supplies the signal spec 0006's scheduler was built to consume, closing that loop and making "watched markets refresh fastest" real. Multi lane RPC with an isolated user lane (from TikTok-Battle-Bet) keeps a keeper storm from starving user actions, and the batched incremental mirror keeps ten thousand markets inside the budget. Option 2 cannot meet the budget at scale; option 3 is premature infrastructure over an already durable truth; option 4 conflicts with the own infrastructure stance and cannot host the scheduler feedback loop. The engineer chose the large scale target knowing it pulls multi instance readiness forward; this design pays that cost once, in the publish and subscribe backbone and the stateless gateway, rather than later as a rewrite.

The cross check hardened the realtime mechanics, which is where a fan out actually breaks. Conflation is now split by channel kind, so the trade feed and lifecycle stream keep every message while only state channels (odds, counts, portfolio) collapse to the latest. Map channels use a discrete tile key rather than a raw per viewer bounding box, so overlapping viewports share one upstream instead of each becoming its own. Every snapshot and delta carries a monotonic version (the finalized slot, or a per channel sequence), so a client can never apply a stale delta to a fresh snapshot. The snapshot cache is write through from the mirror, so a reconnect storm reads warm Redis rather than stampeding Postgres. Viewer registry entries carry a heartbeat TTL, so a crashed instance cannot leave a market falsely hot. The request budget is scoped to the engine's own RPC lanes (mirror plus keeper), leaving spec 0006's feed budget untouched, and the three keeper lanes are pinned to operation classes (writes, cranks, mirror reads) while the user submit lane stays in the web app per spec 0001. Touched accounts are discovered from the program logs subscription at finalized commitment, since the engine does not send the user's trades.

For deployment, the horizontal scale rides the platform load balancer rather than a self hosted proxy: Railway already load balances WebSockets and terminates TLS, so scaling out is raising the gateway replica count, not standing up and operating nginx. The engine is split into a stateless gateway (many replicas) and a single active worker (lease guarded), because the keeper, scheduler, mirror, and factory must not run in parallel. The gateway is kept proxy ready by contract (no sticky sessions, the real client IP from the trusted forwarded header, a health endpoint, graceful drain, a heartbeat under the proxy idle timeout), so an eventual nginx or cloud load balancer is a configuration step, not a rewrite.

## References

**Project sources** (verifiable):
- Your local `Solana-Stock-Comparison`: the Redis due queue scheduler, viewer aware polling, one subscription per channel fan out, and confirm by polling.
- Your local `TikTok-Battle-Bet`: multi lane RPC keys, batched account reads, and the mirror at finalized commitment.
- Your local `Polymarket-Bot`: the active only WebSocket subscription tied to open positions, and cache aside.
- [spec 0001](../0001-stack-and-architecture/index.md): the Axum WebSocket plus Redis publish and subscribe transport, the shared crate and ts-rs typed engine boundary, and the single instance single point of failure note.
- [spec 0002](../0002-data-model/index.md): `markets`, `market_outcomes`, `positions`, `trades`, `price_ticks`, `lp_positions`, and the sync cursor the incremental mirror advances.
- [spec 0004](../0004-core-betting-loop/index.md): the trade driven CPMM mirror at finalized commitment, currently polling, that this feature pushes.
- [spec 0005](../0005-live-map-layers/index.md) and [spec 0006](../0006-data-feeds-pull-oracle/index.md): the map layers and the viewport load path, and the due queue scheduler with viewer aware priority whose viewer signal this feature supplies.
- [spec 0007](../0007-resolution-refunds-failure-safety/index.md): market lifecycle (resolved, voided) pushed over the lifecycle channel.
- [spec 0010](../0010-trading-pricing-positions/index.md) and [spec 0011](../0011-protocol-fees-creator-share/index.md): the odds, portfolio, profit and loss, LP and earnings values pushed live; the marginal price summing to 1 stays spec 0010's invariant.

**Practices and standards**:
- One subscription per channel fan out, so many viewers cost one upstream.
- Snapshot then delta with conflation over a durable source of truth; best effort where the truth is authoritative elsewhere.
- A stateless gateway plus a shared publish and subscribe bus for horizontal scale.
- Backpressure with bounded per connection queues and slow consumer eviction.
- Rate limiting every public entry point, here the socket, with our own limiter, consistent with the faucet.
- Lane isolation, so background load cannot starve user facing calls.
- Message versioning, so a snapshot and its deltas stay consistent.
- Discrete spatial keys (map tiles), so overlapping viewports share one geospatial upstream.
- A platform load balancer over a self hosted proxy until self hosting is actually needed.
- The real client IP from the trusted forwarded header, so a per IP limit works behind a proxy.
