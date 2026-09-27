"use client";
// The market page's "moved before the news" line (spec 0019 AC-28): the latest big
// move that came at least 30 minutes before any related headline.
import { useEffect, useState } from "react";
import type { Lead } from "./moved";
import { backgroundFetch } from "@/features/protection/backoff";

export function MovedBefore({ marketId }: { marketId: string }) {
  const [lead, setLead] = useState<Lead | null>(null);
  useEffect(() => {
    let alive = true;
    backgroundFetch(`/api/markets/${marketId}/analysis`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : { leads: [] }))
      .then((d: { leads: Lead[] }) => {
        if (alive) setLead([...d.leads].reverse().find((l) => l.leadMinutes !== null) ?? null);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [marketId]);
  if (!lead || lead.leadMinutes === null) return null;
  const pts = Math.round((lead.move.to - lead.move.from) / 100);
  return (
    <p className="rounded-control border border-signal/40 bg-surface px-2.5 py-1.5 text-[12px] text-content-muted">
      <span className="font-data text-[10px] uppercase tracking-[0.08em] text-signal">
        Moved before the news
      </span>{" "}
      {pts > 0 ? "+" : ""}
      {pts} points {new Date(lead.move.at * 1000).toUTCString().slice(5, 22)} UTC,{" "}
      {lead.leadMinutes} minutes before the first related headline: {lead.headline}
    </p>
  );
}
