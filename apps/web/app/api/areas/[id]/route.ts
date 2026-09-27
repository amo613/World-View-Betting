// DELETE /api/areas/[id]: remove one of the signed in user's watch areas (spec 0019 AC-25).
import { NextResponse } from "next/server";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { signedUser } from "@/features/alerts/db";
import { protect } from "@/features/protection/protect";

export const dynamic = "force-dynamic";

export const DELETE = protect(
  "social",
  async (req: Request, { params }: { params: Promise<{ id: string }> }) => {
    const { id } = await params;
    if (!/^\d+$/.test(id)) return NextResponse.json({ error: "id required" }, { status: 400 });
    const u = await signedUser(req);
    if ("error" in u) return u.error;
    await getDb().execute(
      sql`delete from watch_areas where id = ${id}::bigint and user_id = ${u.userId}`,
    );
    return NextResponse.json({ ok: true });
  },
);
