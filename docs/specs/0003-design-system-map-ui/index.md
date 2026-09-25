# 0003. Design system and map UI foundation

**Date**: 2026-09-19
**Status**: In Progress · AC-5 amended by [0016](../0016-db-first-platform-correction/0016-ui-direction.md) (the 3D globe is MapLibre's native globe, not deck.gl GlobeView)

## Summary

This sets the look and the UI foundation every screen builds on. The direction is Ground Station, a real operations console for the planet, dark and precise, deliberately not a generic dark admin template and deliberately not AI slop. It fixes the design tokens (color, type, spacing, radius, motion, icons) as CSS variables mapped into Tailwind, the base component set, the map shell with a 2D and a 3D globe mode and a layer registry, and the news shell, since news is the basis of the whole prediction market. Charts use liveline. This foundation ships the registry, the panel host, and the shells plus one exemplar layer; the specific data layers and panel contents come in their own feature specs. `/develop` then writes `design.md` and builds the components.

## Requirements

**User stories**:
- As a user, I want a distinctive, credible, fast console that makes the live world legible at a glance.
- As a builder of later screens, I want tokens, base components, a panel host, and a map layer registry ready, so I never invent a look or a primitive.
- As a news reader, I want headlines visible everywhere and placed on the map where they happen.

**Acceptance criteria** (the contract):
- **AC-1**: A `design.md` defines the token system (color, type, spacing, radius, elevation, motion, icons) with concrete values; tokens are CSS custom properties, mapped into the Tailwind theme, and `design.md` is the canonical value list. Screens read tokens, never hardcoded styles.
- **AC-2**: The palette is dark graphite (not pure black), off white text, one signature amber signal with clearly separated roles (live data, focus ring, primary action, each a distinct treatment, never decorative), two semantic colors (yes green, no red), and a categorical data viz palette of exactly 8 hues tuned for the dark ground; text and interactive contrasts meet WCAG 2.2 AA.
- **AC-3**: Typography is IBM Plex Sans for UI and IBM Plex Mono for all numeric and data readouts, with a pinned type ramp (sizes and weights) that has real contrast; the default Inter look is not used. Icons are Phosphor plus a small set of custom signature glyphs, never the Lucide default.
- **AC-4**: The base component set exists: Radix backed accessible primitives (dialog, popover, dropdown, tabs, tooltip, slider, toast, command palette), fully custom styled, plus the HUD shell components (status bar, news ticker shell, layer and filter rail, docked panel host, coordinate reticle, globe and layer controls, and an empty, error, and loading state kit).
- **AC-5**: The map shell has a 2D mode (MapLibre vector basemap with a deck.gl overlay) and a 3D globe mode (deck.gl GlobeView with a deck.gl tile basemap, not MapLibre), a graticule, and a layer registry that mounts and unmounts layers by viewport; it ships with at least one exemplar layer.
- **AC-6**: A cinematic eased fly to runs on searching or selecting a place, in both modes, and honors `prefers-reduced-motion`.
- **AC-7**: News has a first class shell: a persistent bottom ticker, map markers at a region, and a news panel with source tabs, reading from the news data; the specific sources and categories are wired in the feeds feature.
- **AC-8**: Charts use liveline, styled from the tokens and the data viz palette, covering the chart types listed in the design; any type liveline lacks is flagged for custom work.
- **AC-9**: `design.md` carries an anti slop guardrail checklist and the design honors it: no Inter default, no Tailwind blue monoculture, no purple to blue gradients, no glassmorphism everywhere, no uniform 16px radius, no centered card grids, no unstyled shadcn, no Lucide default icons, no emoji bullets, no meaningless 3D blobs, no vague copy.
- **AC-10**: WCAG 2.2 AA throughout: a visible focus ring distinct from live highlights, full keyboard navigation including map and layer controls, screenreader labels, and honored reduced motion.
- **AC-11**: The layout is responsive with named breakpoints: full console on wide screens, the right panel becomes a drawer on medium, and on phone the rail and panel become bottom sheets, the ticker stays as a compact strip, and the globe stays interactive with a reduced layer cap.
- **AC-12**: A live data state system exists: fresh, stale (with a last updated time), reconnecting, partial layer failure, and a gapped price series, plus a skeleton for initial load and an inline spinner only for user triggered actions.
- **AC-13**: The map holds a stated performance budget: a target of 60 frames per second with a 30 floor, a per layer rendered point cap with aggregation above it, viewport culling, and a maximum number of concurrent heavy layers.

## Options considered

Reasoning and alternatives: see [rationale.md](rationale.md).

## Decision

**Chosen option**: Option 1: A custom Ground Station design system on Tailwind with CSS variable tokens, Radix primitives for behavior fully custom styled, a 2D and 3D map shell on MapLibre and deck.gl, liveline for charts, Phosphor plus custom icons.

**Implementation skills**: `maplibre-tile-sources` (`maplibre/maplibre-agent-skills`, `.agents/skills/maplibre-tile-sources/`) · `deckgl` (`karlaugustnybo/deckgl-skill`, `.agents/skills/deckgl/`) · `deckgl-react` (`karlaugustnybo/deckgl-skill`, `.agents/skills/deckgl-react/`) · `deckgl-basemap` (`karlaugustnybo/deckgl-skill`, `.agents/skills/deckgl-basemap/`) · `deckgl-core` (`karlaugustnybo/deckgl-skill`, `.agents/skills/deckgl-core/`). The `dataviz` workflow skill guides the chart and categorical palette.

## Rationale

Reasoning: see [rationale.md](rationale.md).

## Feature design

This is a design foundation, so the design content stands in for a data model.

**Token system and its mechanism**: tokens are CSS custom properties on `:root` (for example `--color-ground`, `--space-4`, `--text-body`), and the Tailwind theme extends by referencing those variables, so `design.md` holds the canonical values and code reads the variables. This also keeps a future light or high contrast theme cheap (swap the variables).

**Design tokens** (concrete starting values, finalized in `design.md`):
| Token group | Values |
|---|---|
| Ground and surfaces | ground `#0B0E14`, surface `#12161F`, surface raised `#1A1F2B`, hairline border `#2A3140` |
| Text | primary `#E6E8EC`, muted `#9AA3B2`, faint `#5B6472` |
| Signature amber roles | signal `#F5A623` for live data (dot or pulse), focus ring (a 2px offset ring), and primary action (solid fill on graphite text); never decorative fills elsewhere |
| Semantic | yes or up `#3FB27F`, no or down `#E5534B` |
| Data viz | exactly 8 categorical hues from the `dataviz` skill ramp, tuned for the dark ground, distinct from the amber and the semantic pair |
| Type family | UI `IBM Plex Sans`, data and numerics `IBM Plex Mono`, real fallback stacks |
| Type ramp | display 30/36 600, h1 24/30 600, h2 20/26 600, h3 16/22 600, body 14/20 400, label 12/16 500 uppercase tracked, mono data 13/18 500 |
| Spacing | 4px base scale: 2, 4, 8, 12, 16, 24, 32, 48, 64 |
| Radius | 2px panels, 4px controls, 0 on data tables, never a uniform 16px |
| Elevation | hairline 1px borders and a faint inner glow over soft drop shadows |
| Icons | Phosphor for the general set, a few custom signature glyphs, never the Lucide default |
| Motion | ease `cubic-bezier(0.2, 0.8, 0.2, 1)`, 120ms controls, 600 to 1200ms camera fly to |

**Component inventory**:
- Radix backed, custom styled: dialog, popover, dropdown menu, tabs, tooltip, slider, toast, command palette.
- HUD shell, custom built: top status bar (UTC clock, connection and staleness, RPC budget, session spend), bottom news ticker shell, left command column (identity, layers, filters, live intelligence), docked panel host on the right (its tenants such as market detail, order ticket, and chat are built by their own feature specs), coordinate reticle, globe and layer controls, and the empty, error, and loading kit.

**Layout (deliberately asymmetric, not a symmetric frame)**: the weight sits left in a wider command column, the globe is offset toward the upper right, a narrower context panel appears on the right only on selection, and the news ticker runs along the bottom. This asymmetry creates grid tension rather than a centered console.

**Signature element, the coordinate reticle**: a thin crosshair that tracks the cursor or the keyboard focus on the map, with a live mono readout of latitude, longitude, and the nearest event or market; it snaps to a selected market and fades when idle. It is a real instrument, not decoration.

**Map and globe shell**:
- 2D mode: a MapLibre dark vector basemap with a deck.gl overlay (the `deckgl-basemap` composition).
- 3D mode: a deck.gl GlobeView with a deck.gl tile layer for the dark basemap (MapLibre does not render under GlobeView), a faint graticule.
- A 2D and 3D toggle, a layer registry that mounts and unmounts layers by viewport, and an eased fly to in both modes.
- Performance budget: target 60 frames per second, 30 floor; a per layer rendered point cap with deck.gl aggregation above it; viewport culling; a cap on concurrent heavy layers.

**News shell** (first class): a persistent bottom ticker, map markers at an item's region, and a news panel with source tabs, all reading from the news data (spec 0002). The concrete sources, the categories (World, Tech, Finance, Commodity, Energy, Good News), and an optional live video are wired in the feeds feature (spec 0007), not here.

**Charts (liveline)**: the required types are an odds line or area over time, a market card sparkline, a price history line, and a news volume bar; a candlestick is flagged as possible custom work if liveline lacks it. All colored from the tokens.

**Live data states**: fresh; stale with a last updated time and a subtle tint; reconnecting shown in the status bar; partial layer failure shown as a layer badge; a gapped price series drawn with a dashed gap. Skeletons on initial load, an inline spinner only for a user triggered action.

**Value sourcing**:
| Action | Value produced / displayed | Source |
|---|---|---|
| Render any styled element | token values | `design.md` CSS variables, the single source |
| Reticle readout | latitude, longitude, nearest item | the map camera and the rendered layer data, never invented |
| Odds chart | price series | `price_ticks` (spec 0002) via liveline |
| Stale indicator | last updated time | the feed or mirror timestamp for that data |

**Key invariants**:
- All styling comes from tokens (CSS variables); no ad hoc colors or spacings.
- Amber has separated roles (live, focus, primary), never a decorative accent.
- Every interactive element has a visible focus state, distinct from live highlights, and a keyboard path.
- The anti slop guardrail checklist in `design.md` is a review gate for every screen.
- News has a visible surface on every main view.

**Security model**: none specific; presentation only. It must not display a value the viewer may not see; access control lives in the data and API layers.

**Configuration required**:
- IBM Plex Sans and IBM Plex Mono, self hosted or from Google Fonts, with real fallback stacks. No secrets.

**Critical test scenarios**:
- Happy path: the 3D globe renders with the deck.gl tile basemap, a graticule, and one exemplar layer, plus the status bar, news ticker shell, and the panel host, verifies AC-4, AC-5, AC-7.
- Modes: toggling 2D and 3D swaps the basemap path without losing camera focus, verifies AC-5.
- Motion: a fly to eases smoothly, and with reduced motion set it jumps, verifies AC-6, AC-10.
- Anti slop: a design review against the guardrail checklist passes, verifies AC-9.
- Accessibility: every control including layer toggles is keyboard operable with a visible focus ring distinct from live amber, verifies AC-10.
- Responsive: at phone width the rail and panel become sheets, the ticker stays, and the globe stays interactive, verifies AC-11.
- Live states: a lagging feed shows stale with a last updated time, a dropped layer shows a failure badge, verifies AC-12.
- Performance: a heavy layer aggregates above the point cap and holds the frame budget, verifies AC-13.

## Build plan

Ordered as a thin design foundation first (Tracer Bullet).

1. Write `design.md`: the token system as CSS variables plus the type ramp, spacing, icons, and the anti slop guardrail checklist, satisfies **AC-1**, **AC-2**, **AC-3**, **AC-9**.
2. Wire Tailwind to the CSS variable tokens, load IBM Plex Sans and Mono and the Phosphor icons, satisfies **AC-1**, **AC-3**.
3. Build the Radix backed base primitives including the command palette, fully custom styled, satisfies **AC-4**, **AC-10**.
4. Build the HUD shell: status bar, layer rail, docked panel host, coordinate reticle, and the empty, error, loading, and live data state kit, satisfies **AC-4**, **AC-12**.
5. Build the map shell: 2D MapLibre plus deck.gl, 3D deck.gl GlobeView with a deck.gl tile basemap, graticule, the layer registry, one exemplar layer, the eased fly to, and the performance budget, satisfies **AC-5**, **AC-6**, **AC-13**.
6. Build the news shell: ticker, map markers, news panel with source tabs, satisfies **AC-7**.
7. Wire liveline charts with the token palette for the listed chart types, satisfies **AC-8**.
8. Accessibility and responsive pass: contrast, focus, keyboard, reduced motion, breakpoints, satisfies **AC-10**, **AC-11**.

## Consequences

**Positive**:
- A distinctive, credible look with a real point of view, far from the generic AI template.
- CSS variable tokens plus base components and a panel host make later slices fast and consistent, and keep a future theme cheap.
- Two map modes match the reference consoles and give both a fast 2D view and a grandiose 3D globe with no paid tiles.
- News is designed in from the start.

**Negative / tradeoffs**:
- Two map modes double the map surface (two basemap paths) versus a single mode.
- A bespoke look and custom shell cost more up front than a default kit.
- A striking dark aesthetic needs careful contrast work to stay accessible.
- liveline is a smaller charting library, so some chart types may need custom work.

**Neutral**:
- Radix gives behavior and accessibility, but every component is styled from scratch, so none carry a default library look.
- The exact 8 data viz hues and the reticle detail are finalized in `design.md`.

## Follow-up

- [ ] Add a `news_items` table and a `country_instability` table to the data model (spec 0002 update) so news and the instability heat layer have typed homes; the shells here read from them.
- [ ] liveline (`benjitaylor/liveline`) is a GitHub dependency, not an installed skill; pin it and record it in `AGENTS.md` at `/audit`.
- [ ] The WorldMonitor screenshots (received) are the source list for the map layers (Feature 6) and the feeds and categories, World, Tech, Finance, Commodity, Energy, Good News, plus country instability and escalation (Feature 7); v1 ships a curated subset and the model accommodates the full breadth.
- [ ] Confirm the deck.gl tile basemap source for the 3D globe (a free dark raster or vector tile set) during build.
- [ ] Consider a light and high contrast theme variant later; v1 commits to the dark Ground Station look, and CSS variable tokens keep it cheap.

## Rationale

Reasoning, options, references, and the anti slop research: see [rationale.md](rationale.md).
