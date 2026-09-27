// The shareable view in the URL (spec 0019 AC-6): the open market, country and
// section, the left column, the active layers and the map view. Pure: read a
// search string, write one.
import { LAYERS, type LayerId } from "./registry";

export interface MapView {
  lon: number;
  lat: number;
  zoom: number;
  /** West, south, east, north of the visible map; not written to the URL. */
  bounds?: [number, number, number, number];
}

export interface UrlState {
  market?: string;
  country?: string;
  nav?: string;
  left?: string;
  layers?: LayerId[];
  view?: MapView;
  /** An OSINT event to show (an alert's link, spec 0021 AC-15); read, never written. */
  osint?: string;
}

const NAVS = new Set(["portfolio", "chat", "account", "prices", "leaderboard", "analysis", "news"]);
const LEFTS = new Set(["markets", "layers"]);
const LAYER_IDS = new Set<string>(LAYERS.filter((l) => !l.hidden).map((l) => l.id));

export function readUrlState(search: string): UrlState {
  const p = new URLSearchParams(search);
  const out: UrlState = {};
  const market = p.get("market");
  if (market && /^\d+$/.test(market)) out.market = market;
  const country = p.get("country");
  if (country && /^[A-Za-z]{2}$/.test(country)) out.country = country.toUpperCase();
  const nav = p.get("nav");
  if (nav && NAVS.has(nav)) out.nav = nav;
  const osint = p.get("osint");
  if (osint && /^\d{1,20}$/.test(osint)) out.osint = osint;
  const left = p.get("left");
  if (left && LEFTS.has(left)) out.left = left;
  const layers = p.get("layers");
  if (layers !== null)
    out.layers = layers.split(",").filter((id): id is LayerId => LAYER_IDS.has(id));
  const view = p.get("view")?.split(",").map(Number);
  if (view && view.length === 3 && view.every(Number.isFinite)) {
    const [lon = 0, lat = 0, zoom = 0] = view;
    if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && zoom >= 0 && zoom <= 22)
      out.view = { lon, lat, zoom };
  }
  return out;
}

export function writeUrlState(s: UrlState): string {
  const p = new URLSearchParams();
  if (s.market) p.set("market", s.market);
  if (s.country) p.set("country", s.country);
  if (s.nav) p.set("nav", s.nav);
  if (s.left) p.set("left", s.left);
  if (s.layers) p.set("layers", s.layers.join(","));
  if (s.view)
    p.set("view", `${s.view.lon.toFixed(2)},${s.view.lat.toFixed(2)},${s.view.zoom.toFixed(1)}`);
  const q = p.toString().replace(/%2C/g, ",");
  return q ? `?${q}` : "";
}
