"use client";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Skeleton } from "@/components/hud/states";
import { cn } from "@/lib/cn";
import { ConfirmDialog } from "./ConfirmDialog";
import { postAdminAction } from "./client";
import { canSuspend, canUnsuspend, canVoid } from "./lifecycle";
import { sampleMarkets } from "./sample";
import type { AdminMarketRow, MarketStatus } from "./types";

const STATUS_TONE: Record<MarketStatus, string> = {
  open: "text-yes",
  suspended: "text-signal",
  closed: "text-content-faint",
  resolved: "text-content-muted",
  voided: "text-no",
};

/** Search, filter, and act on markets (spec 0015 AC-3): suspend/unsuspend are
 * reversible; void is terminal (there is no admin "close" of a live market —
 * it would strand funds; void refunds instead, spec 0007). */
export function MarketBrowser() {
  const [markets, setMarkets] = useState<AdminMarketRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState<MarketStatus | "">("");
  const [q, setQ] = useState("");

  const load = () => {
    setLoading(true);
    const params = new URLSearchParams();
    if (status) params.set("status", status);
    if (q) params.set("q", q);
    fetch(`/api/admin/markets?${params.toString()}`)
      .then((res) => (res.ok ? res.json() : { markets: sampleMarkets() }))
      .then((data: { markets?: AdminMarketRow[] }) => setMarkets(data.markets ?? sampleMarkets()))
      .catch(() => setMarkets(sampleMarkets()))
      .finally(() => setLoading(false));
  };

  useEffect(load, [status, q]);

  const act = async (action: "suspend" | "unsuspend" | "void", id: string, reason: string) => {
    await postAdminAction(`/api/admin/markets/${id}/${action}`, reason);
    load();
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search question…"
          className="min-w-0 flex-1 rounded-control border border-hairline bg-ground px-2 py-1 text-[13px] text-content outline-none focus:border-primary"
        />
        <select
          value={status}
          onChange={(e) => setStatus(e.target.value as MarketStatus | "")}
          className="rounded-control border border-hairline bg-ground px-2 py-1 text-[13px] text-content"
        >
          <option value="">All statuses</option>
          <option value="open">Open</option>
          <option value="suspended">Suspended</option>
          <option value="closed">Closed</option>
          <option value="resolved">Resolved</option>
          <option value="voided">Voided</option>
        </select>
      </div>

      {loading ? (
        <div className="flex flex-col gap-2">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </div>
      ) : markets.length === 0 ? (
        <p className="py-4 text-center text-[12px] text-content-faint">
          No markets match this filter.
        </p>
      ) : (
        <ul className="flex flex-col gap-1.5">
          {markets.map((m) => (
            <li
              key={m.id}
              className="flex items-center justify-between gap-2 rounded-control border border-hairline bg-ground px-2 py-1.5"
            >
              <div className="min-w-0">
                <div className="truncate text-[13px] text-content">{m.question}</div>
                <div className="flex items-center gap-1.5 text-[11px] text-content-faint">
                  <span className={cn("uppercase tracking-wider", STATUS_TONE[m.status])}>
                    {m.status}
                  </span>
                  <span>· {m.source}</span>
                  <span>· ${m.totalVolume.toLocaleString()}</span>
                </div>
              </div>
              <div className="flex shrink-0 gap-1.5">
                {canSuspend(m.status) && (
                  <ConfirmDialog
                    trigger={<Button>Suspend</Button>}
                    title={`Suspend "${m.question}"`}
                    description="Blocks buy/sell until unsuspended. Reversible."
                    confirmLabel="Suspend"
                    onConfirm={(reason) => act("suspend", m.id, reason)}
                  />
                )}
                {canUnsuspend(m.status) && (
                  <ConfirmDialog
                    trigger={<Button>Unsuspend</Button>}
                    title={`Unsuspend "${m.question}"`}
                    confirmLabel="Unsuspend"
                    onConfirm={(reason) => act("unsuspend", m.id, reason)}
                  />
                )}
                {canVoid(m.status) && (
                  <ConfirmDialog
                    trigger={<Button variant="danger">Void</Button>}
                    title={`Void "${m.question}"`}
                    description="Terminal — refunds every position (spec 0007). This cannot be undone."
                    confirmLabel="Void and refund"
                    danger
                    onConfirm={(reason) => act("void", m.id, reason)}
                  />
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
