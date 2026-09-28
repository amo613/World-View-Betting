// Nearest geolocated stations to a point (spec 0014 AC-3, AC-9): backs both
// the "near here" list and the "play a nearby station" market tie-in. Public,
// no auth.
import { NextResponse, type NextRequest } from "next/server";
import { getCatalog } from "@/features/radio/catalog";
import { nearHere } from "@/features/radio/near";
import { protect } from "@/features/protection/protect";
import { numberParam } from "@/lib/params";

const RADIO_NEAR_LIMIT_DEFAULT = 10;
const RADIO_NEAR_RADIUS_KM_DEFAULT = 2_000;

export const GET = protect("proxy_radio", async (req: NextRequest) => {
  const sp = req.nextUrl.searchParams;
  const lat = numberParam(sp, "lat");
  const lon = numberParam(sp, "lon");
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    return NextResponse.json({ error: "lat and lon are required" }, { status: 400 });
  }
  const limit = Math.min(50, Math.max(1, Number(sp.get("limit") ?? RADIO_NEAR_LIMIT_DEFAULT)));
  const radiusKm = Number(sp.get("radiusKm") ?? RADIO_NEAR_RADIUS_KM_DEFAULT);

  try {
    const { stations, source } = await getCatalog();
    const near = nearHere(stations, lat, lon, radiusKm, limit);
    return NextResponse.json({ stations: near, source });
  } catch (err) {
    console.error("radio/near: degrading quietly", err);
    return NextResponse.json({ stations: [], source: "sample", degraded: true });
  }
});
