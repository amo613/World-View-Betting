// GET/POST /api/me/profile: whether the signed-in user shows a public creator
// profile and leaderboard name (spec 0019 AC-15), and the switch. Opt in only.
import { NextResponse } from "next/server";
import { sql } from "drizzle-orm";
import { getViewer, viewerWallet } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { protect } from "@/features/protection/protect";

export const dynamic = "force-dynamic";

export const GET = protect("public_read", async (req: Request) => {
  const viewer = await getViewer(req);
  if (!viewer) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  const row = (
    await getDb().execute(
      sql`select public_profile, handle from users where id = ${viewer.userId} limit 1`,
    )
  ).rows[0] as { public_profile: boolean; handle: string | null } | undefined;
  return NextResponse.json({
    publicProfile: row?.public_profile ?? false,
    handle: row?.handle ?? null,
    wallet: viewerWallet(viewer)?.address ?? null,
  });
});

export const POST = protect("social", async (req: Request) => {
  const viewer = await getViewer(req);
  if (!viewer) return NextResponse.json({ error: "Not signed in" }, { status: 401 });
  const wallet = viewerWallet(viewer)?.address;
  if (!wallet)
    return NextResponse.json({ error: "No wallet on this account yet" }, { status: 400 });
  const body = (await req.json().catch(() => ({}))) as {
    publicProfile?: unknown;
    handle?: unknown;
  };
  if (typeof body.publicProfile !== "boolean")
    return NextResponse.json({ error: "publicProfile must be true or false" }, { status: 400 });
  const handle = typeof body.handle === "string" && body.handle.trim() ? body.handle.trim() : null;
  if (handle && !/^[A-Za-z0-9_]{3,20}$/.test(handle))
    return NextResponse.json(
      { error: "A name is 3 to 20 letters, digits or underscores" },
      { status: 400 },
    );
  try {
    await getDb().execute(sql`
      insert into users (id, wallet_pubkey, public_profile, handle)
      values (${viewer.userId}, ${wallet}, ${body.publicProfile}, ${handle})
      on conflict (id) do update set public_profile = excluded.public_profile,
        handle = coalesce(excluded.handle, users.handle)`);
  } catch {
    return NextResponse.json({ error: "That name is taken" }, { status: 409 });
  }
  return NextResponse.json({ publicProfile: body.publicProfile, handle });
});
