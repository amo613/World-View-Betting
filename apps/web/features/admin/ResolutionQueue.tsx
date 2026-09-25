"use client";
// The optimistic resolution queues (spec 0017 AC-23): open disputes with the
// proposal, the dispute reason, the evidence and the agent run behind it, the alarms
// at 24 and 48 hours and the time left before the dispute voids by itself; and the
// escalations the agent could not settle alone. Every action is audited with a
// reason and signed on chain by the engine's admin key.
import { fromE6 } from "@gev/domain/program";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Skeleton } from "@/components/hud/states";
import { cn } from "@/lib/cn";
import { ConfirmDialog } from "./ConfirmDialog";
import { postAdminAction } from "./client";
import type { DisputeQueueRow, EscalationRow } from "./types";

const usd = (e6: string) =>
  `${fromE6(BigInt(e6)).toLocaleString(undefined, { maximumFractionDigits: 2 })} tUSDC`;
const when = (ts: number) =>
  new Date(ts * 1000).toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
const hoursLeft = (ts: number) => Math.max(0, (ts - Date.now() / 1000) / 3_600).toFixed(1);

function useQueue<T>(kind: "disputes" | "escalations") {
  const [items, setItems] = useState<T[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = () => {
    fetch(`/api/admin/queues/${kind}`, { cache: "no-store" })
      .then(async (res) => {
        const data = (await res.json().catch(() => ({}))) as { items?: T[]; error?: string };
        if (!res.ok) throw new Error(data.error ?? `request failed (${res.status})`);
        setItems(data.items ?? []);
        setError(null);
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  };
  useEffect(() => {
    load();
    const id = setInterval(load, 30_000);
    return () => clearInterval(id);
  }, [kind]);
  return { items, error, load };
}

function Dispute({ d, reload }: { d: DisputeQueueRow; reload: () => void }) {
  const [overturnTo, setOverturnTo] = useState(d.proposedOutcome === 0 ? 1 : 0);
  const [showRun, setShowRun] = useState(false);
  const decide = async (decision: string, reason: string, outcome?: number) => {
    await postAdminAction(`/api/admin/markets/${d.marketDbId}/decide`, reason, {
      decision,
      outcome,
    });
    reload();
  };
  const label = (i: number) => d.outcomeLabels[i] ?? `Outcome ${i + 1}`;
  return (
    <li className="flex flex-col gap-2 rounded-control border border-hairline p-2 text-[12px]">
      <div className="flex items-start justify-between gap-2">
        <span className="text-content">{d.question}</span>
        {d.alarmLevel > 0 && (
          <span className="shrink-0 rounded-control border border-no px-1.5 py-0.5 text-no">
            open {d.alarmLevel}+ h
          </span>
        )}
      </div>
      <p className="text-content-muted">
        Proposed {label(d.proposedOutcome)} (value {d.observedValue}, bond {usd(d.bond)}). Disputed{" "}
        {when(d.disputedAt)} by {d.disputer.slice(0, 6)}… with {usd(d.disputeBond)}. Voids by itself
        in {hoursLeft(d.expiresAt)} h.
      </p>
      {d.reason && <p className="text-content">Reason: “{d.reason}”</p>}
      {d.evidence.length > 0 && (
        <ul className="flex flex-col gap-0.5 text-content-muted">
          {d.evidence.map((e, i) => (
            <li key={i} className="truncate">
              {e.status === "used" ? "● " : "○ "}
              {e.url ? (
                <a
                  href={e.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-primary hover:underline"
                >
                  {e.title ?? e.url}
                </a>
              ) : (
                (e.title ?? "evidence")
              )}
              {e.excerpt ? ` · ${e.excerpt}` : ""}
            </li>
          ))}
          {d.evidenceCount > d.evidence.length && (
            <li>… {d.evidenceCount - d.evidence.length} more</li>
          )}
        </ul>
      )}
      {d.agentRun && (
        <div>
          <button onClick={() => setShowRun((s) => !s)} className="text-primary hover:underline">
            {showRun ? "Hide the agent run" : "Show the agent run"}
          </button>
          {showRun && (
            <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap rounded-control bg-ground p-2 text-[11px] text-content-muted">
              {JSON.stringify(d.agentRun, null, 2)}
            </pre>
          )}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-1">
        <ConfirmDialog
          trigger={<Button variant="ghost">Uphold</Button>}
          title="Uphold the proposal"
          description={`${label(d.proposedOutcome)} becomes final. The disputer's bond goes half to the proposer and half to the reserve.`}
          confirmLabel="Uphold"
          onConfirm={(r) => decide("upheld", r)}
        />
        <select
          value={overturnTo}
          onChange={(e) => setOverturnTo(Number(e.target.value))}
          className="rounded-control border border-hairline bg-ground px-1.5 py-1 text-content"
          aria-label="Outcome to overturn to"
        >
          {d.outcomeLabels.map((l, i) =>
            i === d.proposedOutcome ? null : (
              <option key={i} value={i}>
                {l}
              </option>
            ),
          )}
        </select>
        <ConfirmDialog
          trigger={<Button variant="ghost">Overturn</Button>}
          title={`Overturn to ${label(overturnTo)}`}
          description="Your outcome becomes final. The disputer gets the bond back plus half of the proposer's bond."
          confirmLabel="Overturn"
          danger
          onConfirm={(r) => decide("overturned", r, overturnTo)}
        />
        <ConfirmDialog
          trigger={<Button variant="ghost">Reject (premature)</Button>}
          title="Reject as premature"
          description="No outcome is known yet. Trading reopens before its close, otherwise a new proposal follows. The disputer is paid as for an overturn."
          confirmLabel="Reject"
          onConfirm={(r) => decide("rejected", r)}
        />
        <ConfirmDialog
          trigger={<Button variant="danger">Void</Button>}
          title="Void the market"
          description="The market voids (admin void). Both bonds return in full and positions are refunded."
          confirmLabel="Void"
          danger
          onConfirm={(r) => decide("void", r)}
        />
      </div>
    </li>
  );
}

function Escalation({ e, reload }: { e: EscalationRow; reload: () => void }) {
  const [outcome, setOutcome] = useState(0);
  const [value, setValue] = useState("0");
  const [note, setNote] = useState("");
  return (
    <li className="flex flex-col gap-2 rounded-control border border-hairline p-2 text-[12px]">
      <span className="text-content">{e.question}</span>
      <p className="text-content-muted">
        {e.kind ?? "market"} · resolves {when(e.resolveAt)} · escalated {when(e.since)}:{" "}
        {e.reason ?? "needs a human"}
      </p>
      <div className="flex flex-wrap items-center gap-1">
        <select
          value={outcome}
          onChange={(ev) => setOutcome(Number(ev.target.value))}
          className="rounded-control border border-hairline bg-ground px-1.5 py-1 text-content"
          aria-label="Outcome to propose"
        >
          {e.outcomeLabels.map((l, i) => (
            <option key={i} value={i}>
              {l}
            </option>
          ))}
        </select>
        <input
          value={value}
          onChange={(ev) => setValue(ev.target.value.replace(/[^\d-]/g, ""))}
          inputMode="numeric"
          aria-label="Observed value"
          className="w-24 rounded-control border border-hairline bg-ground px-1.5 py-1 text-content"
        />
      </div>
      <textarea
        value={note}
        onChange={(ev) => setNote(ev.target.value)}
        rows={2}
        placeholder="The evidence: what you checked and where (stored and hashed into the proposal)."
        className="rounded-control border border-hairline bg-ground px-2 py-1 text-content"
      />
      <div className="flex flex-wrap gap-1">
        <ConfirmDialog
          trigger={
            <Button variant="primary" disabled={note.trim().length < 10}>
              Propose
            </Button>
          }
          title={`Propose ${e.outcomeLabels[outcome] ?? outcome}`}
          description="The engine co signs with the oracle key; a 2 hour challenge window follows, as for the agent's proposals."
          confirmLabel="Propose"
          onConfirm={async (r) => {
            await postAdminAction(`/api/admin/markets/${e.marketDbId}/propose`, r, {
              outcome,
              value: Number(value || "0"),
              note,
            });
            reload();
          }}
        />
        <ConfirmDialog
          trigger={<Button variant="danger">Void</Button>}
          title="Void the market"
          description="The market voids (admin void) and positions are refunded."
          confirmLabel="Void"
          danger
          onConfirm={async (r) => {
            await postAdminAction(`/api/admin/markets/${e.marketDbId}/void`, r);
            reload();
          }}
        />
      </div>
    </li>
  );
}

export function ResolutionQueue() {
  const disputes = useQueue<DisputeQueueRow>("disputes");
  const escalations = useQueue<EscalationRow>("escalations");
  const section = (title: string, n: number | undefined) => (
    <span
      className={cn(
        "text-[12px] uppercase tracking-wider",
        n ? "text-content" : "text-content-muted",
      )}
    >
      {title} ({n ?? "…"})
    </span>
  );
  return (
    <div className="flex flex-col gap-3">
      {section("Disputes", disputes.items?.length)}
      {disputes.error && <p className="text-[12px] text-no">{disputes.error}</p>}
      {disputes.items === null && !disputes.error ? (
        <Skeleton className="h-16" />
      ) : (
        <ul className="flex flex-col gap-2">
          {disputes.items?.map((d) => (
            <Dispute key={`${d.marketId}:${d.round}`} d={d} reload={disputes.load} />
          ))}
          {disputes.items?.length === 0 && (
            <li className="text-[12px] text-content-faint">No open disputes.</li>
          )}
        </ul>
      )}
      {section("Escalations", escalations.items?.length)}
      {escalations.error && <p className="text-[12px] text-no">{escalations.error}</p>}
      {escalations.items === null && !escalations.error ? (
        <Skeleton className="h-16" />
      ) : (
        <ul className="flex flex-col gap-2">
          {escalations.items?.map((e) => (
            <Escalation key={e.marketId} e={e} reload={escalations.load} />
          ))}
          {escalations.items?.length === 0 && (
            <li className="text-[12px] text-content-faint">Nothing escalated.</li>
          )}
        </ul>
      )}
    </div>
  );
}
