// Query parameter parsing shared by the routes, pure.

/** A number from a query parameter, NaN when it is absent or blank. `Number(null)` is 0,
 * which would turn a missing coordinate into the point 0,0. */
export function numberParam(sp: URLSearchParams, key: string): number {
  const v = sp.get(key);
  return v === null || v.trim() === "" ? Number.NaN : Number(v);
}

/** A keyset cursor `<epoch>:<id>` (the epoch may carry microseconds): the rows strictly
 * older than this (time, id) pair come next. Null when it is malformed. */
export function parseCursor(v: string): { at: string; id: string } | null {
  const m = /^(\d{1,12}(?:\.\d{1,6})?):(\d{1,20})$/.exec(v);
  return m ? { at: m[1]!, id: m[2]! } : null;
}
