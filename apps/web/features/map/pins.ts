// What the globe draws beyond the layers (the UI overhaul), pure: a pin per market
// with a place (colored by how it resolves, labeled with its chance), and the label
// of a strong quake.
import type { Feature, FeatureCollection, Point } from "geojson";
import type { LinkableMarket } from "./linking";

const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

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
