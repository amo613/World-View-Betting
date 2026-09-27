// The admin market browser (spec 0015 AC-3): search and filter by status,
// source, and a free-text query. Admin only.
import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/lib/db";
import { requireAdmin } from "@/features/admin/auth";
import { listMarkets } from "@/features/admin/db";
import { filterMarkets } from "@/features/admin/queue";
import { sampleMarkets } from "@/features/admin/sample";
import type { MarketStatus } from "@/features/admin/types";
import { protect } from "@/features/protection/protect";

export const GET = protect("admin", async (req: NextRequest) => {
  const db = getDb();
  const gate = await requireAdmin(db, req).catch((err: unknown) => {
    console.error("admin/markets: gate check failed", err);
    return { ok: false as const, status: 401 as const };
  });
  if (!gate.ok)
    return NextResponse.json(
      { error: gate.status === 401 ? "sign in required" : "admin only" },
      { status: gate.status },
    );

  const sp = req.nextUrl.searchParams;
  const status = sp.get("status") as MarketStatus | null;
  const source = sp.get("source") as "ai" | "community" | null;
  const q = sp.get("q");

  try {
    const markets = await listMarkets(db);
    const filtered = filterMarkets(markets, {
      status: status ?? undefined,
      source: source ?? undefined,
      q: q ?? undefined,
    });
    return NextResponse.json({ markets: filtered, source: "db" });
  } catch (err) {
    console.error("admin/markets: falling back to sample data", err);
    const filtered = filterMarkets(sampleMarkets(), {
      status: status ?? undefined,
      source: source ?? undefined,
      q: q ?? undefined,
    });
    return NextResponse.json({ markets: filtered, source: "sample" });
  }
});
