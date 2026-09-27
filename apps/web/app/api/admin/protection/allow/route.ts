// POST/DELETE /api/admin/protection/allow: the allowlist (spec 0020 AC-12).
import type { NextRequest } from "next/server";
import { z } from "zod";
import { protect } from "@/features/protection/protect";
import { ProtectionAdminError, setAllowed } from "@/features/admin/protection/admin";
import { asAdmin } from "@/features/admin/protection/gate";

export const dynamic = "force-dynamic";

const ipBody = z.object({ ip: z.string().min(2).max(64) });

const change = (allowed: boolean) => (req: NextRequest) =>
  asAdmin(req, async (by) => {
    const b = ipBody.safeParse(await req.json().catch(() => null));
    if (!b.success) throw new ProtectionAdminError("ip required");
    return setAllowed(b.data.ip, allowed, by);
  });

export const POST = protect("admin", change(true));
export const DELETE = protect("admin", change(false));
