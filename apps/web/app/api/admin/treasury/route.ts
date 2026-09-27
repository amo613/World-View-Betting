// The platform money view (spec 0015 AC-8, spec 0018 AC-3): the treasury and seed
// reserve balances read from the chain, the fee split, and the reserve warning. The
// treasury is the admin's own token account (no program withdraw needed); the
// reserve refills itself from the platform's fee share.
import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/lib/db";
import { readReserve } from "@/lib/reserve";
import { requireAdmin } from "@/features/admin/auth";
import { protect } from "@/features/protection/protect";

export const GET = protect("admin", async (req: NextRequest) => {
  const db = getDb();
  const gate = await requireAdmin(db, req).catch((err: unknown) => {
    console.error("admin/treasury GET: gate check failed", err);
    return { ok: false as const, status: 401 as const };
  });
  if (!gate.ok)
    return NextResponse.json(
      { error: gate.status === 401 ? "sign in required" : "admin only" },
      { status: gate.status },
    );
  try {
    return NextResponse.json({ treasury: await readReserve() });
  } catch (err) {
    console.error("admin/treasury GET: chain read failed", err);
    return NextResponse.json({ error: "chain unavailable" }, { status: 503 });
  }
});
