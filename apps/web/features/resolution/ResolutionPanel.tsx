"use client";
// How this market resolves (spec 0017 AC-22): its rules, a status chip with the
// challenge countdown, the proposed outcome and value, the evidence it rests on, the
// dispute button for holders with at least 1 tUSDC at stake (AC-14), and what the
// admin decided. Refreshes with the market's lifecycle updates and every 30 s.
import { fromE6 } from "@gev/domain/program";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/cn";
import { authedFetch } from "@/features/account/useAuth";
import { ModeBadge } from "@/features/markets/ModeBadge";
import type { MarketView } from "@/features/trade/types";
import { useMarketChannel } from "@/features/realtime/useMarketChannel";
import { fromDto, type ResolutionDto } from "./dto";
import { brier, runLabel } from "./ai";
import { ReadoutBlock } from "./ReadoutBlock";
import {
  canDispute,
  countdown,
  decisionLine,
  phaseOf,
  stepsOf,
  voidLabel,
  type Phase,
  type ResolutionView,
} from "./types";
import { limitNotice } from "@/features/protection/notice";
import { backgroundFetch } from "@/features/protection/backoff";

const usd = (e6: bigint) =>
  `${fromE6(e6).toLocaleString(undefined, { maximumFractionDigits: 2 })} tUSDC`;
const day = (ts: number) =>
  new Date(ts * 1000).toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
const nowSecs = () => Math.floor(Date.now() / 1000);

function chip(phase: Phase, labels: string[]): { text: string; tone: string } {
  const label = (i: number) => labels[i] ?? `Outcome ${i + 1}`;
  switch (phase.key) {
    case "open":
      return { text: "Open", tone: "border-hairline text-content-muted" };
    case "halted":
      return {
        text: "Trading halted: the result is being confirmed",
        tone: "border-signal text-signal",
      };
    case "closed":
      return {
        text: "Trading closed: awaiting the result",
        tone: "border-hairline text-content-muted",
      };
    case "proposed":
      return {
        text: `Proposed: ${label(phase.outcome)}${phase.isEarly ? " (early)" : ""} · challenge ends in ${countdown(phase.endsIn)}`,
        tone: "border-primary text-content",
      };
    case "disputed":
      return {
        text: `Disputed: the admin decides (proposed ${label(phase.outcome)})`,
        tone: "border-no text-no",
      };
    case "final":
      return { text: `Final: ${label(phase.outcome)}`, tone: "border-yes text-yes" };
    case "voided":
      return {
        text: `Voided: ${voidLabel(phase.reason)}. Positions are refunded.`,
        tone: "border-hairline text-content-muted",
      };
  }
}

export function ResolutionPanel({
  market,
  connected,
  onConnect,
  onDispute,
}: {
  market: MarketView;
  connected: boolean;
  onConnect: () => void;
  onDispute: (marketId: string, reason: string) => Promise<void>;
}) {
  const [view, setView] = useState<ResolutionView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [nowS, setNowS] = useState(nowSecs);
  const [showRules, setShowRules] = useState(false);
  const [disputing, setDisputing] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [hintOpen, setHintOpen] = useState(false);
  const [hintUrl, setHintUrl] = useState("");
  const [hintNote, setHintNote] = useState<string | null>(null);
  // Every proposal, dispute and decision arrives on the market's lifecycle channel.
  const lifecycle = useMarketChannel<unknown>(market.marketId, "lifecycle").events.length;

  const load = useCallback(async () => {
    try {
      const res = await backgroundFetch(`/api/markets/${market.marketId}/resolution`, {
        cache: "no-store",
      });
      if (!res.ok) throw new Error(`resolution unavailable (${res.status})`);
      setView(fromDto((await res.json()) as ResolutionDto));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "resolution unavailable");
    }
  }, [market.marketId]);

  useEffect(() => {
    void load();
    const id = setInterval(() => void load(), 30_000);
    return () => clearInterval(id);
  }, [load, lifecycle, market.status, market.holdKind]);
  useEffect(() => {
    const id = setInterval(() => setNowS(nowSecs()), 1_000);
    return () => clearInterval(id);
  }, []);

  if (!view) return error ? <p className="text-[12px] text-content-faint">{error}</p> : null;

  const phase = phaseOf(market.status, market.winningOutcome, view, nowS);
  const c = chip(phase, market.outcomeLabels);
  const steps = stepsOf(view.mode, phase, market, day);
  const takesHints = view.mode === "optimistic" && (phase.key === "open" || phase.key === "closed");
  const p = view.proposal;
  const stake = market.positions.reduce((a, x) => a + x.costBasis, 0n);
  const eligible = canDispute(p, stake, nowS);
  const decided = view.dispute ? decisionLine(view.dispute) : null;

  const submitDispute = async () => {
    if (!connected) return onConnect();
    setBusy(true);
    try {
      await onDispute(market.marketId, reason);
      setDisputing(false);
      setReason("");
      await load();
    } finally {
      setBusy(false);
    }
  };

  const sendHint = async () => {
    if (!connected) return onConnect();
    setHintNote(null);
    const res = await authedFetch(`/api/markets/${market.marketId}/hints`, { url: hintUrl.trim() });
    const j = (await res.json().catch(() => ({}))) as { error?: string };
    if (res.ok) {
      setHintUrl("");
      setHintOpen(false);
      setHintNote("Thanks: the agent checks your link within a few minutes.");
      await load();
    } else setHintNote(limitNotice(res) ?? j.error ?? `The link was not taken (${res.status}).`);
  };

  return (
    <section
      aria-label="How it resolves"
      className="flex flex-col gap-2.5 rounded-panel border border-hairline bg-ground p-3"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-data text-[11px] uppercase tracking-[0.08em] text-content-muted">
          How it resolves
        </span>
        <ModeBadge mode={view.mode === "optimistic" ? 1 : 0} long />
        <span className="flex-1" />
        {view.rulesText && (
          <button
            type="button"
            onClick={() => setShowRules((s) => !s)}
            className="h-7 rounded-control border border-hairline px-2.5 text-[12px] text-content-muted hover:text-content"
          >
            {showRules ? "Hide the rules" : "Read the rules"}
          </button>
        )}
        {takesHints && (
          <button
            type="button"
            onClick={() => setHintOpen((o) => !o)}
            className="h-7 rounded-control border border-hairline px-2.5 text-[12px] text-content-muted hover:text-content"
          >
            Send evidence
          </button>
        )}
      </div>
      <ReadoutBlock
        marketId={market.marketId}
        labels={market.outcomeLabels}
        status={market.status}
        day={day}
      />
      <ol
        className="grid gap-1.5"
        style={{ gridTemplateColumns: `repeat(${steps.steps.length}, minmax(0, 1fr))` }}
      >
        {steps.steps.map((st, i) => {
          const done = i < steps.active;
          const now = i === steps.active;
          return (
            <li key={st.label} className="flex flex-col gap-1">
              <span
                className={cn(
                  "h-1 rounded-[1px]",
                  now && steps.tone === "alert"
                    ? "bg-no"
                    : now && steps.tone === "void"
                      ? "bg-content-faint"
                      : now || done
                        ? view.mode === "optimistic"
                          ? "bg-viz-3"
                          : "bg-viz-1"
                        : "bg-hairline",
                )}
              />
              <span
                className={cn(
                  "font-data text-[11px] font-semibold uppercase tracking-[0.04em]",
                  now ? "text-content" : "text-content-muted",
                )}
              >
                {i + 1} {st.label}
              </span>
              <span className="text-[11px] leading-tight text-content-faint">{st.note}</span>
            </li>
          );
        })}
      </ol>
      <p className={cn("rounded-control border px-2 py-1 text-[12px]", c.tone)}>{c.text}</p>
      {hintOpen && (
        <div className="flex gap-2">
          <label className="sr-only" htmlFor={`hint-${market.marketId}`}>
            A link that shows the result
          </label>
          <input
            id={`hint-${market.marketId}`}
            value={hintUrl}
            onChange={(e) => setHintUrl(e.target.value)}
            placeholder="https:// a page that shows the result"
            className="min-w-0 flex-1 rounded-control border border-hairline bg-surface px-2 py-1.5 text-[12px] text-content outline-none focus:border-primary"
          />
          <Button onClick={() => void sendHint()} disabled={hintUrl.trim().length < 8}>
            Send
          </Button>
        </div>
      )}
      {hintNote && <p className="text-[12px] text-content-muted">{hintNote}</p>}
      {view.event && (
        <p className="text-[12px] text-content-muted">
          Event: {view.event.title} · starts {day(view.event.startsAt)} · {view.event.status}
        </p>
      )}
      {showRules && view.rulesText && (
        <div className="whitespace-pre-line text-[12px] leading-relaxed text-content-muted">
          {view.rulesText}
        </div>
      )}
      {view.ai && <AiLine ai={view.ai} kind={view.kind} />}
      {view.edgeCases.length > 0 && (
        <details className="group text-[12px]">
          <summary className="cursor-pointer select-none font-data text-[11px] uppercase tracking-[0.08em] text-content-muted hover:text-content">
            What happens if
          </summary>
          <dl className="mt-1.5 grid gap-1.5">
            {view.edgeCases.map((e) => (
              <div key={e.key} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3">
                <dt className="text-content">{e.label}</dt>
                <dd
                  className={cn(
                    "text-right font-data text-[11px]",
                    e.action === "not_applicable" ? "text-content-faint" : "text-content",
                  )}
                >
                  {e.outcome}
                </dd>
                <dd className="col-span-2 leading-snug text-content-faint">{e.note}</dd>
              </div>
            ))}
          </dl>
        </details>
      )}

      {p && (
        <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-[12px]">
          <dt className="text-content-muted">Proposed outcome</dt>
          <dd className="text-right">{market.outcomeLabels[p.outcome] ?? p.outcome}</dd>
          <dt className="text-content-muted">Observed value</dt>
          <dd className="text-right">{p.observedValue}</dd>
          <dt className="text-content-muted">Proposed at</dt>
          <dd className="text-right">{day(p.proposedAt)}</dd>
          <dt className="text-content-muted">Bond</dt>
          <dd className="text-right">{usd(p.bond)}</dd>
        </dl>
      )}

      {view.dispute && (
        <div className="text-[12px] text-content-muted">
          <p>
            Disputed {day(view.dispute.disputedAt)} with a bond of {usd(view.dispute.bond)}.
            {view.dispute.reason ? ` Reason: “${view.dispute.reason}”` : ""}
          </p>
          {decided && <p className="mt-1 text-content">{decided}</p>}
        </div>
      )}

      {eligible && !disputing && (
        <Button variant="danger" onClick={() => setDisputing(true)} className="self-start">
          Dispute this result
        </Button>
      )}
      {eligible && disputing && p && (
        <div className="flex flex-col gap-2 rounded-control border border-hairline p-2">
          <p className="text-[12px] text-content-muted">
            Disputing locks a bond of {usd(p.bond)} from your wallet until the admin decides. If the
            proposal is wrong you get it back plus half of the proposer&apos;s bond; if it stands,
            half of yours goes to the proposer and half to the reserve. Your main wallet signs
            (never a trading session).
          </p>
          <textarea
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            rows={3}
            maxLength={1_000}
            placeholder="Why is this result wrong? Link your evidence if you have it."
            className="rounded-control border border-hairline bg-surface px-2 py-1.5 text-content outline-none focus:border-primary"
          />
          <div className="flex gap-2">
            <Button
              variant="primary"
              onClick={() => void submitDispute()}
              disabled={busy || reason.trim().length < 10}
            >
              {busy ? "Disputing…" : `Dispute with ${usd(p.bond)}`}
            </Button>
            <Button variant="ghost" onClick={() => setDisputing(false)} disabled={busy}>
              Cancel
            </Button>
          </div>
        </div>
      )}

      {view.evidence.length > 0 && (
        <div className="flex flex-col gap-1">
          <span className="text-[12px] uppercase tracking-wider text-content-muted">
            Evidence ({view.evidenceCount})
          </span>
          <ul className="flex max-h-56 flex-col gap-1 overflow-y-auto pr-1">
            {view.evidence.map((e) => (
              <li
                key={e.id}
                className="rounded-control border border-hairline px-2 py-1 text-[12px]"
              >
                <div className="flex items-center justify-between gap-2">
                  <span
                    className={cn(
                      "truncate",
                      e.reviewStatus === "rejected"
                        ? "text-content-faint line-through"
                        : "text-content",
                    )}
                  >
                    {e.title ?? e.host ?? "evidence"}
                  </span>
                  <span className="shrink-0 text-content-faint">
                    {e.eventAt ? day(e.eventAt) : ""}
                  </span>
                </div>
                {e.excerpt && <p className="line-clamp-2 text-content-muted">{e.excerpt}</p>}
                <div className="flex items-center justify-between gap-2 text-content-faint">
                  <span>
                    {e.note ??
                      (e.reviewStatus === "used" ? "used by the proposal" : e.reviewStatus)}
                  </span>
                  {e.url && (
                    <a
                      href={e.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-primary hover:underline"
                    >
                      {e.host ?? "source"} ↗
                    </a>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

/** The AI track record (spec 0019 AC-14): the prior, who wrote the rules and made
 * the last decision (model and prompt version), and the kind's Brier score. */
function AiLine({ ai, kind }: { ai: NonNullable<ResolutionView["ai"]>; kind: string | null }) {
  const record = brier(ai.kindRecord);
  const rows = [
    ai.priorBps !== null
      ? ["AI prior", `${Math.round(ai.priorBps / 100)}% for the first outcome`]
      : null,
    runLabel(ai.rules)
      ? ["Rules by", runLabel(ai.rules)]
      : ai.model
        ? ["Drafted by", runLabel(ai)]
        : null,
    ai.approval && runLabel(ai.approval)
      ? [`Approval (${ai.approval.verdict ?? "?"})`, runLabel(ai.approval)]
      : null,
    ai.decision && runLabel(ai.decision)
      ? [
          `Last AI ${ai.decision.kind === "propose" ? "proposal" : "check"} (${(ai.decision.verdict ?? "?").replace(/_/g, " ")})`,
          runLabel(ai.decision),
        ]
      : null,
    record
      ? [
          `Track record${kind ? ` (${kind.replace(/_/g, " ")})` : ""}`,
          `Brier ${record.score.toFixed(3)} over ${record.n} resolved market${record.n === 1 ? "" : "s"}`,
        ]
      : null,
  ].filter((r): r is [string, string] => r !== null && r[1] !== null);
  if (rows.length === 0) return null;
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 rounded-control border border-hairline px-2.5 py-1.5 text-[11px]">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-content-muted">{k}</dt>
          <dd className="truncate text-right font-data text-content" title={v}>
            {v}
          </dd>
        </div>
      ))}
    </dl>
  );
}
