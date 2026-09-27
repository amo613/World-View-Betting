// GET /api/osint/events/:id: one OSINT event with every post behind it (spec 0021):
// channel, camp, trust, stance, link, and the text as posted and translated. Rendered
// as plain text only.
import { NextResponse, type NextRequest } from "next/server";
import { osintEvent } from "@/features/osint/reads";
import { protect } from "@/features/protection/protect";

export const dynamic = "force-dynamic";

export const GET = protect(
  "public_read",
  async (_req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
    try {
      const event = await osintEvent((await params).id);
      return event
        ? NextResponse.json(event)
        : NextResponse.json({ error: "unknown event" }, { status: 404 });
    } catch {
      return NextResponse.json({ error: "database unavailable" }, { status: 503 });
    }
  },
);
