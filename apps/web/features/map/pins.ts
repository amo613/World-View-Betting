// What the globe draws beyond the layers (the UI overhaul), pure: a pin per market
// with a place (sized by its pool, filled by its chance, ringed by how it resolves,
// labeled with its chance; spec 0019 AC-10), and the label of a strong quake.
import type { Feature, FeatureCollection, Point } from "geojson";
import type { LinkableMarket } from "./linking";

const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** The pin radius at zoom 1 for a pool in tUSDC: 4 px empty, growing with the
 * log of the pool, 14 px from about 100k. */
export function pinRadius(pool: number | undefined): number {
  const r = 4 + 2 * Math.log10(1 + Math.max(0, pool ?? 0));
  return Math.min(14, Math.round(r * 10) / 10);
}

/** One pin per market; `_rank` puts the likeliest labels on top where they collide. */
export function pinFeatures(markets: readonly LinkableMarket[]): FeatureCollection<Point> {
  const features: Feature<Point>[] = markets.map((m) => {
    const chance = typeof m.chanceBps === "number" ? `${Math.round(m.chanceBps / 100)}%` : "";
    return {
      type: "Feature",
      geometry: { type: "Point", coordinates: [m.longitude, m.latitude] },
      properties: {
        _market: m.marketId,
        _mode: m.mode ?? 0,
        _label: [chance, m.title ? short(m.title, 26) : ""].filter(Boolean).join(" "),
        _title: m.title ?? `Market #${m.marketId}`,
        _chance: chance,
        _chanceBps: m.chanceBps ?? 5_000,
        _size: pinRadius(m.pool),
        _rank: -(m.chanceBps ?? 0),
      },
    };
  });
  return { type: "FeatureCollection", features };
}

/** "M5.7 Hihifo" for a quake of magnitude 5 or more (the town of its USGS place),
 * else null: small quakes stay unlabeled. */
export function quakeLabel(mag: number | null, place: string | null): string | null {
  if (mag === null || mag < 5) return null;
  const town = place?.split(" of ").at(-1)?.split(",")[0]?.trim();
  return town ? `M${mag.toFixed(1)} ${town}` : `M${mag.toFixed(1)}`;
}
