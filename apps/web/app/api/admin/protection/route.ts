// GET /api/admin/protection?day=&kind=&layer=&mode=: the Protection tab (spec 0020 AC-12).
import type { NextRequest } from "next/server";
import { protect } from "@/features/protection/protect";
import { overview } from "@/features/admin/protection/admin";
import { asAdmin } from "@/features/admin/protection/gate";

export const dynamic = "force-dynamic";

export const GET = protect("admin", (req: NextRequest) => {
  const sp = req.nextUrl.searchParams;
  return asAdmin(req, () =>
    overview({
      day: sp.get("day") ?? undefined,
      kind: sp.get("kind") ?? undefined,
      layer: sp.get("layer") ?? undefined,
      mode: sp.get("mode") ?? undefined,
    }),
  );
});
