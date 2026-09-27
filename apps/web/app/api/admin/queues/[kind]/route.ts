// The admin queues (spec 0015 AC-4): chat reports, market reports, flagged
// resolutions, and read-only factory draft monitoring — the roughly 1-3% that
// needs a human. Admin only.
import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/lib/db";
import { requireAdmin } from "@/features/admin/auth";
import {
  listChatReports,
  listDisputes,
  listDrafts,
  listEscalations,
  listFlaggedResolutions,
  listMarketReports,
} from "@/features/admin/db";
import { disputeTimeoutSecs } from "@/lib/chain-reads";
import { filterByStatus } from "@/features/admin/queue";
import {
  sampleChatReports,
  sampleDrafts,
  sampleFlaggedResolutions,
  sampleMarketReports,
} from "@/features/admin/sample";
import type { QueueKind, ReportStatus } from "@/features/admin/types";
import { protect } from "@/features/protection/protect";

const KINDS: readonly QueueKind[] = [
  "chat-reports",
  "market-reports",
  "resolutions",
  "drafts",
  "disputes",
  "escalations",
];

export const GET = protect(
  "admin",
  async (req: NextRequest, { params }: { params: Promise<{ kind: string }> }) => {
    const { kind } = await params;
    if (!KINDS.includes(kind as QueueKind))
      return NextResponse.json({ error: "unknown queue" }, { status: 404 });

    const db = getDb();
    const gate = await requireAdmin(db, req).catch((err: unknown) => {
      console.error(`admin/queues/${kind}: gate check failed`, err);
      return { ok: false as const, status: 401 as const };
    });
    if (!gate.ok)
      return NextResponse.json(
        { error: gate.status === 401 ? "sign in required" : "admin only" },
        { status: gate.status },
      );

    // Reports (not the resolution hold or the draft monitor) carry an open/
    // actioned/dismissed status; an optional ?status= narrows the queue.
    const status = (req.nextUrl.searchParams.get("status") as ReportStatus | null) ?? undefined;

    try {
      switch (kind as QueueKind) {
        case "chat-reports":
          return NextResponse.json({
            items: filterByStatus(await listChatReports(db), status),
            source: "db",
          });
        case "market-reports":
          return NextResponse.json({
            items: filterByStatus(await listMarketReports(db), status),
            source: "db",
          });
        case "resolutions":
          return NextResponse.json({ items: await listFlaggedResolutions(db), source: "db" });
        case "drafts":
          return NextResponse.json({ items: await listDrafts(db), source: "db" });
        // Spec 0017 AC-23: live money state, never sample data.
        case "disputes":
          return NextResponse.json({
            items: await listDisputes(db, await disputeTimeoutSecs()),
            source: "db",
          });
        case "escalations":
          return NextResponse.json({ items: await listEscalations(db), source: "db" });
        default:
          return NextResponse.json({ error: "unknown queue" }, { status: 404 });
      }
    } catch (err) {
      console.error(`admin/queues/${kind}: falling back to sample data`, err);
      if (kind === "disputes" || kind === "escalations")
        return NextResponse.json({ error: `${kind} unavailable` }, { status: 503 });
      const sample =
        kind === "chat-reports"
          ? filterByStatus(sampleChatReports(), status)
          : kind === "market-reports"
            ? filterByStatus(sampleMarketReports(), status)
            : kind === "resolutions"
              ? sampleFlaggedResolutions()
              : sampleDrafts();
      return NextResponse.json({ items: sample, source: "sample" });
    }
  },
);
