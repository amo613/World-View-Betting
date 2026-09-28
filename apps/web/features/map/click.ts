// The click model (spec 0016 click model child, AC-14, AC-15), as a pure resolver
// so the order is unit tested without MapLibre: a data feature under the cursor
// wins (a card at that point, or a bin expands), else the country polygon under
// the cursor (the brief in the side panel), else nothing (which closes any card).
import type { ClickedFeature } from "./fusion";

export interface CountryHit {
  iso: string;
  name: string;
}

export type ClickAction =
  | { kind: "card"; feature: ClickedFeature }
  | { kind: "expand"; feature: ClickedFeature }
  | { kind: "country"; country: CountryHit }
  | { kind: "none" };

/** `features` are the rendered data features under the cursor, front most first;
 * `country` is the hit layer's polygon under the cursor. */
export function resolveClick(
  features: readonly (ClickedFeature | null)[],
  country: CountryHit | null,
): ClickAction {
  const feature = features.find((f): f is ClickedFeature => f !== null);
  if (feature) return feature.isBin ? { kind: "expand", feature } : { kind: "card", feature };
  if (country) return { kind: "country", country };
  return { kind: "none" };
}

/** A MapLibre popup must never cover the point it explains (AC-15a): anchor the
 * card below the point in the top half of the viewport and above it in the bottom
 * half, flipping left or right near the side edges. */
export function popupAnchor(
  point: { x: number; y: number },
  viewport: { width: number; height: number },
): "top" | "bottom" | "top-left" | "top-right" | "bottom-left" | "bottom-right" {
  const below = point.y < viewport.height / 2; // the card hangs below the point
  const nearLeft = point.x < viewport.width * 0.25;
  const nearRight = point.x > viewport.width * 0.75;
  if (below) return nearLeft ? "top-left" : nearRight ? "top-right" : "top";
  return nearLeft ? "bottom-left" : nearRight ? "bottom-right" : "bottom";
}

/** What the HUD covers at the map's top (status bar) and bottom (reticle, attribution,
 * ticker), and the popup's offset plus caret. */
export const CARD_TOP_RESERVE = 44;
export const CARD_BOTTOM_RESERVE = 104;
const CARD_GAP = 24;
/** A card is never squeezed below this; it scrolls inside instead. */
export const CARD_MIN_HEIGHT = 220;

/** The tallest the card may be so it stays between the HUD bars on its side of the
 * point (the anchor puts it below or above); a longer card scrolls inside. */
export function cardMaxHeight(
  point: { y: number },
  anchor: ReturnType<typeof popupAnchor>,
  viewportHeight: number,
): number {
  const space = anchor.startsWith("top")
    ? viewportHeight - CARD_BOTTOM_RESERVE - point.y
    : point.y - CARD_TOP_RESERVE;
  return Math.max(CARD_MIN_HEIGHT, Math.floor(space - CARD_GAP));
}
