// GET /api/events?kind=speech: upcoming scheduled events (spec 0017 AC-3) for the
// create dialog's event picker. Read only, rows only.
import { NextResponse, type NextRequest } from "next/server";
import { upcomingEvents } from "@/features/events/db";
import { EVENT_KINDS, type EventKind } from "@/features/events/types";
import { protect } from "@/features/protection/protect";

export const dynamic = "force-dynamic";

export const GET = protect("public_read", async (req: NextRequest) => {
  const kind = req.nextUrl.searchParams.get("kind");
  if (kind !== null && !(EVENT_KINDS as readonly string[]).includes(kind))
    return NextResponse.json({ error: "unknown event kind" }, { status: 400 });
  try {
    return NextResponse.json({ events: await upcomingEvents(kind as EventKind | null) });
  } catch (err) {
    console.error("events: read failed", err);
    return NextResponse.json({ error: "events unavailable" }, { status: 503 });
  }
});
