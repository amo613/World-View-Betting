// GET/POST /api/me/inbox: the signed in user's notifications (spec 0019 AC-23), the
// unread count, and the live channel token (an HMAC only this session can compute;
// null without the shared engine secret). POST {read: "all" | string[]}.
import { NextResponse } from "next/server";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { signedUser } from "@/features/alerts/db";
import { inboxToken } from "@/features/alerts/token";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const u = await signedUser(req);
  if ("error" in u) return u.error;
  const db = getDb();
  const items = (
    await db.execute(sql`
      select id::text as id, kind, title, body, url, extract(epoch from created_at)::bigint as at, read_at is not null as read
      from notifications where user_id = ${u.userId} order by created_at desc limit 50`)
  ).rows as { at: string | number }[];
  const unread = (
    await db.execute(
      sql`select count(*)::int as n from notifications where user_id = ${u.userId} and read_at is null`,
    )
  ).rows[0] as { n: number };
  const secret = process.env.ADMIN_ENGINE_SECRET;
  return NextResponse.json({
    items: items.map((i) => ({ ...i, at: Number(i.at) })),
    unread: unread.n,
    channel: secret ? inboxToken(secret, u.userId) : null,
  });
}

export async function POST(req: Request) {
  const u = await signedUser(req);
  if ("error" in u) return u.error;
  const body = (await req.json().catch(() => ({}))) as { read?: unknown };
  const db = getDb();
  if (body.read === "all") {
    await db.execute(
      sql`update notifications set read_at = now() where user_id = ${u.userId} and read_at is null`,
    );
  } else if (
    Array.isArray(body.read) &&
    body.read.every((x) => typeof x === "string" && /^\d+$/.test(x))
  ) {
    for (const id of body.read as string[])
      await db.execute(
        sql`update notifications set read_at = now() where user_id = ${u.userId} and id = ${id}::bigint and read_at is null`,
      );
  } else return NextResponse.json({ error: 'read: "all" or ids' }, { status: 400 });
  return NextResponse.json({ ok: true });
}
