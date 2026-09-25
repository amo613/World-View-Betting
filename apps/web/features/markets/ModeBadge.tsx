"use client";
// How a market resolves, at a glance (the UI overhaul): data markets carry a cyan
// pulse ("the data resolves it"), optimistic ones a violet shield ("proposed with
// evidence, anyone holding a stake may dispute"). A live proposal adds its chip.
import { Pulse, ShieldCheck } from "@phosphor-icons/react";
import { RESOLUTION_MODE } from "@gev/domain/program";
import { cn } from "@/lib/cn";
import type { LiveProposal } from "@/features/trade/types";
import { timeLeft } from "./list";

export function ModeBadge({ mode, long = false }: { mode: number; long?: boolean }) {
  const optimistic = mode === RESOLUTION_MODE.optimistic;
  return (
    <span
      title={
        optimistic
          ? "Optimistic: an outcome is proposed with evidence, then anyone holding a stake may dispute it"
          : "Data: resolved automatically by code from public data"
      }
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded-[2px] border px-1.5 py-px font-data text-[10px] font-semibold tracking-[0.06em]",
        optimistic ? "border-viz-3 text-viz-3" : "border-viz-1 text-viz-1",
      )}
    >
      {optimistic ? <ShieldCheck size={11} weight="bold" /> : <Pulse size={11} weight="bold" />}
      {optimistic
        ? long
          ? "OPTIMISTIC · ANYONE CAN DISPUTE"
          : "OPTIMISTIC"
        : long
          ? "DATA · RESOLVES AUTOMATICALLY"
          : "DATA"}
    </span>
  );
}

export function ProposalChip({ proposal, now }: { proposal: LiveProposal; now: number }) {
  const disputed = proposal.status === "disputed";
  const left = timeLeft(proposal.challengeEndsAt, now);
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center rounded-[2px] px-1.5 py-px font-data text-[10px] font-semibold tracking-[0.04em] text-ground",
        disputed ? "bg-no" : "bg-viz-3",
      )}
    >
      {disputed ? "DISPUTED" : left ? `PROPOSED · ${left}` : "PROPOSED"}
    </span>
  );
}
