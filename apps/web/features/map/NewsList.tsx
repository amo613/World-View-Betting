"use client";
// In-app headlines (spec 0005 AC-8): the news is read RIGHT HERE — headline,
// source, and age — so a geoblocked external site is never required. The source
// link is a secondary affordance, not the only way to see what happened.
import { ArrowSquareOut } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { useT } from "@/features/i18n/useT";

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

/** Fetches `endpoint` (an /api/news query) and renders the headlines in-app; when the
 * route returns `next` (the world feed), a button loads the next older page. */
export function NewsList({ endpoint, empty }: { endpoint: string; empty?: string }) {
  const { t } = useT();
  const [items, setItems] = useState<NewsItem[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);

  const page = (before: string | null) => {
    const url = new URL(endpoint, window.location.origin);
    if (before) url.searchParams.set("before", before);
    return fetch(`${url.pathname}${url.search}`, { cache: "no-store" }).then(
      (r) => r.json() as Promise<{ items?: NewsItem[]; next?: string | null }>,
    );
  };

  useEffect(() => {
    let ok = true;
    setItems(null);
    page(null)
      .then((j) => {
        if (!ok) return;
        setItems(j.items ?? []);
        setNext(j.next ?? null);
      })
      .catch(() => ok && setItems([]));
    return () => {
      ok = false;
    };
    // Only a new endpoint starts the list again.
  }, [endpoint]);

  const more = () => {
    if (!next) return;
    setLoadingMore(true);
    page(next)
      .then((j) => {
        setItems((cur) => [...(cur ?? []), ...(j.items ?? [])]);
        setNext(j.next ?? null);
      })
      .catch(() => setNext(null))
      .finally(() => setLoadingMore(false));
  };

  if (items === null) return <p className="text-[12px] text-content-faint">{t("news.loading")}</p>;
  return (
    <div className="flex flex-col gap-2">
      <NewsItems items={items} empty={empty} />
      {next && (
        <button
          type="button"
          onClick={more}
          disabled={loadingMore}
          className="self-center rounded-control border border-hairline px-3 py-1 font-data text-[12px] text-content-muted hover:bg-surface-raised hover:text-content disabled:opacity-50"
        >
          {loadingMore ? t("news.loading") : t("news.more")}
        </button>
      )}
    </div>
  );
}
