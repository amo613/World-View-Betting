// Propose from the escalation queue (spec 0017 AC-23): the admin states the outcome,
// the observed value and the evidence in a note; the engine stores the note as
// evidence, co signs GEVPROP1 with the oracle key and signs `propose_outcome` with the
// admin key. The 2 hour challenge window applies as for the agent. Audited.
import type { NextRequest } from "next/server";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { runAdminAction } from "@/features/admin/action";
import { onChain } from "@/features/admin/chain";
import { protect } from "@/features/protection/protect";

const body = z.object({
  outcome: z.number().int().min(0).max(7),
  value: z.number().int(),
  note: z.string().trim().min(10).max(2_000),
});

export const POST = protect(
  "admin",
  async (req: NextRequest, { params }: { params: Promise<{ id: string }> }) => {
    const { id } = await params;
    const db = getDb();
    return runAdminAction(
      db,
      req,
      { action: "propose_outcome", targetType: "market", targetId: id },
      async ({ payload }) => {
        const b = body.safeParse(payload);
        if (!b.success)
          return {
            ok: false,
            status: 422,
            error: "give the outcome, the observed value and a note of at least 10 characters",
          };
        return onChain(db, id, "propose", b.data);
      },
    );
  },
);
