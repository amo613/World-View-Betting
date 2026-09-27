// /api/push: web push for the signed in user (spec 0019 AC-23). GET the VAPID
// public key (null when push is not set up); POST a browser subscription
// {endpoint, keys: {p256dh, auth}}; DELETE {endpoint} removes it.
import { NextResponse } from "next/server";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { signedUser } from "@/features/alerts/db";
import { protect } from "@/features/protection/protect";

export const dynamic = "force-dynamic";

const b64url = /^[A-Za-z0-9_-]+$/;

export const GET = protect("public_read", () => {
  return NextResponse.json({ publicKey: process.env.VAPID_PUBLIC_KEY ?? null });
});

export const POST = protect("social", async (req: Request) => {
  const u = await signedUser(req);
  if ("error" in u) return u.error;
  const b = (await req.json().catch(() => ({}))) as {
    endpoint?: unknown;
    keys?: { p256dh?: unknown; auth?: unknown };
  };
  const endpoint = typeof b.endpoint === "string" ? b.endpoint : "";
  const p256dh = typeof b.keys?.p256dh === "string" ? b.keys.p256dh : "";
  const auth = typeof b.keys?.auth === "string" ? b.keys.auth : "";
  if (
    !endpoint.startsWith("https://") ||
    endpoint.length > 1_000 ||
    !b64url.test(p256dh) ||
    !b64url.test(auth)
  )
    return NextResponse.json({ error: "a push subscription is required" }, { status: 400 });
  await getDb().execute(sql`
    insert into push_subscriptions (endpoint, user_id, p256dh, auth) values (${endpoint}, ${u.userId}, ${p256dh}, ${auth})
    on conflict (endpoint) do update set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth`);
  return NextResponse.json({ ok: true });
});

export const DELETE = protect("social", async (req: Request) => {
  const u = await signedUser(req);
  if ("error" in u) return u.error;
  const b = (await req.json().catch(() => ({}))) as { endpoint?: unknown };
  if (typeof b.endpoint !== "string")
    return NextResponse.json({ error: "endpoint required" }, { status: 400 });
  await getDb().execute(
    sql`delete from push_subscriptions where endpoint = ${b.endpoint} and user_id = ${u.userId}`,
  );
  return NextResponse.json({ ok: true });
});
