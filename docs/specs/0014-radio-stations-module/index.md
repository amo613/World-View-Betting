# 0014. Radio stations module

**Date**: 2026-09-20
**Status**: In Progress

## Summary

This adds a leisure layer: geolocated live radio you can play from the map. Stations come from the Radio Browser catalog (a free, commercial ok community directory), served through a small engine proxy that caches the catalog, and the audio stream plays straight from the station to the browser (we never re host it). It is deliberately lean: a toggleable map layer of nearby stations, a click to play, a minimal mini player, and one light touch, a "play a nearby station" action from a market or event. No search, no now playing metadata, no favorites in v1. Reuses the God's Eye View radio module (MIT) and the spec 0005 map layer machinery.

## Requirements

**User stories**:
- As a visitor, I want to see radio stations on the map and click one to listen, so the world feels alive.
- As a bettor, I want to play a station near a market or event I am watching, for immersion.
- As a listener, I want it to just work without signing in, and to fail cleanly when a station is dead.

**Acceptance criteria** (the contract):
- **AC-1**: A radio layer in the spec 0005 registry shows geolocated stations (only `has_geo_info` stations) as point markers, viewport loaded, with a rail toggle off by default to keep the map clean. It reuses spec 0005's client rendering archetype and registry (declaring its archetype, its aggregation switch as a zoom level or a station count, and a point cap), but the spatial work is 0014's own: the engine holds the geolocated stations in a Redis GEO set and returns either points or, above the switch, server computed grid clusters (a count and a centroid per cell). It does not use spec 0005's PostGIS aggregation, which queries the database, because the catalog lives in the cache, not a table.
- **AC-2**: Clicking a single station marker, or a station in the "near here" list, plays its stream in the mini player; exactly one stream plays at a time (starting a new one stops the previous). Clicking a cluster expands or zooms in (spec 0005's rule), it does not play.
- **AC-3**: From the visible viewport or a clicked point, the user gets a short list of the nearest geolocated stations, served by the engine from its Redis GEO set (a `GEOSEARCH` by radius or box), sorted by distance.
- **AC-4**: A docked mini player shows the current station (name, country, favicon) and offers play, pause, stop, and volume; there is no now playing track metadata and no favorites in v1.
- **AC-5**: The engine proxies the Radio Browser catalog, reusing the God's Eye View pattern: it rotates the mirrors (and discovers them via `/json/servers`), sends a descriptive `RADIO_USER_AGENT`, requests only geolocated stations (`has_geo_info=true`), and guards the host so only `*.api.radio-browser.info` is ever called. The periodic refresh runs only in the single spec 0012 worker (not the gateway replicas, or every replica would hammer the mirrors), and it writes the cached catalog and the Redis GEO set that all gateways then serve reads from (their guidance is to cache, not to hammer).
- **AC-6**: On play the engine calls `/json/url/{stationuuid}`, which both registers the play with Radio Browser (this powers their ranking) and returns the resolved stream URL; the browser then plays that URL directly, so the audio is client direct and never proxied through us.
- **AC-7**: The engine keeps only HTTPS playable stations in the catalog and on the map (an HTTP only stream is excluded, since an HTTPS app blocks it as mixed content), and re checks the resolved url at play. Plain audio playback of a cross origin stream needs no CORS, so the audio stays client direct with no stream proxy; the real failures are mixed content (already filtered), an unsupported codec or container (for example an HLS or Ogg stream a browser cannot play), and a dead or stalled stream. A stream that does not start within `RADIO_PLAY_TIMEOUT_SECS` stops with a user visible "station unavailable, pick another", never a silent hang.
- **AC-8**: Radio is fully usable anonymously (browse the layer, near here, and play); it is neither chat nor trade, so it needs no sign in, consistent with spec 0013's rule.
- **AC-9**: A market or event detail (spec 0005 click detail) offers a "play a nearby station" action that uses the market's coordinates (`markets.latitude` and `markets.longitude`, spec 0002) to find the nearest geolocated station via the same near here path and plays it. When those are null it falls back to the market's `region` centroid, and when there is no location at all the action is hidden. Radio is otherwise standalone, with no other coupling to markets.
- **AC-10**: The engine caches only station metadata (the commercial ok Radio Browser catalog) and never re hosts or records audio; the stream plays direct from the station, so licensing is a display concern like the spec 0006 cameras, deferred with the rest of legal.
- **AC-11**: The Radio Browser proxy holds its own small request budget and cache, separate from the spec 0006 feed budget and the spec 0012 RPC budget. The periodic catalog refresh and the per play resolve (`/json/url/{stationuuid}`) have separate headroom, so a burst of plays cannot starve the refresh or be starved by it. A mirror that is down rotates to the next with backoff, and a total catalog fetch failure degrades the layer quietly (no markers, a note), never breaking the map.

## Options considered

Reasoning and alternatives: see [rationale.md](rationale.md).

## Decision

**Chosen option**: Option 1: reuse the God's Eye View Radio Browser module, an engine proxy and cache for the catalog with the audio client direct, a toggleable geolocated map layer on the spec 0005 machinery, a minimal mini player, and a light "play a nearby station" tie in from a market or event.

**Implementation skills**: `axum-web-framework` (`manutej/luxor-claude-marketplace`, `.agents/skills/axum-web-framework/`)

## Rationale

Reasoning: see [rationale.md](rationale.md).

## Feature design

**Data model sketch**:
- No new persistent domain table. The engine caches the geolocated station catalog in Redis (per station: `stationuuid`, name, country, `favicon`, `geo_lat`, `geo_long`, the resolved stream url, codec and bitrate, and an `https_playable` flag) plus a Redis GEO set of the station coordinates for `GEOSEARCH`. The single spec 0012 worker refreshes both periodically, and the gateway replicas only read them, the same "cache a public feed" posture the spec 0006 cameras use. The player state is client only.
- Reuses spec 0002 `markets.latitude`, `markets.longitude`, and `markets.region` for the event tie in (the nearest station to the market's point, or its region centroid).
- No favorites table in v1 (a deferred additive expansion).

**State transitions**:
- Player: `idle` → `loading` → `playing` → (`paused` ⇄ `playing`) → `idle` (stop). A stream error goes `loading`/`playing` → `error` → `idle`. Only one player instance exists, so playing a new station stops the current one.

**API surface** (all public, no auth):
| Endpoint | Method | Key inputs | Key outputs | Auth | Key errors |
|---|---|---|---|---|---|
| `/api/radio/stations` | GET | `bbox`, `zoom` | points, or server grid clusters above the switch (from the Redis GEO set) | public | 502 catalog unavailable (layer degrades) |
| `/api/radio/near` | GET | `lat`, `lon` (or `bbox`), `limit` | nearest stations by distance | public | 502 catalog unavailable |
| `/api/radio/play/{stationuuid}` | POST | `stationuuid` | the resolved stream url (and the play is counted) | public | 404 unknown station, 502 resolve failed |

**Value sourcing**:
| Action | Value produced / displayed | Source |
|---|---|---|
| Show station markers | geolocated stations in view, or grid clusters | the engine's Redis GEO set (`GEOSEARCH` by bbox), grid clustered by the engine above the switch, rendered with the spec 0005 archetype |
| Filter to playable stations | which stations appear | the engine keeps only `https_playable` stations in the catalog and GEO set (an HTTP only stream is mixed content on an HTTPS app) |
| Near here list | the nearest stations | a Redis `GEOSEARCH` on the station GEO set, sorted by distance |
| Play a station | the resolved stream url, plus a counted play | Radio Browser `/json/url/{stationuuid}` via the engine (AC-6) |
| Station display | name, country, favicon | the catalog fields |
| Event tie in nearest station | the station to play | the market's `latitude` and `longitude`, else its `region` centroid (spec 0002), run through the near here path; the action is hidden when the market has no location |
| Catalog refresh | the cached catalog | a periodic engine fetch of `has_geo_info=true` stations across the rotated mirrors |

**Key invariants**:
- Audio is always client direct; the engine only ever proxies metadata, never the audio stream.
- Only `*.api.radio-browser.info` hosts are ever called by the proxy (an SSRF guard).
- Only geolocated, HTTPS playable stations appear on the map; the Redis GEO set and the cached catalog are the single source for markers and near here.
- Plain audio playback of a cross origin stream is not CORS gated, so the audio stays client direct with no stream proxy; only ICY now playing metadata would need a proxy, and it is out of scope.
- The catalog refresh runs only in the single spec 0012 worker; the gateway replicas only read the cache and the GEO set.
- Exactly one stream plays at a time.
- Radio is anonymous, read only, and never a money or settlement input.
- The Radio Browser budget and cache are separate from the spec 0006 feed budget and the spec 0012 RPC budget.
- Play always goes through `/json/url/{stationuuid}` (resolve and count), never a raw stored url, so the resolved url is fresh and Radio Browser's ranking stays fed.

**Security model**:
- Everything is public and anonymous; radio carries no user data and no secrets (Radio Browser is keyless).
- The proxy sends a descriptive `RADIO_USER_AGENT` (their usage guidance) and guards the host so only Radio Browser mirrors are called.
- Streams are third party; we are an audio client, like a browser, and never re host or record. Licensing is a display concern deferred like the spec 0006 cameras.
- No compliance scope on devnet.

**Configuration required**:
- `RADIO_USER_AGENT`: a descriptive application user agent (Radio Browser guidance).
- `RADIO_MIRRORS` (or discovery via `/json/servers`): the mirror list to rotate.
- `RADIO_CACHE_TTL_SECS` and `RADIO_REFRESH_SECS`: the catalog cache TTL and the periodic refresh interval.
- `RADIO_NEAR_LIMIT`: the number of stations the near here list returns.
- `RADIO_PLAY_TIMEOUT_SECS`: how long a stream may take to start before the player stops with "station unavailable" (AC-7).
- `RADIO_CLUSTER_ZOOM` (the aggregation switch) and `RADIO_LAYER_POINT_CAP`: the radio layer's registry config, when clustering kicks in and how many markers load (AC-1).
- `RADIO_REFRESH_BUDGET` and `RADIO_PLAY_RESOLVE_BUDGET`: separate per window caps for the periodic catalog refresh and the per play resolve, so neither starves the other (AC-11).

**Critical test scenarios**:
- Happy path: toggle the radio layer, click a nearby station marker, it plays in the mini player, and starting another stops the first, verifies **AC-1**, **AC-2**, **AC-4**.
- Near here: from a viewport the nearest geolocated stations list by distance, verifies **AC-3**.
- Play resolves and counts: a play calls `/json/url/{stationuuid}`, registers the click, and returns the url the browser plays direct, verifies **AC-6**.
- Clustering: at low zoom the layer shows grid clusters and a cluster click zooms in, and at high zoom individual markers play, verifies **AC-1**, **AC-2**.
- Dead or stalled stream: a stream that does not start within `RADIO_PLAY_TIMEOUT_SECS` stops with "station unavailable, pick another", not a silent hang, verifies **AC-7**.
- Anonymous: a logged out visitor can browse and play radio, verifies **AC-8**.
- Event tie in: "play a nearby station" from a market detail plays the nearest station to that market, and a market with no coordinates falls back to its region centroid or hides the action, verifies **AC-9**.
- Mirror down: a down mirror rotates to the next with backoff, and a total failure hides the layer quietly without breaking the map, verifies **AC-5**, **AC-11**.

## Build plan

Ordered as a Tracer Bullet: the engine proxy first (the thin thread to a real station), then the map and player, then the touches.

1. The engine Radio Browser proxy, in the single spec 0012 worker: mirror rotation and `/json/servers` discovery, the `RADIO_USER_AGENT`, the `has_geo_info=true` catalog fetch filtered to HTTPS playable stations, the cache plus a Redis GEO set with TTL and periodic refresh, the `*.api.radio-browser.info` host guard, and the `/json/url/{stationuuid}` resolve and count endpoint (with its own budget headroom), satisfies **AC-5**, **AC-6**, **AC-11**.
2. The radio map layer in the spec 0005 registry (its archetype, aggregation switch, and point cap declared): `GEOSEARCH` by bbox returning points or engine grid clusters, a cluster click that zooms, a rail toggle off by default, satisfies **AC-1**, **AC-2**.
3. Click to play plus the docked mini player (play, pause, stop, volume, station name, country, favicon), one stream at a time, audio client direct, satisfies **AC-2**, **AC-4**, **AC-8**.
4. Near here from the viewport or a clicked point, sorted by distance, satisfies **AC-3**.
5. Stream reliability: prefer HTTPS, degrade gracefully on a dead, blocked, or CORS refused stream, satisfies **AC-7**.
6. The event tie in: a "play a nearby station" action on a market or event detail, satisfies **AC-9**.
7. The licensing posture in the UI and attribution (metadata only, no re hosting), satisfies **AC-10**.

## Consequences

**Positive**:
- An immersive, low cost leisure layer that reuses the God's Eye View module and the spec 0005 map machinery, so it is mostly wiring, not new invention.
- Anonymous and cheap: only metadata is cached, and the audio is client direct, so bandwidth stays with the stations.
- The light event tie in adds immersion (listen near what you are betting on) for almost no extra work.
- Plain playback of a stream needs no CORS and no audio proxy, so client direct audio is simple and correct.
- No new schema.

**Negative / tradeoffs**:
- Radio Browser is a volunteer run community directory, so stations die often and metadata goes stale; this is mitigated by resolving on play and degrading gracefully, but a dead station now and then is expected.
- Many stations stream over plain HTTP, which an HTTPS app blocks as mixed content, so the usable set is smaller than the full catalog.
- Now playing track metadata is skipped, because browsers and CORS make ICY metadata unreliable, so the player shows only station info.
- No search means discovery is map and near here only, a deliberate lean choice that some users will miss.

**Neutral**:
- Search, now playing metadata, and favorites (local then server) are deferred additive expansions.
- The catalog cache is a third small external budget alongside spec 0006 and spec 0012.
- Licensing of the played streams is a deferred display concern like the spec 0006 cameras.

## Follow-up

- [ ] Search (country, genre, name), now playing ICY metadata, and favorites (local then server) are deferred additive expansions.
- [ ] Radio Browser is community run; watch the dead stream rate and how much the mixed content filter shrinks the set against real use, and consider a "report dead station" using their vote and click system later.
- [ ] Licensing of the played streams is a display concern deferred with the rest of legal (spec 0017), like the spec 0006 cameras.
- [ ] Port the God's Eye View radio module (MIT): its catalog proxy, mirror rotation, host guard, `/json/url` resolve and count, and the tuner UI are the implementation reference.

## Rationale

Reasoning, options, and references: see [rationale.md](rationale.md).
