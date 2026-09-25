# 0016 child: click model and country brief

## Summary

Two kinds of click. A click on a country opens the full country brief in the side panel, built like WorldMonitor's country page and extended with the country's markets: instability index and sub scores, a five factor scorecard, economy, security, live hazards, news with sentiment, open markets and a create market action, all read from a precomputed `country_briefs` row that exists for every country. A click on anything else (a plane, ship, quake, fire, volcano, storm, air quality reading, satellite, camera, news marker, quote pin, or static infrastructure) opens a card anchored to that point on the map, in the style of Osiris, with that layer's fields, linked markets and a create market action. Nothing else opens the side panel. Amends spec 0005 AC-4. Owns umbrella AC-14, AC-15.

## Requirements

- **AC-14**, **AC-15** as written in the umbrella `index.md`.
- **AC-14a**: the brief opens from `country_briefs` in one request and renders within the p95 budget; every section carries the freshness of its own source (`observed_at`), and the brief's build time is shown separately.
- **AC-14b**: a market belongs to a country when `markets.country` equals the country's ISO2; `markets.country` is set at creation from the draft's region or centroid and resolved by the engine (point in polygon on the market's coordinates) for rows that have coordinates; markets with neither coordinates nor a country appear in no brief.
- **AC-15a**: a card never covers the point it explains (anchor flips above or below by viewport position); at most one card is open; Escape and a map click close it; keyboard focus lands in the card.

## Feature design

**Country key**: one module, `packages/domain/src/geo/country-key.ts`, resolves a bundled Natural Earth feature to ISO2: `ISO_A2_EH`, else `ISO_A2`, else `WB_A2`, plus a committed override map for the `-99` cases (France, Norway, Kosovo, Northern Cyprus, Somaliland and the other known ones). The hit layer, the brief builder, the ingest country tagging, `markets.country` and `news_items.country` all use it, so every join lands on the same key.

**Hit testing**: a transparent `countries` fill layer (Natural Earth 110m, bundled) is always mounted below every data layer. Click order: first a data feature under the cursor (card), else the country polygon (brief), else nothing. The instability choropleth stays a paint layer; it no longer owns the click.

**Country tagging at ingest**: every `map_events_latest` and `map_events` row gets `country` when it is written (one point in polygon test per new event), so the brief builder never scans polygons; its counts are one `group by country` query over `map_events_latest` for all countries at once.

**Country brief builder** (engine job every 15 minutes, all countries in the bundled set; a country whose webz job or conflict job just wrote rows is rebuilt sooner): writes one `country_briefs` row per ISO2, always, with empty sections where a source has nothing:

```json
{
  "country": "NE", "name": "Niger", "flag": "🇳🇪", "computed_at": "…",
  "instability": { "score": 71, "trend": "rising", "sub": { "unrest": 64, "conflict": 80, "security": 70, "information": 55 }, "observed_at": "…" },
  "scorecard": [ { "factor": "Unrest", "value": 64 }, { "factor": "Conflict", "value": 80 }, { "factor": "Security", "value": 70 }, { "factor": "Information", "value": 55 }, { "factor": "Hazards", "value": 40 } ],
  "economy": { "population": 24206636, "gdp_md": 12928, "income_group": "Low income", "economy": "7. Least developed region", "continent": "Africa", "subregion": "Western Africa", "observed_at": "2019-01-01" },
  "security": { "conflict_events_7d": 41, "bases": 2, "nuclear": 0, "chokepoints_nearby": 0, "observed_at": "…" },
  "hazards": { "quakes_7d": 0, "fires_24h": 118, "volcanoes_active": 0, "storms_active": 0, "air_quality_worst": 92, "observed_at": "…" },
  "news": [ { "id": 123, "headline": "…", "source": "webz", "site": "…", "published_at": "…", "sentiment_label": "negative", "url": "…" } ],
  "news_observed_at": "…",
  "markets": [ { "market_id": "…", "question": "…", "prices_bps": [6400, 3600], "resolve_at": "…" } ],
  "sources": { "instability": "GEV CII from GDELT", "economy": "Natural Earth", "news": ["Google News RSS", "webz.io (top 20)"], "hazards": ["USGS", "NASA FIRMS", "NASA EONET", "Open Meteo"] }
}
```

Field rules:
- `instability` from `country_instability` (score, `sub_u`, `sub_c`, `sub_s`, `sub_i`, `updated_at`); `trend` maps `up` → `rising`, `down` → `falling`, `stable` → `steady`, in the builder only.
- `scorecard` = the four sub scores plus a hazards score `min(100, 20 * count of active hazard kinds)`, where active means: quakes of magnitude 4.5 or more in 7 days, at least one fire in 24 hours, an open EONET volcano event, an open EONET storm event, worst air quality index of 100 or more, at least one conflict event in 24 hours.
- `economy` from the bundled Natural Earth properties; its `observed_at` is the data vintage year.
- `security` from `map_events_latest` layer `conflict` for the country over 7 days plus static bases, nuclear and chokepoints with the country tag.
- `hazards` from `map_events_latest` counts by layer and window with the country tag.
- `news` = the latest 30 `news_items` with `country` matching, webz rows first, then Google News, then the RSS feeds; `news_observed_at` = the max `published_at` of those rows.
- `markets` = `markets where country = $1 and status = 'open' order by resolve_at asc limit 3` for the overview (the Markets tab lists all with the same order).
- Every section's `observed_at` is the max `observed_at` of its own source rows (or its job's `last_success_at`), never `computed_at`.

**Brief panel** (side panel): header (flag, name, ISO, star to watch), action row (share link, expand), tabs Overview · Security · Economy · News · Markets. Overview shows the instability gauge with trend, the five factor scorecard, hazard counters, the top five headlines, the top three markets and "Create a market on Niger". Each section shows "updated x min ago" from its own `observed_at`; the header shows "brief built N min ago" from `computed_at`; an empty section shows "no data yet". The create action prefills the market draft with the country as region (`draftFromCountry`).

**Map cards** (MapLibre `Popup` anchored to the feature, one component `MapCard` with a per layer field set; the field names are the `props` keys the ingest writes):

| Layer | `props` keys shown |
|---|---|
| flights | `callsign`, `military` (civil or military), `type`, `reg`, `alt_ft`, `gs_kt`, `heading`; "track" toggle draws the last 5 minutes from `map_events` history |
| ships | `name`, `ship_type`, `flag`, `mmsi`, `sog_kt`, `cog`, `destination`, `nearest_port` (from the static layer at ingest), `observed_at` |
| quakes | `mag`, `depth_km`, `place`, `time`, `url` |
| fires | `confidence`, `frp_mw`, `satellite`, `acq_time` |
| volcanoes, storms | `title`, `category`, `magnitude`, `magnitude_unit`, `url` |
| airquality | `city`, `us_aqi`, `category`, `pm25` |
| satellites | `name`, `norad_id`, `alt_km`, `speed_km_s`, `period_min`, `class`; "orbit track" toggle draws the next 90 minutes propagated in the browser from the stored element set |
| cameras | the live image (client direct, refreshing), `city`, `provider`, `terms` |
| news | `headline`, `source`, `site`, `published_at`, `sentiment_label`; "read" expands `summary` in the card |
| quotes | `symbol`, `name`, `price`, `change_pct`, `sources_agreeing`, a 24 h sparkline from `quotes`; linked markets by `instrument_id`, never by distance |
| static (cables, pipelines, ports, bases, nuclear, intel, chokepoints) | `name`, `kind`, `notes` from the bundled properties |
| any | linked markets (within the layer's link radius, spec 0005 AC-5; quotes by instrument) and "Create a market on this" |

**API surface**:

| Endpoint | Method | Key inputs | Key outputs | Auth | Key errors |
|---|---|---|---|---|---|
| `/api/country` | GET | `iso` | `country_briefs.brief` | public | 404 only for an ISO outside the bundled set |
| `/api/map/[layer]/[eventKey]/track` | GET | layer, event key | last N positions from `map_events` | public | 404 |
| `/api/markets` | GET | `country?` or `bbox?` or `instrumentId?` | markets filtered | public | 400 |

**Value sourcing**:
| Action | Value | Source |
|---|---|---|
| Brief sections | as listed above | `country_briefs.brief` built by the engine from the named tables |
| Section freshness | `observed_at` per section | carried inside the brief per the field rules |
| Brief age | `computed_at` | the row |
| Card fields | per layer | the clicked feature's `props` (the ingest contract above) |
| Linked markets | markets within radius, or by instrument | `markets` with coordinates and `linkRadiusM` from the registry; `markets.instrument_id` for quotes |
| Create market prefill | region, coordinates, layer template | `prefill.ts` templates (every dynamic layer has one except cameras, spec 0006 AC-11) |
| Country of a market | ISO2 | `markets.country` (AC-14b) |

**Key invariants**:
- Only a country click opens the side panel from the map; every other click is a card.
- The brief never triggers an external request; it is a row read; a row exists for every country.
- A card is a single component with a field set per layer; the field names equal the ingest `props` keys.
- One country key module everywhere.

**Security model**: public reads. Nothing here writes.

**Critical test scenarios**:
- Click Niger polygon with instability off: the brief opens with all sections from the row; a section with no rows shows "no data yet", verifies **AC-14**.
- Click a plane: a card opens at the plane with the flight field set and linked markets; the side panel stays closed, verifies **AC-15**.
- A card at the viewport edge flips its anchor; Escape closes it, verifies **AC-15a**.
- A market created from the brief carries `country = 'NE'` and appears in the next brief build, verifies **AC-14b**.
- France (Natural Earth `ISO_A2 = -99`) resolves to `FR` in the hit layer, the builder and the news tag, verifies **AC-14**.
- Section freshness: with the fires job three hours stale, the hazards section says "updated 3 h ago" while the header says "brief built 2 min ago", verifies **AC-14a**.

## Rationale (short)

The engineer wants the map to explain things where they are and to reserve the side panel for the one thing dense enough to deserve it, a country. Tagging the country at ingest and building every brief in one grouped query is what makes the brief instant and cheap; carrying each section's own freshness is what keeps it honest.
