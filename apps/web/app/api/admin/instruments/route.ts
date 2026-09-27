// The admin instrument list (spec 0016 market sources): GET lists the curated
// stocks and crypto with their latest quote; POST toggles `active` or sets the
// `tier` of one instrument, gated, reasoned and audited like every admin write
// (spec 0015). The engine reloads the list every ten minutes.
import { NextResponse, type NextRequest } from "next/server";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { requireAdmin } from "@/features/admin/auth";
import { runAdminAction } from "@/features/admin/action";
import { protect } from "@/features/protection/protect";

export const dynamic = "force-dynamic";

interface Row {
  id: string | number;
  symbol: string;
  yahoo_symbol: string;
  google_symbol: string;
  binance_symbol: string | null;
  name: string;
  kind: string;
  exchange: string;
  tier: number;
  active: boolean;
  price: string | null;
  quoted_at: string | number | null;
  sources_agreeing: number | null;
}

export const GET = protect("admin", async (req: NextRequest) => {
  const db = getDb();
  const gate = await requireAdmin(db, req).catch(() => ({
    ok: false as const,
    status: 401 as const,
  }));
  if (!gate.ok)
    return NextResponse.json(
      { error: gate.status === 401 ? "sign in required" : "admin only" },
      { status: gate.status },
    );
  try {
    const rows = (
      await db.execute(sql`
        select i.id, i.symbol, i.yahoo_symbol, i.google_symbol, i.binance_symbol, i.name, i.kind, i.exchange, i.tier, i.active,
               q.price::text as price, extract(epoch from q.time)::bigint as quoted_at, q.sources_agreeing
        from instruments i
        left join lateral (select price, time, sources_agreeing from quotes where instrument_id = i.id order by time desc limit 1) q on true
        order by i.kind, i.tier, i.symbol`)
    ).rows as unknown as Row[];
    return NextResponse.json({
      instruments: rows.map((r) => ({
        ...r,
        id: String(r.id),
        price: r.price === null ? null : Number(r.price),
        quotedAt: r.quoted_at === null ? null : Number(r.quoted_at),
      })),
    });
  } catch {
    return NextResponse.json({ error: "database unavailable" }, { status: 503 });
  }
});

export const POST = protect("admin", async (req: NextRequest) => {
  const db = getDb();
  return runAdminAction(
    db,
    req,
    { action: "update_config", targetType: "config", targetId: "instruments" },
    async ({ payload }) => {
      const id = typeof payload.id === "string" && /^\d+$/.test(payload.id) ? payload.id : null;
      if (!id) return { ok: false, status: 422, error: "id (numeric string) is required" };
      const active = typeof payload.active === "boolean" ? payload.active : null;
      const tier = payload.tier === 1 || payload.tier === 2 ? (payload.tier as number) : null;
      if (active === null && tier === null)
        return { ok: false, status: 422, error: "active (boolean) or tier (1 or 2) is required" };
      const updated = (
        await db.execute(sql`
        update instruments set active = coalesce(${active}::boolean, active), tier = coalesce(${tier}::smallint, tier)
        where id = ${id}::bigint returning id, symbol, active, tier`)
      ).rows as unknown as { id: string | number; symbol: string; active: boolean; tier: number }[];
      if (!updated[0]) return { ok: false, status: 404, error: "unknown instrument" };
      return {
        ok: true,
        result: { ...updated[0], id: String(updated[0].id) },
        detail: { id, active, tier },
      };
    },
  );
});
