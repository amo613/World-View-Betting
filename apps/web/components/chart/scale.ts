// Pure coordinate math for the dependency-free price chart (no chart lib: plain
// SVG). Kept separate from the component so the scaling itself is unit tested
// without rendering anything.

/** Map a value series onto an SVG viewport `[0,width] x [0,height]`, y flipped so
 * a higher value sits higher on screen, as a `"x,y x,y ..."` polyline point
 * string. A single point renders at x = 0. */
export function toPolylinePoints(
  values: number[],
  width: number,
  height: number,
  minV: number,
  maxV: number,
): string {
  const span = maxV - minV || 1;
  return values
    .map((v, i) => {
      const x = values.length > 1 ? (i / (values.length - 1)) * width : 0;
      const y = height - ((v - minV) / span) * height;
      return `${x.toFixed(2)},${y.toFixed(2)}`;
    })
    .join(" ");
}

/** `count` evenly spaced indices into a series of `length` (always including the
 * first and last), deduplicated — for an x-axis label row under the chart. */
export function sampleIndices(length: number, count: number): number[] {
  if (length <= 0) return [];
  if (count <= 1 || length === 1) return [0];
  const out: number[] = [];
  for (let i = 0; i < count; i++) out.push(Math.round((i * (length - 1)) / (count - 1)));
  return [...new Set(out)];
}
