# 0006. Free data feeds and the pull oracle

**Date**: 2026-09-19
**Status**: In Progress

## Summary

This is the data backbone. It extends the feed adapter interface from spec 0004 to the full set of free public sources, ingests them as cheaply as possible, and provides the resolution oracle. Where a free WebSocket exists (AISStream for ships, Binance for crypto) the engine subscribes and never polls; everything else runs through a Redis due queue scheduler with an adaptive interval, viewer aware priority, and a global budget. Crucially, resolution does not read that ingestion cache: at a market's resolve time the engine fetches the bound source on demand, anchored to the resolve time, evaluates the win conditions, and signs the attestation the program verifies. Price markets settle on a median of several sources with a quorum and a disagreement guard. A country instability index is computed from free data but is display only for now. For world event markets the oracle is resolution only; pricing is the trade driven market maker.

## Requirements

**User stories**:
- As the product, I want the whole free data world flowing in cheaply, and every market to resolve from fresh, reproducible data.
- As the team, I want to poll as little as possible, and settlement to never depend on a stale or thin feed.

**Acceptance criteria** (the contract):
- **AC-1**: A feed adapter framework (extending spec 0004) has one adapter per free source, each declaring its access method (WebSocket or poll), cadence, and how it maps a binding's metric to an observed value or category and to `feed_samples` or `news_items`.
- **AC-2**: Push sources use free WebSockets, not polling: AISStream for ships and Binance for crypto stream in and are consumed without polling.
- **AC-3**: Poll sources (USGS, NASA FIRMS, GDELT, adsb.lol, CoinGecko, DIA, Open-Meteo, CelesTrak, cameras) run through a Redis due queue scheduler with an adaptive interval, viewer aware priority, and a global requests budget; ingestion writes are deduped and idempotent.
- **AC-4**: The resolution read path is separate from ingestion: at resolve time the engine fetches the bound source on demand, anchored to `resolve_at`, and `oracle_bindings.last_observed_value` is display only and never a settlement input.
- **AC-5**: The oracle evaluates the win conditions on the fetched value (exactly one match else void) and signs the Ed25519 attestation the program verifies (spec 0004). No language model resolves.
- **AC-6**: A price market resolves on the median of whichever of CoinGecko, Binance, and DIA are reachable and fresh, needing at least one; it voids only if none is fresh. A large relative spread `(max - min) / median` beyond a configured threshold is recorded and flags the resolution for review, but does not void, since availability is preferred; each source has a staleness bound.
- **AC-7**: A GDELT bound market defines an exact query (the Events table, a fixed CAMEO conflict code set, a region geometry, a dedup rule, and a cutoff); at resolve the engine snapshots the raw matching records and the GDELT update timestamp into the resolution, and resolves only against that frozen slice, so the result is reproducible and disputable.
- **AC-8**: `news_items` is raw per source for the map and ticker; a story clustering pass (entity, geo, time window, title similarity) produces clusters for the country instability information component and for de duplicated display; raw news counts never settle a market.
- **AC-9**: On a WebSocket reconnect the engine detects the gap and backfills where the source allows (Binance REST); for an edge triggered AIS condition it re derives from the next snapshot, or voids if the gap overlaps a market's resolution interval; gaps are logged.
- **AC-10**: A country instability index is computed from free data on a versioned committed config (per country baselines, multipliers, and component weights) and is display only at GA; a market settled by the index is gated behind the published, frozen formula and an input snapshot.
- **AC-11**: The camera catalog records each source's terms and commercial status; imagery is served client direct where re hosting is not permitted, and only briefly cached where it is; cameras are viewport gated and never a resolution input.
- **AC-12**: The engine holds a bounded request budget: per source rate limits, WebSocket reconnect with backoff, request dedup, and caching; adding a source is a `feeds` catalog entry plus an adapter.

## Options considered

Reasoning and alternatives: see [rationale.md](rationale.md).

## Decision

**Chosen option**: Option 1: A feed adapter framework, free WebSockets where they exist plus a Redis due queue scheduler for the rest, a resolution read path decoupled from ingestion (on demand fetch), a median price oracle with a quorum and a disagreement guard, a frozen GDELT snapshot for event resolution, and a display only country instability index for now.

**Implementation skills**: `axum-web-framework` (`manutej/luxor-claude-marketplace`, `.agents/skills/axum-web-framework/`) · `solana-dev` (`solana-foundation/solana-dev-skill`, `.agents/skills/solana-dev/`) · `postgres` (`timescale/pg-aiguide`, `.agents/skills/postgres/`) · `drizzle-orm-patterns` (`giuseppe-trisciuoglio/developer-kit`, `.agents/skills/drizzle-orm-patterns/`)

## Rationale

Reasoning: see [rationale.md](rationale.md).

## Feature design

**Adapter framework**: extends spec 0004. Each adapter declares source, access method (WebSocket or poll), cadence, domain, and the mapping from a binding's metric to an observed value or category and to the tables. Adding a source is an adapter plus a `feeds` catalog entry.

**Ingestion (poll as little as possible)**:
- WebSocket push: AISStream (ships, tankers) and Binance (crypto), one subscription per stream, reconnect with backoff, write on arrival.
- Poll: the Redis due queue scheduler (Solana-Stock-Comparison), a sorted set of next due times, adaptive interval from activity, viewer interest, and volatility, viewer aware (opening a market or layer marks its sources due sooner), a global budget capping the tick rate. Sources: USGS, NASA FIRMS, GDELT, adsb.lol, CoinGecko, DIA, Open-Meteo, CelesTrak, cameras.
- Writes deduped and idempotent (source, metric, time key).
- Reconnect gaps: detect by time or sequence; backfill via REST where the source allows (Binance klines); log every gap.

**Resolution read path (money path, decoupled from ingestion)**:
- At `resolve_at` the engine fetches the bound source on demand, anchored to `resolve_at`, not the ingestion cache. `last_observed_value` is display only.
- Price markets: fetch CoinGecko, Binance, and DIA; take the median of whichever are reachable and fresh (within the staleness bound), needing at least one; void only if none is fresh. A large relative spread is recorded and flags the resolution for review but does not void. With a single source the median is that source, an accepted tradeoff to keep resolving during an outage rather than void.
- GDELT and other event markets: run the market's exact query, snapshot the raw matching records and the source update timestamp into the resolution, and evaluate the win conditions against that frozen slice, so the number is reproducible and a disputer re running it gets the same answer.
- Evaluate win conditions (exactly one match else void), sign the attestation (spec 0004), the keeper submits `resolve`.

**GDELT query definition (for reproducibility)**: a conflict binding fixes the GDELT table (Events), the CAMEO conflict code set, the region geometry, the story dedup rule, and a cutoff relative to `resolve_at`. The frozen snapshot plus the query definition make the count deterministic.

**News clustering**: `news_items` stays raw per source (for the ticker and map). A clustering pass groups outlets covering one story (entity plus geo plus time window plus title similarity); clusters feed the instability information component and a de duplicated news view. Raw counts never resolve a market.

**Country instability index (free data, display only for now)**: `baseline * 0.4 + event_score * 0.6 + situational_boosts`, 0 to 100, adapting WorldMonitor's method, from GDELT (unrest, conflict, information via clustered events and tone) plus our free security signals (flight activity) and boosts (quakes, fires). Per country baselines, multipliers, and the component weights live in a versioned committed config (not copied from WorldMonitor; our own values), so any score cites the config version. It writes `country_instability` for the choropleth and is display only at GA; settling a market by it waits for the published, frozen formula and an input snapshot.

**Cameras (viewport gated, never resolution)**: a bundled catalog with a per source terms and commercial status column. Imagery is served client direct where a source does not permit re hosting, and only briefly cached where it does; only cameras in the viewport load; a dead camera degrades quietly. Cameras are never a resolution input, so their licensing is a display concern, flagged for commercial review before a commercial launch.

**Data model**: writes `feed_samples`, `news_items`, `country_instability` (spec 0002), reads `oracle_bindings` and `markets`, fills the `feeds` catalog; the resolution snapshot lands in `resolutions.signed_payload` and `resolutions.feed_sample_ref` (spec 0002). CII config and the camera catalog are committed config and bundled files, not required tables.

**Value sourcing**:
| Action | Value | Source |
|---|---|---|
| Ship and crypto ingestion | live values | AISStream and Binance WebSockets |
| Other ingestion | values, events, news | poll adapters via the scheduler |
| Resolve a price market | the settling value | an on demand median of whichever of CoinGecko, Binance, DIA are fresh at `resolve_at`, at least one, void only if none; a large spread flagged not voided |
| Resolve an event market | the count or category | the market's exact query over a frozen source snapshot |
| Country instability | the score | our versioned config formula over GDELT plus free feeds (display only) |
| Camera frame | an image | the public endpoint, viewport gated, client direct or briefly cached |

**Key invariants**:
- Resolution fetches on demand at `resolve_at`; the ingestion cache is never a settlement input.
- Price settlement uses the median of at least one fresh source and voids only when none is fresh; a large spread is flagged for review, not voided.
- Event resolution runs against a frozen source snapshot, so it is reproducible.
- The CII is display only until its formula is published and its inputs are snapshotted.
- Cameras are never a resolution input.
- Adding a source is an adapter plus a catalog entry.

**Security model**: the engine runs adapters and the oracle under a service role; only the keeper submits the signed attestation. Feed data is public. Keys live in the engine environment. Cameras are public feeds served within their terms.

**Configuration required**:
- `AISSTREAM_KEY` (free), `NASA_FIRMS_KEY` (free); CoinGecko, Binance, DIA, USGS, GDELT, Open-Meteo, CelesTrak, adsb.lol keyless.
- `PRICE_MEDIAN_MAX_SPREAD` and per source staleness bounds; the CII config version; the oracle Ed25519 key from spec 0001.

**Critical test scenarios**:
- On demand resolution: with the ingestion scheduler paused, a price market still resolves by fetching fresh on demand, verifies AC-4.
- Median availability: with only one source reachable the market still resolves on it, and it voids only when none is reachable; a large spread is flagged, verifies AC-6.
- Reproducible GDELT: two runs of a conflict resolution against the frozen snapshot give the same number, verifies AC-7.
- WebSocket gap: a reconnect gap over a market's window triggers a void or a backfill, not a silent wrong resolution, verifies AC-9.
- CII display only: a CII value renders on the map but cannot settle a market, verifies AC-10.

## Build plan

Ordered as a thickening slice (Tracer Bullet), extending the adapter interface from spec 0004.

1. The adapter framework and the `feeds` catalog, satisfies **AC-1**, **AC-12**.
2. WebSocket ingestion (AISStream, Binance) with reconnect, gap detection, and REST backfill, satisfies **AC-2**, **AC-9**.
3. Poll ingestion: the Redis due queue scheduler, viewer aware, budgeted, with the poll adapters, satisfies **AC-3**.
4. The resolution read path: on demand fetch at `resolve_at`, the median with quorum and spread guards for prices, the frozen snapshot and exact query for events, sign and hand to the keeper, satisfies **AC-4**, **AC-5**, **AC-6**, **AC-7**.
5. News clustering for the information component and de duplicated display, satisfies **AC-8**.
6. The country instability index job from the versioned config, display only, satisfies **AC-10**.
7. Cameras: the viewport gated layer with a per source terms column, client direct or briefly cached, satisfies **AC-11**.

## Consequences

**Positive**:
- The whole free data world flows in and polls as little as possible via free WebSockets.
- Settlement is fresh and reproducible: on demand fetch, a guarded median, and a frozen event snapshot remove the stale and thin data risks.
- A transparent, versioned, free CII, correctly held to display only until it is ready to settle money.

**Negative / tradeoffs**:
- Many adapters to maintain, and a separate on demand resolution path in addition to ingestion.
- Reproducible GDELT resolution needs a precise query and a stored snapshot, more work than reading a number.
- Cameras carry licensing nuance even as a display only layer; served client direct where re hosting is not permitted.
- With a single fresh source the median loses its outlier protection; this is an accepted tradeoff to keep resolving during an outage, with a large spread flagged for review.

**Neutral**:
- Only AISStream and Binance push over free WebSockets today; more can move from poll to push later.
- The CII becoming a settlement source is a later, gated step.

## Follow-up

- [ ] Publish and freeze the CII formula and snapshot its inputs before any market settles on it; until then it is display only.
- [ ] Add more adapters over time; each is an adapter plus a catalog entry.
- [ ] ACLED and UCDP enrich conflict data but are license restricted; add only if licensed.
- [ ] Enumerate camera sources with their terms; confirm redistribution rights before a commercial launch; prefer client direct where re hosting is not permitted.
- [ ] Tune `PRICE_MEDIAN_MAX_SPREAD` and staleness bounds against real data.
- [ ] The failure and refund ladder for a void from a missing quorum or an unavailable feed is spec 0007.

## Rationale

Reasoning, options, and references: see [rationale.md](rationale.md).
