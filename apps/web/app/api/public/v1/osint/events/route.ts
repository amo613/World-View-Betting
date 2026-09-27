// GET /api/public/v1/osint/events: the OSINT events for everyone (spec 0021 AC-16),
// read only: translated titles and summaries, status, score, camps, place and up to 5
// source links, never post text. The edge caches it for 15 s.
import type { NextRequest } from "next/server";
import { json, limited, preflight } from "@/features/public-api/respond";
import { parseEventFilter } from "@/features/osint/filter";
import { listOsintEvents } from "@/features/osint/reads";
import { protect } from "@/features/protection/protect";

export const dynamic = "force-dynamic";
export const OPTIONS = preflight;

export const GET = protect("public_api", (req: NextRequest) => {
  return limited(req, async () => {
    const f = parseEventFilter(Object.fromEntries(req.nextUrl.searchParams));
    if (!f.ok) return json({ error: f.error }, 400);
    return json(await listOsintEvents(f.value));
  });
});
