// GET /api/osint/events: the OSINT feed (spec 0021 AC-11): events by latest activity,
// filterable by category, camp, status, score, importance, country and age, with up to
// 5 source links each; `before` continues from `next`.
import { NextResponse, type NextRequest } from "next/server";
import { parseEventFilter } from "@/features/osint/filter";
import { listOsintEvents } from "@/features/osint/reads";
import { protect } from "@/features/protection/protect";

export const dynamic = "force-dynamic";

export const GET = protect("public_read", async (req: NextRequest) => {
  const f = parseEventFilter(Object.fromEntries(req.nextUrl.searchParams));
  if (!f.ok) return NextResponse.json({ error: f.error }, { status: 400 });
  try {
    return NextResponse.json(await listOsintEvents(f.value));
  } catch {
    return NextResponse.json({ error: "database unavailable" }, { status: 503 });
  }
});
