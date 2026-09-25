# 0016 child: UI direction (full bleed globe, dense HUD, brief and cards)

## Summary

The console must read as a serious operations product on the level of WorldMonitor and Osiris, not a small globe with plain boxes. The globe fills the viewport with the HUD laid over it, the data is dense and typographically precise, every panel and card follows one card system, and the country brief and the map cards are designed screens, not lists of key value pairs. The design source is the reference screenshots the engineer provided (WorldMonitor country brief, Osiris satellite and ship cards, the satellite shell globe) applied to the spec 0003 token system, which stays. This child amends spec 0003 AC-5 (the globe stays MapLibre's native globe, which works; deck.gl GlobeView threw) and owns umbrella AC-18.

## Requirements

- **AC-18** as written in the umbrella `index.md`.
- **AC-18a**: the design checklist below is a review gate; a screen that fails an item does not ship.

## Feature design

**Design source**: the engineer's screenshots (WorldMonitor country page: header with flag and star, action row, Summary and Full brief switch, section tabs, instability index, resilience scorecard; Osiris: satellite card with altitude, orbit, period, speed, latitude, longitude, NORAD id, class and an "orbit track on globe" action; ship card with flag and navy, type, speed, course, MMSI, nearest base, last seen; a globe shell dense with satellites and orbits). Tokens, type ramp, spacing, radius and the amber roles come from spec 0003 and `design.md`.

**Layout**:
- Globe: MapLibre native globe (`setProjection globe`) fills the whole main area; initial camera zoom about 1.9 centered on the last viewed position (default Europe and Africa) so the globe spans roughly ninety percent of the viewport height; a thin atmosphere glow and a faint graticule; the mercator 2D toggle stays.
- HUD over the globe: top status bar (clock, live dot, feed freshness summary, session state, RPC budget), left command column (search, layer rail with counts per layer, filters), bottom news ticker, bottom left reticle readout, bottom right attribution strip. The right side panel appears only for the country brief, markets and account, chat and vault; width 420 px on wide screens, a drawer on medium, a sheet on phone (spec 0003 AC-11).
- Nav tabs (Markets, Portfolio, Vault, Chat, Account) move into the left command column top as icon plus label buttons; the top right keeps only the wallet chip.

**Card system** (one component, four sizes):
- `Card`: hairline border, surface raised background, 2 px radius, 12 px padding, label row in 11 px uppercase tracked mono, value row in 15 px semibold mono; a `tone` for yes, no, signal.
- `StatTile` (2 up grid), `DataRow` (label left, value right), `Gauge` (instability arc with score and trend arrow), `Sparkline` (24 h series, token colored), `Badge` (live, stale, source).
- Map card: 300 px wide, dark surface, title row with the layer glyph and a source badge, field grid 2 columns, footer with linked markets and the create action; anchored with a 6 px caret; flips at the viewport edge.

**Country brief screen**: header (flag emoji at 24 px, name in h1, ISO in mono, star), action row (share, expand), tabs, Overview stack: gauge with trend and "updated x min ago", scorecard as five horizontal bars, hazard counters as a 5 up tile row with glyphs, headlines as a dense list with source and sentiment dot, markets as cards with the odds bar and a sparkline, the create market primary button in amber. Every section carries its freshness in the label row.

**Trade ticket**: odds bar, outcome buttons in the data viz palette, mono inputs, the preview table, session line, primary amber action, the Solscan link line under the notice. Loading states are skeletons, never spinners for data.

**Vault screen**: top strip of four stat tiles (NAV per share, capital with reserved and at risk hint, 7 day APR, fee pool), the provider block (shares, value, pending fees with the claim button, locked until), the deposit and withdraw tabs, previews, Solscan link.

**Account screen**: identity block (wallet chip with copy), balances tiles, faucet, the session block, quick links.

**Design checklist** (the review gate, in addition to spec 0003 AC-9):
- The globe fills the viewport; no letterboxed small sphere.
- No panel is a bare list of `key: value` text; every value sits in a tile, row or card with a label in the mono uppercase style.
- Numbers are mono; text is Plex Sans; no default sans.
- Every data surface shows freshness (updated x min ago or a live dot).
- One amber primary action per screen; no decorative amber.
- Cards on the map, briefs in the panel; nothing else opens the panel from the map.
- Density: at 1440 px wide the Overview tab shows the gauge, scorecard, hazards, five headlines and three markets without scrolling.
- Empty and error states use the spec 0003 kit; no raw error strings.
- Reduced motion honored; focus rings visible; all controls keyboard reachable.
- Security headers (the session key lives in the browser): a strict `Content-Security-Policy` (no inline scripts, `script-src` limited to self and the Privy origins, `img-src` allow listed to the camera providers and the tile host, `connect-src` to self, the RPC lane and the realtime socket); every feed derived string (headlines, camera names, chat) rendered as text, never as HTML; external links carry `rel="noopener noreferrer"`.

**Value sourcing**:
| Screen element | Value | Source |
|---|---|---|
| Layer counts in the rail | rows in view per layer | the layer response length |
| Freshness | age | `feeds.last_success_at`, section `observed_at` |
| Status bar RPC budget | lane utilization | engine metrics endpoint once slice 12 lands; until then the label reads "rpc n/a" not a fake number |
| Everything else | as in the other children | their tables |

**Critical test scenarios**:
- Visual review at 1440 and 390 px against the checklist, verifies **AC-18**, **AC-18a**.
- The initial camera renders the globe at about ninety percent of the viewport height, verifies **AC-18**.
- Keyboard walk through rail, brief tabs and a map card, verifies spec 0003 AC-10.

## Rationale (short)

The tokens were right; the composition was not. The reference products earn their credibility from a full bleed globe, density and consistent instruments. Keeping MapLibre's native globe avoids reopening the deck.gl failure and keeps the map keyless; the work is composition, the card system and the two designed screens.
