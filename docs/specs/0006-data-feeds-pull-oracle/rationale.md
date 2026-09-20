# 0006. Free data feeds and the pull oracle, decision record

Reasoning for [index.md](index.md). This file is the why.

## Context

The product needs the whole free data world flowing in cheaply, feeding the map and resolving every market, without paying for data and without getting rate limited. Five forces shape it. Free only: no paid aggregator and no paid oracle, the user has been firm. Minimal polling: use a free push stream where one exists rather than hammering an endpoint. Scale: thousands of feeds and markets must run on a bounded request budget. Resolution robustness: a single source glitching at the resolve moment must not flip a market. A transparent instability index from free data, since there is no free ready made one. And the domain agnostic ethos from the rest of the system: adding a source should be an adapter plus a catalog entry, not core surgery.

## Research findings (evidence)

Checked 2026-09-19 across God's Eye View, Osiris, and WorldMonitor and the sources themselves:
- Free WebSocket push exists for AISStream (ships) and Binance (crypto); using them means no polling for those two. Every other free source polls: USGS, NASA FIRMS, GDELT, adsb.lol, CoinGecko, DIA, Open-Meteo, CelesTrak, and the cameras. Typical live poll cadence in the reference projects is 15 to 30 seconds, with credit governors and disk caching.
- Cameras: God's Eye View uses about 3,600 public city CCTV feeds (Austin, London, California), Osiris about 17,000 (TfL, WSDOT, Caltrans), WorldMonitor live webcams; access is snapshot poll or HLS, and it is heavy, so it must be viewport gated.
- WorldMonitor's country instability index is roughly `baseline * 0.4 + event_score * 0.6 + situational_boosts`, 0 to 100, where the event score blends unrest (25%), conflict (30%), security (20%), and information (25%), with a per country baseline (5 to 50) and an event multiplier (0.3 to 3.0). Its inputs include GDELT (events and tone), ACLED, UCDP, flight tracking, seismic, and fires. ACLED and UCDP are license restricted, so our version drops them and stays on GDELT plus our own free feeds.

## Options considered

### Option 1: An adapter framework, WebSocket where free plus a due queue scheduler for the rest

One adapter per source; AISStream and Binance stream over free WebSockets; everything else polls through the Redis due queue scheduler with adaptive intervals, viewer aware priority, and a budget; a median price oracle; an own CII from free data; viewport gated cameras.

**Pros**:
- Polls as little as possible by using the free push streams that exist.
- Scales cheaply through the proven Solana-Stock-Comparison scheduler and viewer aware polling.
- Robust resolution (median), a transparent free CII, and a domain agnostic adapter model.

**Cons**:
- Many adapters to build and keep fresh.

### Option 2: Poll everything on fixed intervals

Every source on a fixed cron.

**Pros**:
- Simplest to write.

**Cons**:
- Wastes requests, ignores the free WebSockets, hits rate limits, and does not scale to many feeds and markets.

### Option 3: A paid data aggregator for all feeds

One paid provider fans out all the data.

**Pros**:
- One integration.

**Cons**:
- Costs money, which breaks the free data goal, and it is the paid path the user rejected.

## Rationale

Option 1 is the only one that satisfies all five forces. Using the free AISStream and Binance WebSockets removes polling for two of the busiest sources, and the due queue scheduler with viewer aware priority and a global budget keeps the many poll sources cheap and scalable, reusing the engine that already works in Solana-Stock-Comparison. A median price oracle answers the robustness force, so one source glitching does not flip a market. Computing our own country instability index from GDELT plus our free feeds gives a transparent, free, commercial ok index, and dropping ACLED and UCDP keeps it clear of their license limits, at the cost of being more GDELT weighted than WorldMonitor's. The adapter plus catalog model keeps the domain growing cheaply. Option 2 wastes the free push streams and does not scale; Option 3 costs money and is the paid path already rejected.

On resolution correctness, the money path, several rules are pinned deliberately. Resolution fetches the bound source on demand at the resolve time rather than reading the ingestion cache, because that cache is viewer aware and budget starved and could be stale, and a settlement must never depend on how recently someone looked at a market. Price markets settle on the median of whatever fresh sources are reachable, at least one, and void only when none is, so an outage still resolves rather than voiding; a large spread between sources is flagged for review rather than voiding. This is an availability first choice the engineer made: a single source is accepted when the others are down, favoring resolving over voiding. Event markets resolve against a frozen snapshot of the source at resolve time with an exact query, because GDELT revises and dedupes and would otherwise give two people two answers. And the country instability index, whose baselines are largely hand set and whose formula is still being tuned, is display only until it is published and frozen, so no money settles on an opinion that is not yet reproducible.

## References

**Project sources** (verifiable):
- [spec 0001](../0001-stack-and-architecture/index.md), [spec 0002](../0002-data-model/index.md), [spec 0004](../0004-core-betting-loop/index.md), [spec 0005](../0005-live-map-layers/index.md): the engine and RPC strategy, the `feed_samples`, `news_items`, `country_instability`, and `feeds` tables, the adapter interface and the signed attestation, and the layers this feeds.
- Your local `Solana-Stock-Comparison`: the Redis due queue scheduler, viewer aware polling, the global request budget, and confirm by polling.
- Your local `Polymarket-Bot`: the active only WebSocket subscription and cache aside patterns.
- God's Eye View and Osiris: the free source list and the camera sources; WorldMonitor: the country instability method.

**Practices and standards**:
- Free push over polling where a free stream exists.
- An adaptive due queue scheduler with a global budget for many poll sources.
- A median across sources for a robust price resolution.
- A transparent, free, commercial ok instability index.
- Adding a source is an adapter plus a catalog entry.

**Links** (web verified):
- [GDELT Project](https://gdeltproject.org/)
- [CoinGecko free API](https://www.coingecko.com/learn/best-free-crypto-api)
- [Binance developer API](https://developers.binance.com/)
- [DIA free crypto API](https://www.diadata.org/free-crypto-api/)
- [USGS earthquake service](https://earthquake.usgs.gov/fdsnws/event/1/)
- [NASA FIRMS API](https://firms.modaps.eosdis.nasa.gov/api/)
- [adsb.lol](https://www.adsb.lol/)
- [Open-Meteo](https://open-meteo.com/)
- [CelesTrak](https://celestrak.org/)
- [AISStream](https://aisstream.io/)
