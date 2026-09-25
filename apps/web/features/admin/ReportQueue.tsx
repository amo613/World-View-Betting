"use client";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Skeleton } from "@/components/hud/states";
import { cn } from "@/lib/cn";
import { ConfirmDialog } from "./ConfirmDialog";
import { postAdminAction } from "./client";
import type {
  ChatReportRow,
  DraftMonitorRow,
  FlaggedResolutionRow,
  MarketReportRow,
  QueueKind,
} from "./types";

const TABS: { kind: QueueKind; label: string }[] = [
  { kind: "chat-reports", label: "Chat reports" },
  { kind: "market-reports", label: "Market reports" },
  { kind: "resolutions", label: "Flagged resolutions" },
  { kind: "drafts", label: "Factory drafts" },
];

/** The queues for the roughly 1-3% that need a human (spec 0015 AC-4): chat
 * and market reports feed straight into their resolving action; flagged
 * resolutions are approved or voided; factory drafts are read only
 * monitoring — spec 0008 publishes and rejects deterministically, so the
 * admin does not gate drafts. */
export function ReportQueue() {
  const [tab, setTab] = useState<QueueKind>("chat-reports");
  const [items, setItems] = useState<unknown[]>([]);
  const [loading, setLoading] = useState(true);

  const load = () => {
    setLoading(true);
    fetch(`/api/admin/queues/${tab}`)
      .then((res) => (res.ok ? res.json() : { items: [] }))
      .then((data: { items?: unknown[] }) => setItems(data.items ?? []))
      .catch(() => setItems([]))
      .finally(() => setLoading(false));
  };

  useEffect(load, [tab]);

  const resolveReport = async (path: string, reason: string) => {
    await postAdminAction(path, reason);
    load();
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap rounded-control border border-hairline p-0.5">
        {TABS.map((t) => (
          <button
            key={t.kind}
            onClick={() => setTab(t.kind)}
            className={cn(
              "rounded-[calc(var(--radius-control)-2px)] px-2.5 py-1 text-[12px] transition-colors",
              tab === t.kind
                ? "bg-surface-raised text-content"
                : "text-content-muted hover:text-content",
            )}
          >
            {t.label}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="flex flex-col gap-2">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      ) : items.length === 0 ? (
        <p className="py-4 text-center text-[12px] text-content-faint">Queue is empty.</p>
      ) : tab === "chat-reports" ? (
        <ChatReportsList
          rows={items as ChatReportRow[]}
          onHide={(messageId, reason) =>
            resolveReport(`/api/admin/messages/${messageId}/hide`, reason)
          }
        />
      ) : tab === "market-reports" ? (
        <MarketReportsList
          rows={items as MarketReportRow[]}
          onSuspend={(marketId, reason) =>
            resolveReport(`/api/admin/markets/${marketId}/suspend`, reason)
          }
          onVoid={(marketId, reason) =>
            resolveReport(`/api/admin/markets/${marketId}/void`, reason)
          }
        />
      ) : tab === "resolutions" ? (
        <ResolutionsList
          rows={items as FlaggedResolutionRow[]}
          onApprove={(marketId, reason) =>
            resolveReport(`/api/admin/resolutions/${marketId}/approve`, reason)
          }
          onVoid={(marketId, reason) =>
            resolveReport(`/api/admin/resolutions/${marketId}/void`, reason)
          }
        />
      ) : (
        <DraftsList rows={items as DraftMonitorRow[]} />
      )}
    </div>
  );
}

function ChatReportsList({
  rows,
  onHide,
}: {
  rows: ChatReportRow[];
  onHide: (messageId: string, reason: string) => Promise<void>;
}) {
  return (
    <ul className="flex flex-col gap-1.5">
      {rows.map((r) => (
        <li
          key={r.id}
          className="flex items-center justify-between gap-2 rounded-control border border-hairline bg-ground px-2 py-1.5"
        >
          <div className="min-w-0">
            <div className="truncate text-[13px] text-content">&ldquo;{r.messageBody}&rdquo;</div>
            <div className="text-[11px] text-content-faint">
              reported: {r.reason ?? "no reason given"}
            </div>
          </div>
          <ConfirmDialog
            trigger={<Button variant="danger">Hide message</Button>}
            title="Hide this message"
            description="Soft deletes it (tombstone) and removes it from history."
            confirmLabel="Hide"
            danger
            onConfirm={(reason) => onHide(r.messageId, reason)}
          />
        </li>
      ))}
    </ul>
  );
}

function MarketReportsList({
  rows,
  onSuspend,
  onVoid,
}: {
  rows: MarketReportRow[];
  onSuspend: (marketId: string, reason: string) => Promise<void>;
  onVoid: (marketId: string, reason: string) => Promise<void>;
}) {
  return (
    <ul className="flex flex-col gap-1.5">
      {rows.map((r) => (
        <li
          key={r.id}
          className="flex items-center justify-between gap-2 rounded-control border border-hairline bg-ground px-2 py-1.5"
        >
          <div className="min-w-0">
            <div className="truncate text-[13px] text-content">{r.marketQuestion}</div>
            <div className="text-[11px] text-content-faint">
              reported: {r.reason ?? "no reason given"}
            </div>
          </div>
          <div className="flex shrink-0 gap-1.5">
            <ConfirmDialog
              trigger={<Button>Suspend</Button>}
              title={`Suspend "${r.marketQuestion}"`}
              confirmLabel="Suspend"
              onConfirm={(reason) => onSuspend(r.marketId, reason)}
            />
            <ConfirmDialog
              trigger={<Button variant="danger">Void</Button>}
              title={`Void "${r.marketQuestion}"`}
              description="Terminal — refunds every position. This cannot be undone."
              confirmLabel="Void and refund"
              danger
              onConfirm={(reason) => onVoid(r.marketId, reason)}
            />
          </div>
        </li>
      ))}
    </ul>
  );
}

function ResolutionsList({
  rows,
  onApprove,
  onVoid,
}: {
  rows: FlaggedResolutionRow[];
  onApprove: (marketId: string, reason: string) => Promise<void>;
  onVoid: (marketId: string, reason: string) => Promise<void>;
}) {
  return (
    <ul className="flex flex-col gap-1.5">
      {rows.map((r) => (
        <li
          key={r.marketId}
          className="flex items-center justify-between gap-2 rounded-control border border-hairline bg-ground px-2 py-1.5"
        >
          <div className="min-w-0">
            <div className="truncate text-[13px] text-content">{r.question}</div>
            <div className="text-[11px] text-content-faint">
              held: {r.flagReason ?? "unspecified"}
            </div>
          </div>
          <div className="flex shrink-0 gap-1.5">
            <ConfirmDialog
              trigger={<Button>Approve</Button>}
              title={`Approve the resolution for "${r.question}"`}
              confirmLabel="Approve"
              onConfirm={(reason) => onApprove(r.marketId, reason)}
            />
            <ConfirmDialog
              trigger={<Button variant="danger">Void</Button>}
              title={`Void "${r.question}" instead`}
              description="Runs the spec 0007 refund path. This cannot be undone."
              confirmLabel="Void and refund"
              danger
              onConfirm={(reason) => onVoid(r.marketId, reason)}
            />
          </div>
        </li>
      ))}
    </ul>
  );
}

function DraftsList({ rows }: { rows: DraftMonitorRow[] }) {
  return (
    <ul className="flex flex-col gap-1.5">
      {rows.map((r) => (
        <li
          key={r.id}
          className="flex items-center justify-between gap-2 rounded-control border border-hairline bg-ground px-2 py-1.5"
        >
          <div className="min-w-0 truncate text-[13px] text-content">{r.question}</div>
          <div className="flex shrink-0 gap-1.5 text-[11px] text-content-faint">
            <span>{r.status}</span>
            <span>· {r.validationStatus}</span>
          </div>
        </li>
      ))}
    </ul>
  );
}
