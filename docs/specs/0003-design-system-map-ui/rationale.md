# 0003. Design system and map UI foundation, decision record

Reasoning for [index.md](index.md). This file is the why.

## Context

Every screen in the product depends on a look and a set of primitives that do not exist yet. The product is a live world console fused with a money market, so the design carries two loads at once: it must feel grandiose and unique, and it must feel credible enough that people trust it with funds. The user was explicit that it must not look like AI slop and must not copy the reference projects one to one; their other products always look distinctive and adapt.

Three forces shape the decision. Distinctiveness: a generic template or a default component kit would read as AI output and undercut trust. Credibility and legibility: this is a dark, data heavy console people watch for a long time, so contrast, density, and precise numerics matter. News centrality: news is the basis of the whole market, not a side feature, so it must have a first class place in the UI from the start, shown where it happens on the map.

## Options considered

### Option 1: A custom Ground Station system on Tailwind, Radix for behavior, deck.gl GlobeView, liveline

Custom tokens and a bespoke HUD look, Radix primitives for accessible behavior but styled entirely from scratch, deck.gl GlobeView for the globe, liveline for charts.

**Pros**:
- A real point of view and a unique look, the opposite of the generic template.
- Radix gives correct accessible behavior without imposing a default appearance.
- Free grandiose globe and the user's known chart library.

**Cons**:
- More up front work than dropping in a kit.

### Option 2: A full UI kit plus a prebuilt map dashboard template

Adopt a complete component kit and a ready dashboard shell.

**Pros**:
- Fastest to a working screen.

**Cons**:
- Reads as generic, the AI slop risk the user explicitly rejected, and hard to make grandiose.
- Heavier bundle and fighting the kit's opinions to get a custom look.

### Option 3: Default shadcn look with a generic dark theme

Use shadcn components close to their defaults on a stock dark theme.

**Pros**:
- Quick and familiar.

**Cons**:
- Unstyled shadcn is itself one of the named AI slop tells; not unique, not credible for a money product.

## Rationale

Option 1 is the only one that meets the product's core promise. The whole appeal is a console that looks grandiose and singular, and a default kit or stock shadcn would land exactly in the generic look the research below flags, which for a market that handles funds also costs trust. Radix gives the accessible behavior of dialogs, menus, and sliders, but styled from scratch it carries none of the default library appearance, so we get uniqueness and accessibility together, which is the mix the user left to my judgment. deck.gl GlobeView delivers the grandiose globe with no paid tiles, matching the free and fast goals. liveline is the user's chosen and already used chart library, so charts reuse known ground. News is designed in as a first class surface (ticker, map markers, panel) because it is the basis of the market, not a decoration.

## Anti slop research (evidence)

Checked 2026-09-19, to know precisely what to avoid and what to do instead.

Tells to avoid: Inter as the default face; the Tailwind blue monoculture and purple to blue gradients; glassmorphism everywhere; a uniform 16px radius and identical padding; fully centered layouts and identical card grids; unchanged shadcn components; meaningless 3D blobs and stock gradients; emoji bullet lists; vague aspirational copy; a single accent overused.

What premium, distinctive design does instead: restraint over spectacle; a real typographic system with genuine contrast, not a default face; a restrained two to three accent palette; real content density and specific copy; custom iconography and a signature element; motion with purpose and real easing; asymmetric grid tension over centered uniformity.

Dark dashboard and HUD standards: dark grays or navy, never pure black; off white text, not pure white; medium weights so text does not fade; precise small type with generous spacing; monospaced numerics; layered depth and breathing room; a restrained saturated accent for live data; subtle grid lines and precise alignment; AA contrast as a signal of institutional rigor.

The Ground Station direction applies all of this: graphite ground, off white text, one amber signal accent plus two semantic colors, IBM Plex Sans with IBM Plex Mono numerics, asymmetric console layout with a coordinate reticle signature, hairline grid lines, and motion only where it means something. The reference WorldMonitor uses a phosphor green accent; we deliberately choose amber so the console reads as its own product, not a clone, which is exactly the uniqueness the user asked for.

## References

**Project sources** (verifiable):
- [spec 0001](../0001-stack-and-architecture/index.md): Next.js, React, MapLibre and deck.gl, the free and fast goals.
- [spec 0002](../0002-data-model/index.md): `price_ticks` for charts and the market and outcome data the UI shows; the news home this spec asks to add.
- `docs/scope/scope.md`, Feature 4: the design system and map UI foundation intent.
- The reference projects God's Eye View, Osiris, and especially WorldMonitor for the news centric intelligence console feel (inspiration, not copied).
- Installed skills: `maplibre-tile-sources`, `deckgl` and its sub skills for the map and globe; the `dataviz` workflow skill for the chart palette.

**Practices and standards**:
- Restraint, a real type system with contrast, a restrained palette, a signature element, motion with purpose.
- Dark HUD standards: graphite not black, off white text, monospaced numerics, hairline grids, one live accent.
- WCAG 2.2 AA as a baseline, not an afterthought.

**Links** (web verified):
- [liveline](https://github.com/benjitaylor/liveline)
- [925studios, AI slop web design guide](https://www.925studios.co/blog/ai-slop-web-design-guide)
- [How to make a website look premium](https://bycrawford.com/blog/how-to-make-a-website-look-premium)
- [Dark mode dashboard design principles](https://www.qodequay.com/dark-mode-dashboards)
- [MapLibre, deck.gl, Cesium comparison](https://npmtrends.com/cesium-vs-deck.gl-vs-maplibre-gl)
