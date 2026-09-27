// POST/DELETE /api/admin/protection/bans: a manual ban or unban (spec 0020 AC-12).
import type { NextRequest } from "next/server";
import { z } from "zod";
import { protect } from "@/features/protection/protect";
import { ProtectionAdminError, ban, unban } from "@/features/admin/protection/admin";
import { asAdmin } from "@/features/admin/protection/gate";

export const dynamic = "force-dynamic";

const banBody = z.object({
  ip: z.string().min(2).max(64),
  hours: z.number().int(),
  reason: z.string().max(200),
});
const ipBody = z.object({ ip: z.string().min(2).max(64) });

export const POST = protect("admin", (req: NextRequest) =>
  asAdmin(req, async (by) => {
    const b = banBody.safeParse(await req.json().catch(() => null));
    if (!b.success) throw new ProtectionAdminError("ip, hours and reason required");
    return ban(b.data.ip, b.data.hours, b.data.reason, by);
  }),
);

export const DELETE = protect("admin", (req: NextRequest) =>
  asAdmin(req, async (by) => {
    const b = ipBody.safeParse(await req.json().catch(() => null));
    if (!b.success) throw new ProtectionAdminError("ip required");
    return unban(b.data.ip, by);
  }),
);
