// POST /api/admin/events/[id]: correct an event (spec 0017 AC-3): a moved start, an
// end, or a status (live, finished, cancelled, postponed). The engine reacts within a
// minute: an earlier start halts trading, a cancellation ends the market by its rule.
import type { NextRequest } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { runAdminAction } from "@/features/admin/action";
import { updateEvent } from "@/features/events/db";
import { EVENT_STATUSES } from "@/features/events/types";
import { protect } from "@/features/protection/protect";

const body = z.object({
  startsAt: z.number().int().positive().optional(),
  endsAt: z.number().int().positive().nullable().optional(),
  status: z.enum(EVENT_STATUSES).optional(),
});

export const POST = protect(
  "admin",
  async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
    const { id } = await params;
    if (!/^\d+$/.test(id))
      return new Response(JSON.stringify({ error: "event id required" }), { status: 400 });
    const db = getDb();
    return runAdminAction(
      db,
      req,
      { action: "event_change", targetType: "event", targetId: id },
      async ({ payload }) => {
        const b = body.safeParse(payload);
        if (!b.success)
          return { ok: false, status: 422, error: "give a start, an end or a status" };
        const e = await updateEvent(id, b.data);
        if (!e) return { ok: false, status: 404, error: "unknown event" };
        return { ok: true, result: e, detail: b.data };
      },
    );
  },
);
