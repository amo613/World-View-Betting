// The shared 2..8 outcome color palette (design.md's 8 categorical hues,
// `--viz-1`..`--viz-8` in globals.css). One place so the trade ticket's odds bar
// and the price chart color outcome `i` identically. Tailwind's JIT scans source
// for literal class names, so these stay as full literal strings (no template
// interpolation) even though they are picked by index at runtime.
export const OUTCOME_BG = [
  "bg-viz-1",
  "bg-viz-2",
  "bg-viz-3",
  "bg-viz-4",
  "bg-viz-5",
  "bg-viz-6",
  "bg-viz-7",
  "bg-viz-8",
] as const;

export const OUTCOME_TEXT = [
  "text-viz-1",
  "text-viz-2",
  "text-viz-3",
  "text-viz-4",
  "text-viz-5",
  "text-viz-6",
  "text-viz-7",
  "text-viz-8",
] as const;

/** The raw CSS color for outcome `i`, for SVG strokes (the chart canvas can't use Tailwind classes). */
export const OUTCOME_HEX = [
  "#4fc3f7",
  "#7e7bf0",
  "#b07ce8",
  "#e06ac7",
  "#34c6b3",
  "#9ccc65",
  "#f06e43",
  "#c9cdd6",
] as const;

const wrap = <T>(palette: readonly T[], i: number): T => {
  const v = palette[i % palette.length];
  if (v === undefined) throw new RangeError("empty palette");
  return v;
};

export const outcomeBg = (i: number): string => wrap(OUTCOME_BG, i);
export const outcomeText = (i: number): string => wrap(OUTCOME_TEXT, i);
export const outcomeHex = (i: number): string => wrap(OUTCOME_HEX, i);

/** A plain Yes/No market reads green and red (design.md yes/no tokens); every other
 * market keeps the categorical palette, so a Yes never looks like a data badge. */
export const isYesNo = (labels: readonly string[]): boolean =>
  labels.length === 2 && labels[0]?.toLowerCase() === "yes" && labels[1]?.toLowerCase() === "no";
export const toneBg = (labels: readonly string[], i: number): string =>
  isYesNo(labels) ? (i === 0 ? "bg-yes" : "bg-no") : outcomeBg(i);
export const toneText = (labels: readonly string[], i: number): string =>
  isYesNo(labels) ? (i === 0 ? "text-yes" : "text-no") : outcomeText(i);
export const toneHex = (labels: readonly string[], i: number): string =>
  isYesNo(labels) ? (i === 0 ? "#3fb27f" : "#e5534b") : outcomeHex(i);
