// Sample linkable markets standing in for a markets-by-viewport/radius read
// (spec 0005 AC-5). `/api/markets` is the spec's surface for this, but it is
// out of this slice's touched API surface (only app/api/map and
// app/api/geocode); the web server queries `markets` via `ST_DWithin` once that
// route exists. Positions sit near the sample static events in archetypes.ts
// (Hormuz, Suez, Ramstein, Diego Garcia) so the demo fusion finds real hits.
import type { LinkableMarket } from "./linking";

export const SAMPLE_MARKETS: LinkableMarket[] = [
  {
    marketId: "market-hormuz-transit",
    longitude: 56.3,
    latitude: 26.6,
    bindingKey: "chokepoint:hormuz",
  },
  {
    marketId: "market-suez-canal-transit",
    longitude: 32.35,
    latitude: 30.5,
    bindingKey: "chokepoint:suez",
  },
  {
    marketId: "market-gdelt-egypt-24h",
    longitude: 31.2,
    latitude: 30.0,
    bindingKey: "gdelt:conflict:EG",
  },
  { marketId: "market-ramstein-activity", longitude: 7.6, latitude: 49.44 },
  { marketId: "market-diego-garcia-activity", longitude: 72.4, latitude: -7.3 },
];
