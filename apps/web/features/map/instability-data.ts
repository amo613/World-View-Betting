// Country polygons and metadata (Natural Earth 110m, bundled) plus the pure
// scoring of the instability choropleth from mirror rows (spec 0005 AC-7, spec
// 0016 AC-1): the engine's `country_instability` score per ISO2 and the 24 hour
// conflict event count per ISO2 (tagged at ingest). No upstream fetch here; the
// routes read rows and hand them to `scoreCountries`. The country key is the one
// shared module, so the choropleth, the brief and the news tag agree.
import { readFileSync } from "node:fs";
import path from "node:path";
import type { Feature, FeatureCollection } from "geojson";
import { isoOfFeature, isoOfName } from "@gev/domain/geo";

let countriesCache: FeatureCollection | null = null;
export function countriesGeo(): FeatureCollection {
  if (!countriesCache) {
    const file = path.join(process.cwd(), "public/map/countries.geojson");
    countriesCache = JSON.parse(readFileSync(file, "utf8")) as FeatureCollection;
  }
  return countriesCache;
}

const nameOf = (props: Record<string, unknown>): string =>
  (typeof props.ADMIN === "string" && props.ADMIN) ||
  (typeof props.NAME === "string" && props.NAME) ||
  "Unknown";

/** Fill each polygon with the engine's index (cii-v3, no floors); the 24 hour
 * conflict event count rides along for the card. A country with no score renders
 * transparent (`_score` null). */
export function scoreCountries(
  countries: FeatureCollection,
  scores: Record<string, number>,
  events: Record<string, number>,
): FeatureCollection {
  const features: Feature[] = countries.features.map((f) => {
    const props = f.properties ?? {};
    const iso = isoOfFeature(props);
    const name = nameOf(props);
    const count = iso ? (events[iso] ?? 0) : 0;
    const value = iso ? (scores[iso] ?? 0) : 0;
    const score = value > 0 ? Math.round(value) : null;
    return {
      type: "Feature",
      geometry: f.geometry,
      properties: {
        _name: name,
        _country: iso,
        _score: score,
        _events: count,
        iso: iso ?? "",
        name,
        score,
      },
    };
  });
  return { type: "FeatureCollection", features };
}

export interface CountryMeta {
  name: string;
  iso: string | null;
  continent: string | null;
  subregion: string | null;
  population: number | null;
  gdpMdUsd: number | null;
  incomeGroup: string | null;
  economy: string | null;
}

const str = (v: unknown): string | null => (typeof v === "string" && v && v !== "-99" ? v : null);
const num = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;

/** A country's Natural Earth metadata by ISO2, ISO3, name or common name. */
export function countryMeta(key: string): CountryMeta | null {
  const features = countriesGeo().features;
  const iso = isoOfName(key, features);
  const f = iso ? features.find((x) => isoOfFeature(x.properties ?? {}) === iso) : undefined;
  if (!f) return null;
  const p = f.properties ?? {};
  return {
    name: str(p.NAME) ?? str(p.ADMIN) ?? key,
    iso,
    continent: str(p.CONTINENT),
    subregion: str(p.SUBREGION),
    population: num(p.POP_EST),
    gdpMdUsd: num(p.GDP_MD),
    incomeGroup: str(p.INCOME_GRP),
    economy: str(p.ECONOMY),
  };
}
