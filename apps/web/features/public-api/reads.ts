// The public reads (spec 0019 AC-30) behind /api/public/v1, the MCP tools and the
// embed widget. Their per IP limit is the shared limiter's `public_api` class
// (spec 0020), applied by `protect()` on the routes.
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { listMarkets } from "@/lib/markets";
import { classRules } from "@gev/domain/protection";
import { layerById, type LayerId } from "@/features/map/registry";
import { marketFilter, matches, toPublic, type PublicMarket } from "./shape";

/** The public API's limit per IP and minute (the `public_api` class, spec 0020). */
export const RATE_PER_MINUTE = classRules("public_api", 0)[0]!.perVisitorIp!;

export async function publicMarkets(input: Record<string, unknown>, origin: string) {
  const f = marketFilter(input);
  const all = await listMarkets(undefined, f.country ? { country: f.country } : {});
  return all
    .map((m) => toPublic(m, origin))
    .filter((p) => matches(p, f))
    .slice(0, f.limit);
}

export async function publicMarket(id: string, origin: string): Promise<PublicMarket | null> {
  if (!/^\d{1,20}$/.test(id)) return null;
  const [m] = await listMarkets(undefined, { marketId: id });
  return m ? toPublic(m, origin) : null;
}

export async function publicLayer(layer: string, bbox: number[] | null, limit = 200) {
  const config = layerById(layer as LayerId);
  if (!config || config.source.kind !== "dynamic" || config.archetype === "choropleth") return null;
  const [w, s, e, n] =
    bbox && bbox.length === 4 && bbox.every(Number.isFinite) ? bbox : [-180, -90, 180, 90];
  const rows = (
    await getDb().execute(sql`
      select name, latitude::float8 as latitude, longitude::float8 as longitude, country,
             extract(epoch from observed_at)::bigint as "observedAt", props
      from map_events_latest
      where layer = ${config.id} and (expires_at is null or expires_at > now())
        and latitude between ${s} and ${n} and longitude between ${w} and ${e}
      order by observed_at desc limit ${Math.min(Math.max(limit, 1), 500)}`)
  ).rows as { observedAt: string | number; props: unknown }[];
  return {
    layer: config.id,
    label: config.label,
    attribution: config.source.attribution ?? null,
    points: rows.map((r) => ({
      ...r,
      observedAt: Number(r.observedAt),
      // Post text never leaves through the public API (spec 0021 AC-16).
      ...(config.id === "osint" ? { props: withoutText(r.props) } : {}),
    })),
  };
}

function withoutText(props: unknown): unknown {
  if (!props || typeof props !== "object") return props;
  return Object.fromEntries(Object.entries(props).filter(([k]) => k !== "text"));
}

export async function publicCountry(iso: string) {
  if (!/^[A-Za-z]{2}$/.test(iso)) return null;
  const row = (
    await getDb().execute(
      sql`select brief, extract(epoch from computed_at)::bigint as at from country_briefs where country = ${iso.toUpperCase()}`,
    )
  ).rows[0] as { brief: unknown; at: string | number } | undefined;
  return row ? { brief: row.brief, computedAt: Number(row.at) } : null;
}
