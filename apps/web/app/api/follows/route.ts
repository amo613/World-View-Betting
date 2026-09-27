// GET/POST /api/follows: the traders the signed in user follows (spec 0019 AC-24).
// POST {wallet, on}. Only a trader with a public profile can be followed; their
// trades then reach the follower's inbox.
import { NextResponse } from "next/server";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { signedUser } from "@/features/alerts/db";
import { isWallet } from "@/features/alerts/validate";
import { protect } from "@/features/protection/protect";

export const dynamic = "force-dynamic";

export const GET = protect("public_read", async (req: Request) => {
  const u = await signedUser(req);
  if ("error" in u) return u.error;
  const rows = (
    await getDb().execute(sql`
      select f.wallet, u.handle from follows f left join users u on u.wallet_pubkey = f.wallet
      where f.user_id = ${u.userId} order by f.created_at desc`)
  ).rows;
  return NextResponse.json({ items: rows });
});

export const POST = protect("social", async (req: Request) => {
  const u = await signedUser(req);
  if ("error" in u) return u.error;
  const b = (await req.json().catch(() => ({}))) as { wallet?: unknown; on?: unknown };
  if (!isWallet(b.wallet)) return NextResponse.json({ error: "wallet required" }, { status: 400 });
  if (b.wallet === u.wallet)
    return NextResponse.json({ error: "You cannot follow yourself" }, { status: 400 });
  const db = getDb();
  if (b.on === false) {
    await db.execute(sql`delete from follows where user_id = ${u.userId} and wallet = ${b.wallet}`);
    return NextResponse.json({ following: false });
  }
  const trader = (
    await db.execute(
      sql`select 1 from users where wallet_pubkey = ${b.wallet} and public_profile limit 1`,
    )
  ).rows[0];
  if (!trader)
    return NextResponse.json({ error: "This trader has no public profile" }, { status: 404 });
  await db.execute(
    sql`insert into follows (user_id, wallet) values (${u.userId}, ${b.wallet}) on conflict do nothing`,
  );
  return NextResponse.json({ following: true });
});
