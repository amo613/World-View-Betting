// The radio map layer's data source (spec 0014 AC-1): points within the
// viewport bbox, or server-computed grid clusters once the zoom is below
// `RADIO_CLUSTER_ZOOM`. Public, no auth — radio is anonymous and read only.
import { NextResponse, type NextRequest } from "next/server";
import { getCatalog } from "@/features/radio/catalog";
import { clusterStations } from "@/features/radio/near";
import type { Station } from "@/features/radio/types";
import { protect } from "@/features/protection/protect";

const RADIO_CLUSTER_ZOOM = 4; // aggregate below this zoom
const RADIO_LAYER_POINT_CAP = 2_000;
const CLUSTER_CELL_DEG = 5;

function parseBbox(raw: string | null) {
  if (!raw) return null;
  const parts = raw.split(",").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return null;
  // Length and finiteness are just checked above, so the non-null assertions
  // are safe (noUncheckedIndexedAccess otherwise types these as possibly undefined).
  return { minLon: parts[0]!, minLat: parts[1]!, maxLon: parts[2]!, maxLat: parts[3]! };
}

function inBbox(
  s: Station,
  bbox: { minLon: number; minLat: number; maxLon: number; maxLat: number },
) {
  return (
    s.lon >= bbox.minLon && s.lon <= bbox.maxLon && s.lat >= bbox.minLat && s.lat <= bbox.maxLat
  );
}

export const GET = protect("proxy_radio", async (req: NextRequest) => {
  const sp = req.nextUrl.searchParams;
  const bbox = parseBbox(sp.get("bbox"));
  const zoom = Number(sp.get("zoom") ?? "2");

  try {
    const { stations, source } = await getCatalog();
    const visible = bbox ? stations.filter((s) => inBbox(s, bbox)) : stations;
    const aggregated = zoom < RADIO_CLUSTER_ZOOM || visible.length > RADIO_LAYER_POINT_CAP;

    if (aggregated) {
      return NextResponse.json({
        aggregated: true,
        clusters: clusterStations(visible, CLUSTER_CELL_DEG),
        source,
      });
    }
    const points = visible.slice(0, RADIO_LAYER_POINT_CAP);
    return NextResponse.json({ aggregated: false, stations: points, source });
  } catch (err) {
    // AC-11: a total catalog failure degrades quietly — no markers, a note —
    // never a broken map, so this is still a 200 with an empty layer.
    console.error("radio/stations: degrading quietly", err);
    return NextResponse.json({ aggregated: false, stations: [], source: "sample", degraded: true });
  }
});
