// GET /api/country?iso=NE | ?name=Niger: the country brief behind a country click
// (spec 0016 click model child, AC-14, AC-14a): the precomputed `country_briefs`
// row the engine rebuilds every 15 minutes, in one query. Every bundled country
// has a row once the engine ran; 404 only for a key outside the bundled set, 503
// until the first build. Nothing here touches an upstream source.
import { NextResponse, type NextRequest } from "next/server";
import { jsonResponse } from "@/lib/json";
import { sql } from "drizzle-orm";
import { countriesGeo } from "@/features/map/instability-data";
import { isoOfFeature, isoOfName } from "@gev/domain/geo";
import { getDb } from "@/lib/db";
import { protect } from "@/features/protection/protect";

export const dynamic = "force-dynamic";

interface Row {
  brief: Record<string, unknown>;
  computed_at: string | number;
}

export const GET = protect("public_read", async (req: NextRequest) => {
  const sp = req.nextUrl.searchParams;
  const key = sp.get("iso") ?? sp.get("name");
  if (!key) return NextResponse.json({ error: "iso or name required" }, { status: 400 });
  const features = countriesGeo().features;
  const iso = isoOfName(key, features);
  if (!iso || !features.some((f) => isoOfFeature(f.properties ?? {}) === iso))
    return NextResponse.json({ error: "unknown country" }, { status: 404 });
  try {
    const rows = (
      await getDb().execute(
        sql`select brief, extract(epoch from computed_at)::bigint as computed_at from country_briefs where country = ${iso}`,
      )
    ).rows as unknown as Row[];
    const r = rows[0];
    if (!r)
      return NextResponse.json(
        { error: "brief not built yet (engine briefs job)" },
        { status: 503 },
      );
    return await jsonResponse(req, { ...r.brief, computedAt: Number(r.computed_at) });
  } catch {
    return NextResponse.json({ error: "database unavailable" }, { status: 503 });
  }
});
