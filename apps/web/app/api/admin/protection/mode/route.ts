// POST /api/admin/protection/mode: switch an app layer between observe and enforce
// (spec 0020 AC-12, AC-17). The edge's modes are Railway variables (a redeploy).
import type { NextRequest } from "next/server";
import { z } from "zod";
import { MODE_FIELDS, type ModeField } from "@gev/domain/protection";
import { protect } from "@/features/protection/protect";
import { ProtectionAdminError, setMode } from "@/features/admin/protection/admin";
import { asAdmin } from "@/features/admin/protection/gate";

export const dynamic = "force-dynamic";

const body = z.object({
  layer: z.enum(MODE_FIELDS as [ModeField, ...ModeField[]]),
  mode: z.enum(["observe", "enforce"]),
});

export const POST = protect("admin", (req: NextRequest) =>
  asAdmin(req, async (by) => {
    const b = body.safeParse(await req.json().catch(() => null));
    if (!b.success) throw new ProtectionAdminError("layer and mode required");
    await setMode(b.data.layer, b.data.mode, by);
    return { layer: b.data.layer, mode: b.data.mode };
  }),
);
