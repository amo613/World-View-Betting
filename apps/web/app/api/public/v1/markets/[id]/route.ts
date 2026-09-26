// GET /api/public/v1/markets/{id}: one market (spec 0019 AC-30).
import { json, limited, originOf, preflight } from "@/features/public-api/respond";
import { publicMarket } from "@/features/public-api/reads";

export const dynamic = "force-dynamic";
export const OPTIONS = preflight;

export function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return limited(req, async () => {
    const m = await publicMarket((await params).id, originOf(req));
    return m ? json({ market: m }) : json({ error: "market not found" }, 404);
  });
}
