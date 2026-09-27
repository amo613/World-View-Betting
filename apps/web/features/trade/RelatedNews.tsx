"use client";
// Headlines that fit the market (the market popup): /api/markets/[id]/news ranks
// the last three days by shared words; the dot is Jev's threat rating.
import { useEffect, useState } from "react";
import { cn } from "@/lib/cn";
import type { NewsItem } from "./activity";
import { backgroundFetch } from "@/features/protection/backoff";

function age(ts: number, now: number): string {
  const s = Math.max(0, now - ts);
  if (s < 3_600) return `${Math.max(1, Math.floor(s / 60))}m`;
  if (s < 86_400) return `${Math.floor(s / 3_600)}h`;
  return `${Math.floor(s / 86_400)}d`;
}

const level = (t: number | null) =>
  t === null ? null : t >= 2.5 ? "high" : t >= 1.5 ? "moderate" : t >= 0.5 ? "minor" : null;

export function RelatedNews({ marketId }: { marketId: string }) {
  const [items, setItems] = useState<NewsItem[] | null>(null);
  const [basis, setBasis] = useState<"match" | "country">("match");
  const now = Math.floor(Date.now() / 1000);

  useEffect(() => {
    let ok = true;
    backgroundFetch(`/api/markets/${marketId}/news`, { cache: "no-store" })
      .then((r) =>
        r.ok
          ? (r.json() as Promise<{ items: NewsItem[]; basis: "match" | "country" }>)
          : { items: [], basis: "match" as const },
      )
      .then((j) => {
        if (!ok) return;
        setItems(j.items);
        setBasis(j.basis);
      })
      .catch(() => ok && setItems([]));
    return () => {
      ok = false;
    };
  }, [marketId]);

  return (
    <section
      aria-label="Related news"
      className="flex min-h-0 flex-col rounded-panel border border-hairline bg-ground"
    >
      <div className="flex items-center gap-2 border-b border-hairline px-3 py-2">
        <span className="font-data text-[11px] uppercase tracking-[0.08em] text-content-muted">
          {basis === "match" ? "Related news" : "Latest from the country"}
        </span>
      </div>
      {items === null ? (
        <p className="px-3 py-4 font-data text-[12px] text-content-faint">Loading news…</p>
      ) : items.length === 0 ? (
        <p className="px-3 py-4 font-data text-[12px] text-content-faint">
          No headline of the last three days fits this market.
        </p>
      ) : (
        <ul className="hud-scroll max-h-56 overflow-y-auto">
          {items.map((n) => {
            const lv = level(n.threat);
            return (
              <li key={n.id} className="border-b border-surface-raised last:border-0">
                <a
                  href={n.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex gap-2.5 px-3 py-2 hover:bg-surface"
                >
                  <span
                    aria-hidden
                    className={cn(
                      "mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full",
                      lv === "high"
                        ? "bg-no"
                        : lv === "moderate"
                          ? "bg-signal"
                          : "bg-content-faint",
                    )}
                  />
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="line-clamp-2 text-[13px] leading-[17px] text-content">
                      {n.headline}
                    </span>
                    <span className="font-data text-[11px] text-content-faint">
                      {[n.source, age(n.at, now), lv].filter(Boolean).join(" · ")}
                    </span>
                  </span>
                </a>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
