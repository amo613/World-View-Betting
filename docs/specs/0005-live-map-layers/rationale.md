# 0005. Live intelligence map layers, decision record

Reasoning for [index.md](index.md). This file is the why.

## Context

The map shell from spec 0003 renders one exemplar layer; this feature turns it into the full live world, the God's Eye View and WorldMonitor breadth the product is built around. The forces: the layer set is large and will keep growing, so adding a layer must be cheap; many layers are dense (fires, flights, conflict), so the map must stay fast; the whole point is that a user sees an event and bets on it, so the map and the market must be joined at the click; and some data can render now while other data waits on the feed engine (spec 0007), so the feature must work with what exists and light up the rest later.

One decision needs recording plainly. Some bundled datasets are non commercial: TeleGeography submarine cables are CC BY-NC-SA and some event imagery is CC BY-NC, and God's Eye View's own data documentation flags them as not for commercial use. The engineer chose to include all datasets anyway, reasoning that comparable projects use them. This is a real legal risk, accepted deliberately here because the app is on devnet, uses no real money, and is going open source, which is a defensible non commercial context; the exposure is at a commercial mainnet launch, and it is flagged to revisit and swap or license then, with attribution shown throughout.

## Options considered

### Option 1: A config driven deck.gl layer registry, viewport aware, static bundled plus dynamic from the database

Each layer is a registry config entry; layers load by viewport and zoom and aggregate when dense; static datasets are bundled files, dynamic ones come from the database; clicking an event shows its linked markets and a create action.

**Pros**:
- Adding a layer is a config entry, matching the domain agnostic ethos.
- Viewport loading and aggregation keep it fast with many dense layers.
- Static datasets render now, so the map is rich before the feed engine lands.

**Cons**:
- Many interactive layers plus aggregation is real front end complexity.

### Option 2: Hardcode each layer on its own

Write each layer as bespoke code.

**Pros**:
- Fast for the very first layer.

**Cons**:
- Every new layer is new plumbing, which contradicts the extensible, config driven ethos of the whole product and does not scale to the breadth wanted.

### Option 3: Server rendered raster tiles for everything

Render all layers to raster tiles on the server.

**Pros**:
- A light client.

**Cons**:
- Loses the interactivity that is the whole point: clicking an event to open its markets and hovering for detail. Heavy server rendering for little gain.

## Rationale

Option 1 is the only one that fits all four forces. A config driven registry keeps adding layers cheap and consistent, which the breadth demands and which matches how the rest of the system treats new domains as configuration. Viewport aware loading with aggregation is required to hold the frame budget with dense layers on, and it reuses the registry and budget already set in spec 0003. Splitting static bundled data from dynamic database data lets the map be rich immediately (the static infrastructure and security layers, plus conflict from the core loop) and light up the rest as spec 0007 feeds it, which fits the build order the engineer chose (this feature before the feed engine). And clicking an event straight into its markets is the core fusion of the product, which the server tile option would lose.

On the non commercial datasets, the engineer's decision to include everything is honored and recorded rather than silently followed or silently dropped: it is a conscious, attributed choice that is low risk in the current devnet, no money, open source context and is flagged to revisit before any commercial launch.

## References

**Project sources** (verifiable):
- [spec 0001](../0001-stack-and-architecture/index.md), [spec 0002](../0002-data-model/index.md), [spec 0003](../0003-design-system-map-ui/index.md), [spec 0004](../0004-core-betting-loop/index.md): the stack, the `feed_samples`, `news_items`, and `country_instability` tables, the map shell and layer registry, and the conflict data already fed.
- God's Eye View and WorldMonitor: the layer breadth and the bundled datasets (God's Eye View is MIT for code; some of its data is non commercial, flagged above).
- Installed skills: `deckgl`, `deckgl-layers`, `deckgl-basemap`, `deckgl-core`, `maplibre-tile-sources`.

**Practices and standards**:
- Config driven layers so breadth stays cheap.
- Viewport culling plus aggregation for dense geospatial data.
- Attribution for every dataset that requires it.
- The map and the market joined at the click, the product's core fusion.

**Links** (web verified):
- [God's Eye View data sources](https://github.com/bilawalsidhu/gods-eye-view/blob/main/DATA_SOURCES.md)
- [MapLibre, deck.gl, Cesium comparison](https://npmtrends.com/cesium-vs-deck.gl-vs-maplibre-gl)
- [GDELT Project](https://gdeltproject.org/)
- [USGS earthquake service](https://earthquake.usgs.gov/fdsnws/event/1/)
- [NASA FIRMS](https://firms.modaps.eosdis.nasa.gov/api/)
