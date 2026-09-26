// GET /api/public/v1/countries/{iso}: a country's brief (spec 0019 AC-30).
import { json, limited, preflight } from "@/features/public-api/respond";
import { publicCountry } from "@/features/public-api/reads";

export const dynamic = "force-dynamic";
export const OPTIONS = preflight;

export function GET(req: Request, { params }: { params: Promise<{ iso: string }> }) {
  return limited(req, async () => {
    const c = await publicCountry((await params).iso);
    return c ? json(c) : json({ error: "country not found" }, 404);
  });
}
