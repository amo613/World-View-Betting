"use client";
// The create-market flow (spec 0005 AC-4): a modal form over a prefilled
// MarketDraft. Every field is typed (a number within min/max/step, or a
// horizon picked from a fixed list) — no free text, matching the community
// markets template spirit (spec 0009), which owns the real guided, server
// validated, auto published creation this hands off to.
import * as Dialog from "@radix-ui/react-dialog";
import { X } from "@phosphor-icons/react";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/cn";
import { MAX_BOUNDARIES, ORACLE_TEMPLATES, TEMPLATE_CHOICES, isOracleTemplate } from "./oracle";
import { renderTitle, resolveAtFromHorizon, templateParams } from "./prefill";
import type { MarketDraft, MarketDraftSubmission } from "./types";

const DAY_SECS = 86_400;
const HOUR_SECS = 3_600;

function horizonChipLabel(secs: number): string {
  if (secs % DAY_SECS === 0) return `${secs / DAY_SECS}d`;
  return `${Math.round(secs / HOUR_SECS)}h`;
}

export function CreateMarketFlow({
  open,
  onOpenChange,
  draft,
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  draft: MarketDraft;
  onSubmit: (submission: MarketDraftSubmission) => void;
}) {
  const [horizonSecs, setHorizonSecs] = useState(draft.resolveHorizonSecs);
  // An event may offer several templates (spec 0019 AC-11); the first is the draft's own.
  const choices = TEMPLATE_CHOICES[draft.sourceLayerId];
  const [templateId, setTemplateId] = useState<string>(draft.sourceLayerId);
  const params = useMemo(
    () =>
      templateId !== draft.sourceLayerId && isOracleTemplate(templateId)
        ? templateParams(templateId)
        : draft.params,
    [templateId, draft],
  );
  const [paramValues, setParamValues] = useState<Record<string, number>>(() =>
    Object.fromEntries(draft.params.map((p) => [p.key, p.value])),
  );
  const template = isOracleTemplate(templateId) ? ORACLE_TEMPLATES[templateId] : null;
  const thresholdParam = params.find((p) => p.key === "threshold");
  // A range market (spec 0018 AC-9): 2..7 rising boundaries make 3..8 outcomes.
  const [ranged, setRanged] = useState(false);
  const startBoundaries = (p: typeof thresholdParam): number[] => {
    if (!p) return [];
    const next = Math.min(p.value + p.step * 10, p.max);
    return next > p.value ? [p.value, next] : [Math.max(p.value - p.step * 10, p.min), p.value];
  };
  const [boundaries, setBoundaries] = useState<number[]>(() => startBoundaries(thresholdParam));
  const pickTemplate = (id: string) => {
    const next =
      id !== draft.sourceLayerId && isOracleTemplate(id) ? templateParams(id) : draft.params;
    setTemplateId(id);
    setParamValues(Object.fromEntries(next.map((p) => [p.key, p.value])));
    setBoundaries(startBoundaries(next.find((p) => p.key === "threshold")));
    setRanged(false);
  };
  const rising = boundaries.every((v, k) => k === 0 || v > boundaries[k - 1]!);

  // The exact question and outcomes the server will store (features/market-create/oracle.ts).
  const { title, outcomes } = useMemo(() => {
    const threshold = paramValues.threshold ?? thresholdParam?.value ?? 0;
    const resolveAt = resolveAtFromHorizon(Math.floor(Date.now() / 1_000), horizonSecs);
    const shown = draft.sourceLabel ?? draft.sourceEventName;
    if (template?.ranges && ranged)
      return {
        title: template.ranges.question(shown, resolveAt),
        outcomes: template.ranges.labels(boundaries),
      };
    return {
      title: template
        ? template.question(shown, threshold, resolveAt)
        : renderTitle(draft, paramValues, horizonSecs),
      outcomes: ["Yes", "No"],
    };
  }, [draft, paramValues, horizonSecs, template, thresholdParam, ranged, boundaries]);

  const setBoundary = (k: number, v: number) =>
    setBoundaries((b) => b.map((x, j) => (j === k ? v : x)));

  const submit = () => {
    onSubmit({
      draft,
      template: templateId,
      horizonSecs,
      paramValues,
      resolveAtSecs: resolveAtFromHorizon(Math.floor(Date.now() / 1_000), horizonSecs),
      boundaries: template?.ranges && ranged ? boundaries : undefined,
    });
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/60" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-[min(420px,92vw)] -translate-x-1/2 -translate-y-1/2 rounded-panel border border-hairline bg-surface p-4 font-data text-[13px] text-content shadow-xl">
          <div className="mb-3 flex items-center justify-between">
            <Dialog.Title className="text-[15px] font-semibold">Create a market</Dialog.Title>
            <Dialog.Close asChild>
              <button
                aria-label="Close"
                className="rounded-control p-1 text-content-muted hover:bg-surface-raised hover:text-content"
              >
                <X size={16} />
              </button>
            </Dialog.Close>
          </div>
          <Dialog.Description className="sr-only">
            Fill in the typed fields to create a market from this map event.
          </Dialog.Description>

          <p className="mb-3 rounded-control border border-hairline bg-ground p-2 text-content">
            {title}
            <span className="mt-1 block text-[12px] text-content-muted">
              {outcomes.join(" · ")}
            </span>
          </p>

          {choices && (
            <div className="mb-2 flex rounded-control border border-hairline p-0.5">
              {choices.map((c) => (
                <button
                  key={c.id}
                  onClick={() => pickTemplate(c.id)}
                  className={cn(
                    "flex-1 rounded-[calc(var(--radius-control)-2px)] px-3 py-1.5 text-[12px] transition-colors",
                    templateId === c.id
                      ? "bg-surface-raised text-content"
                      : "text-content-muted hover:text-content",
                  )}
                >
                  {c.label}
                </button>
              ))}
            </div>
          )}

          {template?.ranges && thresholdParam && (
            <div className="mb-3 flex rounded-control border border-hairline p-0.5">
              {([false, true] as const).map((r) => (
                <button
                  key={String(r)}
                  onClick={() => setRanged(r)}
                  className={cn(
                    "flex-1 rounded-[calc(var(--radius-control)-2px)] px-3 py-1.5 text-[12px] transition-colors",
                    ranged === r
                      ? "bg-surface-raised text-content"
                      : "text-content-muted hover:text-content",
                  )}
                >
                  {r ? "Ranges (3 to 8 outcomes)" : "Yes / No"}
                </button>
              ))}
            </div>
          )}

          {ranged && thresholdParam ? (
            <div className="mb-3 flex flex-col gap-2">
              <span className="text-[12px] uppercase tracking-wider text-content-muted">
                Boundaries
              </span>
              {boundaries.map((v, k) => (
                <div key={k} className="flex items-center gap-2">
                  <input
                    type="number"
                    min={thresholdParam.min}
                    max={thresholdParam.max}
                    step={thresholdParam.step}
                    value={v}
                    onChange={(e) => {
                      const n = Number(e.target.value);
                      if (Number.isFinite(n)) setBoundary(k, n);
                    }}
                    className="flex-1 rounded-control border border-hairline bg-ground px-3 py-2 text-content outline-none focus:border-primary"
                  />
                  {boundaries.length > 2 && (
                    <button
                      onClick={() => setBoundaries((b) => b.filter((_, j) => j !== k))}
                      className="rounded-control px-2 py-1 text-content-muted hover:bg-surface-raised hover:text-content"
                      aria-label="Remove boundary"
                    >
                      <X size={14} />
                    </button>
                  )}
                </div>
              ))}
              {boundaries.length < MAX_BOUNDARIES && (
                <button
                  onClick={() =>
                    setBoundaries((b) => [
                      ...b,
                      Math.min(
                        (b[b.length - 1] ?? thresholdParam.value) + thresholdParam.step * 10,
                        thresholdParam.max,
                      ),
                    ])
                  }
                  className="self-start text-[12px] text-primary hover:underline"
                >
                  Add a boundary
                </button>
              )}
              {!rising && (
                <p className="text-[12px] text-no">
                  Each boundary must be above the one before it.
                </p>
              )}
            </div>
          ) : (
            params.map((p) => (
              <label key={p.key} className="mb-3 flex flex-col gap-1">
                <span className="flex items-center justify-between text-[12px] uppercase tracking-wider text-content-muted">
                  {p.label}
                  <span className="text-content">
                    {paramValues[p.key] ?? p.value}
                    {p.unit ?? ""}
                  </span>
                </span>
                <input
                  type="number"
                  min={p.min}
                  max={p.max}
                  step={p.step}
                  value={paramValues[p.key] ?? p.value}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    setParamValues((prev) => ({
                      ...prev,
                      [p.key]: Number.isFinite(v) ? v : p.value,
                    }));
                  }}
                  className="rounded-control border border-hairline bg-ground px-3 py-2 text-content outline-none focus:border-primary"
                />
              </label>
            ))
          )}

          <div className="mb-3 flex flex-col gap-1">
            <span className="text-[12px] uppercase tracking-wider text-content-muted">
              Resolves in
            </span>
            <div className="flex flex-wrap gap-1">
              {draft.horizonOptionsSecs.map((secs) => (
                <button
                  key={secs}
                  onClick={() => setHorizonSecs(secs)}
                  className={cn(
                    "rounded-control border px-3 py-1.5 transition-colors",
                    secs === horizonSecs
                      ? "border-primary bg-surface-raised text-content"
                      : "border-hairline text-content-muted hover:bg-surface-raised",
                  )}
                >
                  {horizonChipLabel(secs)}
                </button>
              ))}
            </div>
          </div>

          <p className="mb-4 text-[12px] text-content-faint">
            The market opens as a pool with the platform&apos;s small start share and resolves from
            its data source. You pay nothing to create it and earn the creator share of its trading
            fees.
          </p>

          <Button
            variant="primary"
            onClick={submit}
            disabled={ranged && !rising}
            className="w-full justify-center"
          >
            Create market
          </Button>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
