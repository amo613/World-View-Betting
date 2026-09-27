// GET /api/leaderboard?period=week|all[&wallet=…]: the traders by realized P&L on
// final, paid out markets (spec 0019 AC-16), the top 50 and the named wallet's rank.
import { NextResponse, type NextRequest } from "next/server";
import { readLeaderboard } from "@/features/leaderboard/db";
import { protect } from "@/features/protection/protect";

export const dynamic = "force-dynamic";

export const GET = protect("public_read", async (req: NextRequest) => {
  const period = req.nextUrl.searchParams.get("period") === "week" ? "week" : "all";
  const wallet = req.nextUrl.searchParams.get("wallet");
  try {
    return NextResponse.json({ period, ...(await readLeaderboard(period, wallet)) });
  } catch {
    return NextResponse.json({ error: "database unavailable" }, { status: 503 });
  }
});
