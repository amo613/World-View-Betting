"use client";
// What decides this market, before the trade (spec 0019 AC-9): the source with a
// link, the query, the line or buckets, the live value against it, the grace, the
// backup source and the revision rule; after resolution, the deciding value.
// Reads /api/markets/[id]/readout on open and every 60 s (the engine caches 60 s).
import { ArrowSquareOut } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import {
  externalLine,
  graceText,
  liveLine,
  resolvedLine,
  ruleLines,
  type Readout,
} from "./readout";
import { backgroundFetch } from "@/features/protection/backoff";

export function ReadoutBlock({
  marketId,
  labels,
  status,
  day,
}: {
  marketId: string;
  labels: string[];
  status: number;
  day: (ts: number) => string;
}) {
  const [r, setR] = useState<Readout | null>(null);
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));

  useEffect(() => {
    let alive = true;
    const load = () =>
      backgroundFetch(`/api/markets/${marketId}/readout`, { cache: "no-store" })
        .then((res) => (res.ok ? (res.json() as Promise<Readout>) : null))
        .then((v) => {
          if (alive && v) {
            setR(v);
            setNow(Math.floor(Date.now() / 1000));
          }
        })
        .catch(() => {});
    void load();
    const id = setInterval(load, 60_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [marketId, status]);

  if (!r) return null;
  const live = resolvedLine(r, labels, day) ?? liveLine(r, labels, now);
  const facts = [
    r.resolve_at ? `Resolves ${day(r.resolve_at)}` : null,
    r.mode === "direct" ? `grace ${graceText(r.grace_secs)}` : null,
    r.source.fallback ? `backup: ${r.source.fallback}` : null,
  ].filter(Boolean);

  return (
    <div className="flex flex-col gap-1 rounded-control border border-hairline bg-surface px-2.5 py-2 text-[12px]">
      <div className="flex min-w-0 items-center gap-2">
        <span className="font-data text-[10px] uppercase tracking-[0.08em] text-content-muted">
          Decided by
        </span>
        {r.source.url ? (
          <a
            href={r.source.url}
            target="_blank"
            rel="noreferrer"
            className="flex items-center gap-1 text-content hover:underline"
          >
            {r.source.name ?? r.source.id}
            <ArrowSquareOut size={12} aria-hidden />
          </a>
        ) : (
          <span className="text-content">{r.source.name ?? r.source.id}</span>
        )}
        {r.query && (
          <span
            className="min-w-0 truncate font-data text-[11px] text-content-faint"
            title={r.query}
          >
            {r.query}
          </span>
        )}
      </div>
      {ruleLines(r, labels).map((l) => (
        <p key={l} className="text-content">
          {l}
        </p>
      ))}
      {live && <p className="font-data text-[12px] tabular-nums text-content">{live}</p>}
      {facts.length > 0 && <p className="text-content-faint">{facts.join(" · ")}</p>}
      {r.revision && <p className="text-content-faint">{r.revision}</p>}
      {r.external && (
        <p className="flex items-center gap-1.5 border-t border-hairline pt-1 text-content-muted">
          <span className="shrink-0 font-data text-[10px] uppercase tracking-[0.08em] text-content-faint">
            Outside reference
          </span>
          {r.external.url ? (
            <a href={r.external.url} target="_blank" rel="noreferrer" className="hover:underline">
              {externalLine(r)}
            </a>
          ) : (
            externalLine(r)
          )}
        </p>
      )}
    </div>
  );
}
