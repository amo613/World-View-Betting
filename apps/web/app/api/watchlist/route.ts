// GET/POST /api/watchlist: the signed in user's starred markets and their alert
// lines (spec 0019 AC-23). POST {marketId, on, chanceAbove?, chanceBelow?,
// notifyClose?, notifyResolved?}; the engine's alert loop reads the rows.
import { NextResponse } from "next/server";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { signedUser } from "@/features/alerts/db";
import { parseWatch } from "@/features/alerts/validate";
import { protect } from "@/features/protection/protect";

export const dynamic = "force-dynamic";

export const GET = protect("public_read", async (req: Request) => {
  const u = await signedUser(req);
  if ("error" in u) return u.error;
  const rows = (
    await getDb().execute(sql`
      select m.market_id::text as "marketId", w.chance_above_bps as "aboveBps", w.chance_below_bps as "belowBps",
             w.notify_close as "notifyClose", w.notify_resolved as "notifyResolved"
      from watchlist w join markets m on m.id = w.market_id
      where w.user_id = ${u.userId} and m.market_id is not null order by w.created_at desc`)
  ).rows;
  return NextResponse.json({ items: rows });
});

export const POST = protect("social", async (req: Request) => {
  const u = await signedUser(req);
  if ("error" in u) return u.error;
  const p = parseWatch((await req.json().catch(() => ({}))) as Record<string, unknown>);
  if (!p.ok) return NextResponse.json({ error: p.error }, { status: 400 });
  const w = p.value;
  const db = getDb();
  const market = (
    await db.execute(
      sql`select id::text as id from markets where market_id = ${w.marketId}::numeric`,
    )
  ).rows[0] as { id: string } | undefined;
  if (!market) return NextResponse.json({ error: "market not found" }, { status: 404 });
  if (!w.on) {
    await db.execute(
      sql`delete from watchlist where user_id = ${u.userId} and market_id = ${market.id}::bigint`,
    );
    return NextResponse.json({ watching: false });
  }
  await db.execute(sql`
    insert into watchlist (user_id, market_id, chance_above_bps, chance_below_bps, notify_close, notify_resolved)
    values (${u.userId}, ${market.id}::bigint, ${w.aboveBps}, ${w.belowBps}, ${w.notifyClose}, ${w.notifyResolved})
    on conflict (user_id, market_id) do update set chance_above_bps = excluded.chance_above_bps,
      chance_below_bps = excluded.chance_below_bps, notify_close = excluded.notify_close,
      notify_resolved = excluded.notify_resolved, last_chance_bps = null`);
  return NextResponse.json({ watching: true });
});
