"use client";
// In-app headlines (spec 0005 AC-8): the news is read RIGHT HERE — headline,
// source, and age — so a geoblocked external site is never required. The source
// link is a secondary affordance, not the only way to see what happened.
import { ArrowSquareOut } from "@phosphor-icons/react";
import { useEffect, useState } from "react";

export interface NewsItem {
  headline: string;
  source: string | null;
  url: string | null;
  observedAt: number;
  /** webz.io rows carry a sentiment label (spec 0016); shown when present. */
  sentiment?: string | null;
}

function ago(ts: number): string {
  const s = Math.max(0, Math.floor(Date.now() / 1000) - ts);
  if (s < 3_600) return `${Math.max(1, Math.floor(s / 60))}m ago`;
  if (s < 86_400) return `${Math.floor(s / 3_600)}h ago`;
  return `${Math.floor(s / 86_400)}d ago`;
}

/** Presentational: render a set of headlines in-app. */
export function NewsItems({
  items,
  empty = "No recent headlines.",
}: {
  items: NewsItem[];
  empty?: string;
}) {
  if (items.length === 0) return <p className="text-[12px] text-content-faint">{empty}</p>;
  return (
    <ul className="flex flex-col gap-2">
      {items.map((n, i) => (
        <li
          key={`${n.headline}-${i}`}
          className="rounded-control border border-hairline bg-ground p-2"
        >
          <p className="leading-snug text-content">{n.headline}</p>
          <div className="mt-1 flex items-center gap-2 text-[11px] text-content-faint">
            {n.source && <span className="text-signal">{n.source}</span>}
            <span>{ago(n.observedAt)}</span>
            {n.sentiment && (
              <span
                className={
                  n.sentiment === "negative"
                    ? "text-no"
                    : n.sentiment === "positive"
                      ? "text-yes"
                      : "text-content-muted"
                }
              >
                {n.sentiment}
              </span>
            )}
            {n.url && (
              <a
                href={n.url}
                target="_blank"
                rel="noopener noreferrer"
                className="ml-auto inline-flex items-center gap-1 hover:text-content"
                title="Open the original report"
              >
                <ArrowSquareOut size={11} /> source
              </a>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}

/** Fetches `endpoint` (an /api/news query) and renders the headlines in-app. */
export function NewsList({ endpoint, empty }: { endpoint: string; empty?: string }) {
  const [items, setItems] = useState<NewsItem[] | null>(null);
  useEffect(() => {
    let ok = true;
    fetch(endpoint, { cache: "no-store" })
      .then((r) => r.json() as Promise<{ items?: NewsItem[] }>)
      .then((j) => ok && setItems(j.items ?? []))
      .catch(() => ok && setItems([]));
    return () => {
      ok = false;
    };
  }, [endpoint]);
  if (items === null) return <p className="text-[12px] text-content-faint">Loading headlines…</p>;
  return <NewsItems items={items} empty={empty} />;
}
