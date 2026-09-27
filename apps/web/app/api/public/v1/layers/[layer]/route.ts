// GET /api/public/v1/layers/{layer}?bbox=w,s,e,n&limit=: a layer's current points
// (spec 0019 AC-30), each with its source's attribution.
import type { NextRequest } from "next/server";
import { json, limited, preflight } from "@/features/public-api/respond";
import { publicLayer } from "@/features/public-api/reads";
import { protect } from "@/features/protection/protect";

export const dynamic = "force-dynamic";
export const OPTIONS = preflight;

export const GET = protect(
  "public_api",
  (req: NextRequest, { params }: { params: Promise<{ layer: string }> }) => {
    return limited(req, async () => {
      const sp = req.nextUrl.searchParams;
      const bbox = sp.get("bbox")?.split(",").map(Number) ?? null;
      const out = await publicLayer((await params).layer, bbox, Number(sp.get("limit") ?? 200));
      return out ? json(out) : json({ error: "unknown layer" }, 404);
    });
  },
);
