# 0005. Live intelligence map layers

**Date**: 2026-09-19
**Status**: In Progress · AC-4 amended by [0016](../0016-db-first-platform-correction/0016-click-model-country-brief.md) (country click opens the brief; every other click is a card on the map) · reads move to the mirror per [0016](../0016-db-first-platform-correction/0016-data-flow-mirror-ingest.md)

## Summary

This thickens the map from the shell and one exemplar layer in spec 0003 to the full live world. A config driven registry defines the whole layer taxonomy (conflict, earthquakes, fires, flights, ships and tankers, cables, pipelines, chokepoints, trade routes, ports, military bases, nuclear sites, intel hotspots, news markers, country instability). This slice proves the architecture with a small set of rendering archetypes and lights up every static layer plus conflict with real data now; the other dynamic layers are config entries that render as spec 0007 feeds them. Layers load only for the visible region and time window, dense layers aggregate server side, and clicking an event opens its geospatially linked markets and a create a market action, which is the fusion of the map and the market.

## Requirements

**User stories**:
- As a user, I want to see the live world on the map and click an event to bet on it.
- As the team, I want adding a layer to be a config entry that reuses a proven rendering archetype, and the map to stay fast with everything on.

**Acceptance criteria** (the contract):
- **AC-1**: The layer registry defines the full v1 taxonomy. The static layers (cables, pipelines, chokepoints, trade routes, ports, military bases, nuclear sites, intel hotspots) and the conflict layer render now with real data; the other dynamic layers (quakes, fires, flights, ships and tankers, news markers, country instability) are config entries that render once spec 0007 feeds them, each reusing a proven archetype.
- **AC-2**: There are a few rendering archetypes (a point layer, a path or arc layer, a choropleth, and a server aggregated dense layer); a new layer picks an archetype plus a source, no new plumbing.
- **AC-3**: Layers load only the current bounding box and, for dynamic layers, a per layer live time window; dense dynamic layers aggregate server side (a hexbin or count, drawn as polygons or columns) and only already capped sets aggregate client side; each registry entry pins its archetype, its aggregation switch rule (a zoom level or a count), and its point cap.
- **AC-4**: Clicking an event when zoomed in opens a detail panel with the event, its geospatially linked markets, and a create a market on this event action; clicking an aggregated bin at low zoom zooms in to expand it or lists its events.
- **AC-5**: Linked markets are found geospatially, markets within a per layer radius of the point via a spatial index on `markets` (PostGIS `ST_DWithin` with a GiST index), plus any market whose oracle binding matches; this spatial index is a spec 0002 dependency.
- **AC-6**: Viewport queries on `feed_samples` (a time partitioned hypertable) use a per layer live time window for chunk pruning plus a PostGIS geometry column with a GiST index for the bounding box; this is a spec 0002 migration.
- **AC-7**: The country instability layer is a choropleth: bundled country polygons filled by the `country_instability` value, not a point heatmap.
- **AC-8**: News markers get real coordinates: at ingest (spec 0007) a news item's region or country resolves to a centroid when exact coordinates are missing; items stacked on one centroid cluster with a count.
- **AC-9**: Static datasets are enumerated with a format each (PMTiles for large or viewport paged sets, GeoJSON only for small sets under about 2 MB), served as static files with HTTP range requests for PMTiles, each with its attribution.
- **AC-10**: 2D and 3D parity: point and path layers render in both the flat map and the 3D globe; dense aggregation and the choropleth render on the globe as server aggregated polygons or points, handling the antimeridian and the poles; the globe basemap is the deck.gl tile layer from spec 0003.
- **AC-11**: The geocoder is proxied with a User Agent, cached results, and debounced input, and does no per keystroke autocomplete against a public instance; a place search then triggers the eased fly to from spec 0003, honoring reduced motion.
- **AC-12**: Hover shows a tooltip and the coordinate reticle reads the nearest event or market; the layer rail toggles each layer with per viewer persistence.
- **AC-13**: Every dataset that requires attribution shows it, and with all default layers on the map holds the frame budget from spec 0003.

## Options considered

Reasoning and alternatives, including the non commercial dataset decision: see [rationale.md](rationale.md).

## Decision

**Chosen option**: Option 1: A config driven deck.gl layer registry with a few rendering archetypes, viewport plus time window loading, server side aggregation for dense layers, static bundled datasets, geospatial market linking, and a click to detail plus linked markets plus create market interaction.

**Implementation skills**: `deckgl` (`karlaugustnybo/deckgl-skill`, `.agents/skills/deckgl/`) · `deckgl-layers` (`karlaugustnybo/deckgl-skill`, `.agents/skills/deckgl-layers/`) · `deckgl-basemap` (`karlaugustnybo/deckgl-skill`, `.agents/skills/deckgl-basemap/`) · `deckgl-core` (`karlaugustnybo/deckgl-skill`, `.agents/skills/deckgl-core/`) · `maplibre-tile-sources` (`maplibre/maplibre-agent-skills`, `.agents/skills/maplibre-tile-sources/`) · `postgres` (`timescale/pg-aiguide`, `.agents/skills/postgres/`, for the PostGIS spatial indexes)

## Rationale

Reasoning: see [rationale.md](rationale.md).

## Feature design

**Rendering archetypes**: rather than bespoke code per layer, there are a few archetypes: a point layer (scatter or icon), a path or arc layer (cables, routes), a choropleth (polygons filled by a value), and a server aggregated dense layer (a hexbin or count drawn as polygons or columns). A registry entry names an archetype plus a source. This keeps the full taxonomy cheap and matches the domain agnostic ethos.

**Layer registry entry**: `id`, source (a database endpoint or a bundled dataset), archetype, color token, zoom range, aggregation switch rule (a zoom level or a point count) and point cap, the live time window (dynamic layers), and click behavior. This populates the registry from spec 0003.

**Loading and aggregation**:
- Dynamic layers load by bounding box and a per layer live time window, so the hypertable prunes by time first, then filters by the bounding box via a PostGIS geometry and GiST index.
- Dense dynamic layers (flights, fires, conflict) aggregate server side into a hexbin or count at low zoom, returned as polygons or columns, and switch to individual points when zoomed in. Only small, already capped sets aggregate on the client. Each layer's cap comes from the spec 0003 budget.
- Static vector sets ship as PMTiles (large) or GeoJSON (small) and page in by viewport.

**Static versus dynamic**:
- Static (cables, pipelines, chokepoints, trade routes, ports, bases, nuclear sites, intel hotspots, and the country polygons for the choropleth) ship as bundled files, rendered now.
- Dynamic (conflict, quakes, fires, flights, ships, news, instability) read from the database; conflict is fed by the core loop, the rest by spec 0007.

**Market linking (the fusion)**: clicking an event resolves its coordinates and finds markets within a per layer radius using `ST_DWithin` on the `markets` spatial index, plus any market whose oracle binding matches the event. The detail panel shows the event, those markets, and a create a market on this event action (handed to community markets, spec 0010). At low zoom, events are aggregated into bins, so a bin click zooms in to expand or lists the bin's events, and the event level fusion works once zoomed in.

**News geolocation**: a news item carries latitude and longitude when known; when it has only a region or country, spec 0007 resolves it to a centroid at ingest (a bundled country and region centroid dataset), so the layer always has a point; items stacked on one centroid cluster with a count.

**Instability choropleth**: bundled country polygons are joined to `country_instability` and filled by the score, with the color scale from the tokens; it renders as polygons in both 2D and 3D.

**2D and 3D parity**: point and path layers render in both modes. On the globe, dense aggregation and the choropleth render as server aggregated polygons or points and handle the antimeridian and poles; the globe basemap is the deck.gl tile layer from spec 0003, not MapLibre.

**Geocoder**: a server proxy (`/api/geocode`) to a free geocoder (Photon or Nominatim) that sets a User Agent, caches results, and debounces; no per keystroke autocomplete against a public instance; self hosting Photon is the path if autocomplete is wanted.

**Data model**: reuses spec 0002, and adds three data model needs (flagged as spec 0002 migrations): a spatial index on `markets` (latitude and longitude), a PostGIS geometry column plus GiST index on `feed_samples`, and a bundled country polygons and centroid dataset. No new required table for the static features (bundled files); an admin editable `map_features` table is a later option.

**API surface**:
| Surface | Method | Purpose | Auth |
|---|---|---|---|
| `/api/map/[layer]` | GET | dynamic layer data by `bbox`, `zoom`, and the live time window; server aggregated when dense | public |
| static datasets | GET (file, range requests) | bundled PMTiles or GeoJSON for the static layers | public |
| `/api/geocode` | GET | proxied, cached, debounced place search | public |
| `/api/markets` | GET | markets linked to an event, by radius (`ST_DWithin`) or binding | public |

**Value sourcing**:
| Action | Value | Source |
|---|---|---|
| Dynamic layer | points, bins, or shapes | the database by bounding box and time window, server aggregated when dense |
| Static layer | shapes | bundled PMTiles or GeoJSON |
| Linked markets | the markets near an event | `markets` via `ST_DWithin` on the spatial index, plus binding matches |
| Instability | choropleth fill | `country_instability` joined to bundled country polygons |
| News point | coordinates | the news item's lat and lon, or a centroid resolved at ingest (spec 0007) |
| Search | place coordinates | the proxied, cached geocoder |

**Key invariants**:
- A new layer is a registry entry plus an archetype, never new plumbing.
- Dense layers aggregate server side; the frame budget always holds.
- The map to market link is geospatial via a spatial index and works at the event level once zoomed in.
- Every attribution required dataset shows its credit.

**Security model**: public read presentation; no user writes here. Creating a market from the panel goes through the market features' authorization.

**Configuration required**:
- The bundled dataset files (cables, pipelines, bases, country polygons, centroids, and so on) in static assets, served with range requests.
- `GEOCODER_URL` for the proxied geocoder (Photon and Nominatim are free and keyless). No secrets.

**Critical test scenarios**:
- Happy path: conflict (fed) and the static layers render, the rail toggles them, verifies AC-1, AC-12.
- Viewport and aggregation: panning loads only the visible region and time window, a dense layer aggregates server side at low zoom, and the budget holds, verifies AC-3, AC-6, AC-13.
- Fusion: at high zoom clicking a conflict event shows markets within the radius and a create action; at low zoom a bin click zooms to expand, verifies AC-4, AC-5.
- Choropleth: the instability layer fills country polygons by score in 2D and on the globe, verifies AC-7, AC-10.
- Geocoder: a search is cached and debounced and flies there, with no per keystroke calls, verifies AC-11.

## Build plan

Ordered as a thickening slice (Tracer Bullet), proving the architecture with data that exists now.

1. The layer registry and the archetype factory (point, path or arc, choropleth, server aggregated dense), wired to spec 0003's registry, satisfies **AC-1**, **AC-2**.
2. Static infrastructure, security, and country polygon datasets as bundled PMTiles or GeoJSON with attribution, rendered as the point, path, and choropleth archetypes, satisfies **AC-1** (static), **AC-7**, **AC-9**.
3. The dynamic pipeline: bounding box plus time window queries with the PostGIS geometry and GiST index and server aggregation, proven on the conflict layer now, satisfies **AC-3**, **AC-6**, **AC-13**.
4. Market linking and the click interaction: `ST_DWithin` on the `markets` spatial index, the detail panel with linked markets and a create action, bin click behavior, hover tooltip and the reticle, satisfies **AC-4**, **AC-5**, **AC-12**.
5. Place search: the proxied, cached, debounced geocoder and the eased fly to, satisfies **AC-11**.
6. 2D and 3D parity pass and the layer rail toggles with persistence, satisfies **AC-10**, **AC-12**.

## Consequences

**Positive**:
- The full live world on one map, and clicking an event leads to a bet, the product's core fusion, with a real geospatial link.
- Archetypes plus a registry keep adding layers cheap; the remaining dynamic layers light up as spec 0007 feeds them, no new front end work.
- Server side aggregation and viewport plus time window loading hold the frame budget with many dense layers.

**Negative / tradeoffs**:
- The map to market fusion works at the event level only once zoomed in; at the wide God's Eye zoom, events are aggregated, so a bin click expands first.
- It adds three data model needs (a `markets` spatial index, a `feed_samples` geometry and index, and country polygons) that spec 0002 must grow.
- Some bundled datasets are non commercial (see the rationale); using them commercially is a deliberate, attributed risk to revisit before a commercial mainnet launch.
- Server side aggregation adds engine work versus shipping raw points.

**Neutral**:
- Static datasets are bundled files; an admin editable table is a later option.
- Most dynamic layers depend on spec 0007 for data; conflict is the one already fed.

## Follow-up

- [ ] Spec 0002 migration: a spatial index on `markets` (PostGIS `ST_DWithin` with GiST), a PostGIS geometry column plus GiST index on `feed_samples`, and a bundled country polygons and centroid dataset. Recorded now as a dependency of this feature.
- [ ] Non commercial datasets (TeleGeography submarine cables under CC BY-NC-SA, some imagery under CC BY-NC) are included now per the engineer's decision, with attribution; revisit and swap to OSM or licensed equivalents before a commercial mainnet launch.
- [ ] Self host Photon if per keystroke autocomplete search is wanted; the public instances forbid it.
- [ ] Keep the bundled static datasets fresh with an occasional refresh job.
- [ ] The `map_features` table for admin editable static features is deferred until needed.

## Rationale

Reasoning, options, references, and the non commercial dataset decision: see [rationale.md](rationale.md).
