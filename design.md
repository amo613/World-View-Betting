# design.md: Ground Station design system (spec 0003)

The canonical value list for the look. It is a real operations console for the planet:
dark, precise, distinctive, deliberately not a generic dark admin template and not AI slop.
Every screen reads these tokens (CSS custom properties, mapped into Tailwind), never hardcoded
styles. This file is the source of truth for the values.

## Tokens (CSS custom properties on `:root`)

### Ground and surfaces

| Token                    | Value     | Use                                            |
| ------------------------ | --------- | ---------------------------------------------- |
| `--color-ground`         | `#0B0E14` | app background (dark graphite, not pure black) |
| `--color-surface`        | `#12161F` | panels, cards                                  |
| `--color-surface-raised` | `#1A1F2B` | popovers, raised panels                        |
| `--color-border`         | `#2A3140` | hairline borders                               |

### Text

| Token                | Value     | Use                      |
| -------------------- | --------- | ------------------------ |
| `--color-text`       | `#E6E8EC` | primary text (off white) |
| `--color-text-muted` | `#9AA3B2` | secondary text           |
| `--color-text-faint` | `#5B6472` | tertiary, disabled       |

### Signature amber (separated roles, never decorative)

| Token                | Value     | Role                                              |
| -------------------- | --------- | ------------------------------------------------- |
| `--color-signal`     | `#F5A623` | live data only (a dot or pulse)                   |
| `--color-focus`      | `#F5A623` | focus ring, a 2px offset ring, distinct from live |
| `--color-primary`    | `#F5A623` | primary action, solid fill with graphite text     |
| `--color-on-primary` | `#0B0E14` | text on the primary fill                          |

Amber is used for exactly these three roles. It never appears as a decorative accent.

### Semantic

| Token         | Value     | Use            |
| ------------- | --------- | -------------- |
| `--color-yes` | `#3FB27F` | yes, up, gain  |
| `--color-no`  | `#E5534B` | no, down, loss |

### Data viz (exactly 8 categorical hues, tuned for the dark ground, distinct from amber and the semantic pair)

`--viz-1 #4FC3F7` · `--viz-2 #7E7BF0` · `--viz-3 #B07CE8` · `--viz-4 #E06AC7` · `--viz-5 #34C6B3` · `--viz-6 #9CCC65` · `--viz-7 #F06E43` · `--viz-8 #C9CDD6`

### Typography

- UI family: `IBM Plex Sans` (via `next/font/google`), fallback `ui-sans-serif, system-ui, sans-serif`.
- Data and numerics: `IBM Plex Mono`, fallback `ui-monospace, "SF Mono", monospace`. All numeric and data readouts use the mono family.
- The default Inter look is not used.

Type ramp (size/line-height weight):

| Name      | Value                         |
| --------- | ----------------------------- |
| display   | 30/36 600                     |
| h1        | 24/30 600                     |
| h2        | 20/26 600                     |
| h3        | 16/22 600                     |
| body      | 14/20 400                     |
| label     | 12/16 500, uppercase, tracked |
| mono-data | 13/18 500                     |

### Spacing (4px base)

`--space-1 2` · `--space-2 4` · `--space-3 8` · `--space-4 12` · `--space-5 16` · `--space-6 24` · `--space-7 32` · `--space-8 48` · `--space-9 64` (pixels)

### Radius

`--radius-panel 2px` · `--radius-control 4px` · `--radius-table 0`. Never a uniform 16px.

### Elevation

Hairline 1px borders plus a faint inner glow, over soft drop shadows. `--shadow-glow: inset 0 0 0 1px rgba(245,166,35,0.08)`.

### Icons

Phosphor (`@phosphor-icons/react`) for the general set, plus a few custom signature glyphs (the reticle, the layer marks). Never the Lucide default. Never emoji bullets.

### Motion

- Ease: `cubic-bezier(0.2, 0.8, 0.2, 1)`.
- Controls: 120ms. Camera fly to: 600 to 1200ms.
- All motion honors `prefers-reduced-motion` (fly to jumps, transitions collapse).

## Live data states

- fresh: normal.
- stale: a subtle tint plus a mono "updated Xs ago" readout.
- reconnecting: shown in the status bar.
- partial layer failure: a badge on the layer in the rail.
- gapped price series: drawn with a dashed gap.
- initial load: skeletons. A user triggered action: an inline spinner only.

## Layout (deliberately asymmetric)

Weight sits left in a wider command column; the globe is offset toward the upper right; a narrower
context panel appears on the right only on selection; the news ticker runs along the bottom. This
asymmetry creates grid tension rather than a centered console. Responsive: full console wide, right
panel becomes a drawer on medium, rail and panel become bottom sheets on phone (the ticker stays a
compact strip, the globe stays interactive with a reduced layer cap).

## Anti slop guardrail checklist (a review gate for every screen)

- [ ] No Inter default (IBM Plex Sans/Mono only).
- [ ] No Tailwind blue monoculture (the palette is graphite + amber + the tuned viz hues).
- [ ] No purple to blue gradients.
- [ ] No glassmorphism everywhere.
- [ ] No uniform 16px radius (2px panels, 4px controls, 0 tables).
- [ ] No centered card grids as the default layout (the console is asymmetric).
- [ ] No unstyled shadcn or default component library look (Radix behavior, fully custom styled).
- [ ] No Lucide default icons (Phosphor plus custom glyphs).
- [ ] No emoji bullets.
- [ ] No meaningless 3D blobs or decorative gradients.
- [ ] No vague copy (labels are precise and instrument like).
- [ ] Amber only for live, focus, and primary, never decorative.
- [ ] Text and interactive contrast meets WCAG 2.2 AA; focus ring is distinct from the live amber.

## Accessibility

WCAG 2.2 AA throughout: a visible focus ring distinct from live highlights, full keyboard navigation
including the map and layer controls, screenreader labels, honored reduced motion.
