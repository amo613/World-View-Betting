// The map class budget (spec 0020, rate limiting child): the map loads one request
// per active layer on every settled move, so its limit grows with the registry.
// The web passes the count from its layer registry; this package never imports it.

/** Highest map moves per minute a heavy user makes, times the safety factor of 3,
 * confirmed by the load profile (spec 0020 AC-27). The live profile of 2026-09-27
 * measured 19.4 moves per tab per minute (a move every 2 to 4 s, two tabs, every
 * layer on) and a peak of 487 map requests per minute; 3 × 19.4 = 58, so 60. */
export const MAP_MOVES_PER_MINUTE = 60;
/** Tabs a heavy user keeps open on the map at once. */
export const MAP_TABS = 2;

/** Requests per minute for `layerCount` fetchable map endpoints. */
export const mapBudget = (layerCount: number): number =>
  Math.max(1, layerCount) * MAP_MOVES_PER_MINUTE * MAP_TABS;
