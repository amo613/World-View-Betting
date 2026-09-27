// GET/POST /api/areas: the signed in user's watch areas (spec 0019 AC-25): a
// rectangle or a circle, the layers whose new events alert, and new markets. At
// most 10 per user.
import { NextResponse } from "next/server";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { signedUser } from "@/features/alerts/db";
import { MAX_AREAS, parseArea } from "@/features/alerts/validate";
import { protect } from "@/features/protection/protect";

export const dynamic = "force-dynamic";

export const GET = protect("public_read", async (req: Request) => {
  const u = await signedUser(req);
  if ("error" in u) return u.error;
  const rows = (
    await getDb().execute(sql`
      select id::text as id, name, shape, layers, markets from watch_areas where user_id = ${u.userId} order by id`)
  ).rows;
  return NextResponse.json({ items: rows });
});

export const POST = protect("social", async (req: Request) => {
  const u = await signedUser(req);
  if ("error" in u) return u.error;
  const p = parseArea((await req.json().catch(() => ({}))) as Record<string, unknown>);
  if (!p.ok) return NextResponse.json({ error: p.error }, { status: 400 });
  const db = getDb();
  const n = (
    await db.execute(sql`select count(*)::int as n from watch_areas where user_id = ${u.userId}`)
  ).rows[0] as { n: number };
  if (n.n >= MAX_AREAS)
    return NextResponse.json({ error: `At most ${MAX_AREAS} watch areas` }, { status: 409 });
  const a = p.value;
  const row = (
    await db.execute(sql`
      insert into watch_areas (user_id, name, shape, layers, markets)
      values (${u.userId}, ${a.name}, ${JSON.stringify(a.shape)}::jsonb,
              ${`{${a.layers.join(",")}}`}::text[], ${a.markets})
      returning id::text as id`)
  ).rows[0] as { id: string };
  return NextResponse.json({ id: row.id });
});
