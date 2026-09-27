"use client";
// Bottom news ticker (news is first class, spec 0003 AC-7): a live scrolling strip
// of real world headlines from the same free RSS sources the map's news layer
// uses (/api/map/news). Self-fetching so every screen shows news; refreshes on an
// interval. Falls back to a quiet label if the feed is briefly empty.
import { useEffect, useMemo, useState } from "react";
import { backgroundFetch } from "@/features/protection/backoff";

interface NewsPoint {
  name: string;
  meta?: { source?: string; headline?: string };
}

const REFRESH_MS = 5 * 60_000;

export function NewsTicker({ items }: { items?: string[] }) {
  const [headlines, setHeadlines] = useState<string[]>([]);

  useEffect(() => {
    if (items && items.length) return; // caller-provided items win
    let ok = true;
    const load = () => {
      backgroundFetch("/api/map/news?bbox=-180,-85,180,85&zoom=2")
        .then((r) => (r.ok ? r.json() : null))
        .then((j: { points?: NewsPoint[] } | null) => {
          if (!ok || !j?.points) return;
          const lines = j.points
            .map((p) => {
              const src = p.meta?.source ? `${p.meta.source} · ` : "";
              return `${src}${p.meta?.headline ?? p.name}`;
            })
            .slice(0, 60);
          setHeadlines(lines);
        })
        .catch(() => {});
    };
    load();
    const t = setInterval(load, REFRESH_MS);
    return () => {
      ok = false;
      clearInterval(t);
    };
  }, [items]);

  const lines = items && items.length ? items : headlines;
  const track = useMemo(() => (lines.length ? [...lines, ...lines] : []), [lines]);

  return (
    <footer className="relative flex h-8 items-center gap-3 overflow-hidden border-t border-hairline bg-surface px-3">
      <span className="z-10 shrink-0 bg-surface pr-2 font-data text-[11px] font-medium uppercase tracking-wider text-signal">
        news
      </span>
      {track.length === 0 ? (
        <div className="min-w-0 flex-1 overflow-hidden whitespace-nowrap font-data text-[12px] text-content-faint">
          Acquiring world news feed…
        </div>
      ) : (
        <div className="min-w-0 flex-1 overflow-hidden">
          <div className="gev-ticker inline-flex whitespace-nowrap font-data text-[12px] text-content-muted">
            {track.map((h, i) => (
              <span key={i} className="mx-4 inline-flex items-center gap-2">
                <span className="text-signal">›</span>
                {h}
              </span>
            ))}
          </div>
        </div>
      )}
      <style>{`
        .gev-ticker { animation: gev-ticker-scroll 120s linear infinite; }
        .gev-ticker:hover { animation-play-state: paused; }
        @keyframes gev-ticker-scroll { from { transform: translateX(0); } to { transform: translateX(-50%); } }
        @media (prefers-reduced-motion: reduce) { .gev-ticker { animation: none; } }
      `}</style>
    </footer>
  );
}
