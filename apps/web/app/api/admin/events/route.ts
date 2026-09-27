// POST /api/admin/events: the admin records a scheduled event (spec 0017 AC-3), e.g.
// an announced speech with its announcing link as the reference. Audited.
import type { NextRequest } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { runAdminAction } from "@/features/admin/action";
import { createEvent } from "@/features/events/db";
import { EVENT_KINDS } from "@/features/events/types";
import { protect } from "@/features/protection/protect";

const body = z.object({
  kind: z.enum(EVENT_KINDS),
  title: z.string().trim().min(3).max(200),
  subject: z.string().trim().max(120).nullable().default(null),
  startsAt: z.number().int().positive(),
  endsAt: z.number().int().positive().nullable().default(null),
  latitude: z.number().min(-90).max(90).nullable().default(null),
  longitude: z.number().min(-180).max(180).nullable().default(null),
  country: z.string().length(2).nullable().default(null),
  /** The announcing link or the source's own id: unique per source. */
  externalRef: z.string().trim().min(3).max(500),
});

export const POST = protect("admin", async (req: NextRequest) => {
  const db = getDb();
  return runAdminAction(
    db,
    req,
    { action: "event_change", targetType: "event", targetId: null },
    async ({ payload }) => {
      const b = body.safeParse(payload);
      if (!b.success)
        return {
          ok: false,
          status: 422,
          error: "an event needs a kind, a title, a start and a reference",
        };
      if (b.data.endsAt !== null && b.data.endsAt <= b.data.startsAt)
        return { ok: false, status: 422, error: "the end must follow the start" };
      const e = await createEvent({ ...b.data, source: "admin" });
      return { ok: true, result: e, detail: e };
    },
  );
});
