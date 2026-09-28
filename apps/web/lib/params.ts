// Query parameter parsing shared by the routes, pure.

/** A number from a query parameter, NaN when it is absent or blank. `Number(null)` is 0,
 * which would turn a missing coordinate into the point 0,0. */
export function numberParam(sp: URLSearchParams, key: string): number {
  const v = sp.get(key);
  return v === null || v.trim() === "" ? Number.NaN : Number(v);
}
