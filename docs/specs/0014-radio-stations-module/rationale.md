# 0014. Radio stations module, decision record

Reasoning for [index.md](index.md). This file is the why.

## Context

One of the wishes for the product is radio towers on the map you can listen to: a leisure layer that makes the world feel alive next to the serious market and intelligence layers. The scope names the source, the Radio Browser directory (free and commercial ok), and the goal, pick a location and listen to a nearby live station from the map. The question is how to add it cheaply and cleanly without a new subsystem.

Forces:
- **Reuse.** The cloned God's Eye View repo (MIT) already has a working Radio Browser module: a server side proxy (`server/providers/radio/*`) that rotates the mirrors, discovers them via `/json/servers`, sends a descriptive user agent, requests only geolocated stations (`has_geo_info=true`), counts a play via `/json/url/{id}`, and guards the host to `*.api.radio-browser.info`, plus a client tuner UI (`src/ui/radio*`). This is the pattern to port, not reinvent.
- **Keep the audio client direct.** Proxying live audio streams through our engine would burn bandwidth for no benefit; the browser can play a station's stream directly, exactly as the cameras in spec 0006 are served client direct.
- **Fit the map we already have.** Stations belong on the spec 0005 map as a point layer with viewport loading and clustering, since the catalog is large and only geolocated stations can be placed. The spatial work is 0014's own, though, a Redis GEO set plus engine grid clustering, because spec 0005's aggregation queries the database and the radio catalog lives in the cache, not a table.
- **Lean by choice.** The engineer chose the minimal shape: a map layer plus near here, a minimal mini player, and a light event tie in, with no search, no now playing metadata, and no favorites in v1. The map should stay uncluttered.
- **Anonymous.** Radio is neither chat nor trade, so it follows spec 0013's rule: usable without a login.
- **A flaky, third party world.** Radio Browser is volunteer run, stations die, and many stream over plain HTTP (mixed content on an HTTPS app), so the design must resolve on play and degrade gracefully.

## Options considered

### Option 1: reuse the God's Eye View module, an engine proxy and cache with client direct audio, a spec 0005 map layer, a minimal player, and a light event tie in

Port the God's Eye View Radio Browser proxy and tuner; cache the geolocated catalog in the engine; show stations as a clustered, viewport loaded layer on the spec 0005 machinery; play client direct through a minimal mini player; and add one "play a nearby station" action from a market or event.

**Pros**:
- Almost entirely reuse: the proxy pattern, the map layer machinery, and the tuner UI already exist, so this is wiring.
- Cheap and anonymous: only metadata is cached, audio is client direct, and there is no new schema.
- The lean shape matches the engineer's choice and keeps the map clean.

**Cons**:
- Bound to a volunteer run directory, so dead streams and stale metadata are a fact of life, and the HTTPS filter shrinks the usable set.

### Option 2: client direct to Radio Browser, no engine proxy

The browser calls Radio Browser directly for the catalog and the play resolution.

**Pros**:
- The least backend code.

**Cons**:
- No shared cache or budget, so every viewer hammers the mirrors against their "please cache" guidance; no single place for the user agent, the host guard, or the play count; and CORS from the browser to the mirrors is not guaranteed. The God's Eye View pattern is a server proxy for exactly these reasons.

### Option 3: a full radio experience now

Search by country, genre, and name, now playing track metadata, favorites, and per user history.

**Pros**:
- A richer product.

**Cons**:
- Against the engineer's lean choice, and it adds a search surface, unreliable ICY metadata handling, and a favorites table for a leisure feature; premature.

## Rationale

Option 1 is the design because the work already exists in the cloned God's Eye View repo and in the spec 0005 map layer machinery, so the radio module is mostly wiring: an engine proxy that caches the geolocated catalog and resolves and counts a play, a clustered viewport loaded map layer, a minimal mini player, and a light event tie in. Keeping the audio client direct answers the bandwidth force and matches how spec 0006 serves cameras; caching the catalog with a small budget answers Radio Browser's "please cache, do not hammer" guidance and keeps this cost separate from the spec 0006 feed budget and the spec 0012 RPC budget; and resolving on play through `/json/url/{id}` keeps the resolved url fresh and feeds their community ranking. The lean shape (map plus near here, a minimal player, no search or now playing or favorites) is the engineer's explicit choice and keeps the map uncluttered, and the light "play a nearby station" tie in adds immersion for almost no extra work by reusing the near here path against a market's map point. Option 2 is rejected because a server proxy is the right home for the cache, the budget, the user agent, the host guard, and the play count, which is why the reference repo uses one; Option 3 is rejected as premature scope for a leisure layer. The design also honors the reality that Radio Browser is volunteer run: dead, blocked, and mixed content streams degrade gracefully rather than hanging, and a down mirror rotates to the next.

## References

**Project sources** (verifiable):
- Your local `gods-eye-view` (MIT, cloned, see [[local-reference-repos]] in memory): the Radio Browser module to port, `server/providers/radio/{catalog,stations,transport,constants}.js` and `server/providers/radio.js` (the proxy, mirror rotation, `/json/servers` discovery, `RADIO_USER_AGENT`, `has_geo_info=true`, `/json/url/{id}` play count, and the `*.api.radio-browser.info` host guard), plus the client tuner `src/ui/radio*.js` and `src/sources/radioBrowser.js`.
- [spec 0005](../0005-live-map-layers/index.md): the layer registry, the dense layer clustering and viewport loading, the click detail, and the reticle the radio layer reuses.
- [spec 0003](../0003-design-system-map-ui/index.md): the docked panel and layer rail the player and the toggle live in.
- [spec 0006](../0006-data-feeds-pull-oracle/index.md): the cameras precedent (a public feed cached and served client direct, licensing a display concern).
- [spec 0002](../0002-data-model/index.md): `markets.location`, the map point the event tie in uses to find the nearest station.
- [spec 0013](../0013-chat-social-layer/index.md): the rule that the app is usable without a login except chat and trading, which radio follows.

**Practices and standards**:
- Reuse over reinvention: port a proven module rather than build a new one.
- A server side proxy for a third party directory, so caching, a request budget, a descriptive user agent, a host guard, and the play count live in one place.
- Client direct media, so the engine never carries audio bandwidth (the cameras posture).
- Graceful degradation for a flaky third party source: resolve on play, keep only HTTPS playable stations, and fail cleanly on a stall timeout.
- Redis GEO (`GEOSEARCH`) for spatial queries over a cached catalog, when the data is not in a spatial database.
- Plain audio playback of a cross origin stream is not CORS gated, so no audio proxy is needed.
