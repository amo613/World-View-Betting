// Report a market (spec 0015 AC-5): any signed in user, not admin only — the
// spec places this at /api/markets/{id}/report, but this build's route scope
// is limited to /api/{chat,radio,admin}/*, and market_reports is this
// feature's table and queue, so it lives here instead. One report per user
// per market; blocked on a terminal or closed market (no admin action left).
import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/lib/db";
import { getSessionUser } from "@/features/admin/auth";
import { getMarketStatus, reportMarket } from "@/features/admin/db";
import { canReportMarket } from "@/features/admin/lifecycle";
import { protect } from "@/features/protection/protect";

const MAX_REASON_LEN = 500;

export const POST = protect(
  "admin",
  async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
    const { id } = await params;
    const db = getDb();
    const user = await getSessionUser(db, req).catch((err: unknown) => {
      console.error("admin/markets/[id]/report: session lookup failed", err);
      return null;
    });
    if (!user) return NextResponse.json({ error: "sign in to report a market" }, { status: 401 });
    if (user.isBanned)
      return NextResponse.json({ error: "banned accounts cannot report" }, { status: 403 });

    try {
      const status = await getMarketStatus(db, BigInt(id));
      if (!status) return NextResponse.json({ error: "unknown market" }, { status: 404 });
      if (!canReportMarket(status)) {
        return NextResponse.json(
          { error: `cannot report a market in status "${status}"` },
          { status: 409 },
        );
      }

      const payload = (await req.json().catch(() => null)) as { reason?: unknown } | null;
      const reason =
        typeof payload?.reason === "string" ? payload.reason.trim().slice(0, MAX_REASON_LEN) : null;

      const outcome = await reportMarket(db, BigInt(id), user.id, reason);
      if (!outcome.ok)
        return NextResponse.json({ error: "you already reported this market" }, { status: 409 });
      return NextResponse.json({ id: outcome.id }, { status: 201 });
    } catch (err) {
      console.error(`admin/markets/${id}/report failed`, err);
      return NextResponse.json({ error: "could not file the report" }, { status: 502 });
    }
  },
);
