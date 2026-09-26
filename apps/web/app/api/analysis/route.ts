// GET /api/analysis: the engine's analysis snapshots (spec 0019 AC-28): keyword
// spikes against their week, per country anomalies, and convergence cells.
import { NextResponse } from "next/server";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const rows = (
      await getDb().execute(
        sql`select kind, body, extract(epoch from computed_at)::bigint as at from analysis_snapshots`,
      )
    ).rows as { kind: string; body: unknown; at: string | number }[];
    const of = (k: string) => rows.find((r) => r.kind === k);
    return NextResponse.json({
      spikes: of("keyword_spikes")?.body ?? [],
      anomalies: of("anomalies")?.body ?? [],
      convergence: of("convergence")?.body ?? [],
      computedAt: Math.max(0, ...rows.map((r) => Number(r.at))),
    });
  } catch {
    return NextResponse.json({ error: "database unavailable" }, { status: 503 });
  }
}
