"use client";
// The News panel (spec 0021 AC-11): two tabs, the headlines (the existing NewsList) and
// the OSINT feed: events by latest activity, filterable by category, camp, status and
// minimum score. A click flies the map to the event and turns the OSINT layer on.
// Everyone sees both tabs. Post text is never rendered as HTML (AC-22).
import { ArrowSquareOut } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { NewsList } from "@/features/map/NewsList";
import { backgroundFetch } from "@/features/protection/backoff";
import type { Key } from "@/features/i18n/dict";
import { useT } from "@/features/i18n/useT";
import { cn } from "@/lib/cn";
import { campLabel } from "./ticker";
import {
  OSINT_CAMPS,
  OSINT_CATEGORIES,
  OSINT_STATUSES,
  type OsintEvent,
  type OsintStatus,
} from "./types";

type Tab = "news" | "osint";

const ago = (ts: number) => {
  const s = Math.max(0, Math.floor(Date.now() / 1000) - ts);
  if (s < 3_600) return `${Math.max(1, Math.floor(s / 60))}m`;
  if (s < 86_400) return `${Math.floor(s / 3_600)}h`;
  return `${Math.floor(s / 86_400)}d`;
};

export const STATUS_TONE: Record<OsintStatus, string> = {
  confirmed: "border-yes/40 text-yes",
  claim: "border-hairline text-content-muted",
  contradicted: "border-no/40 text-no",
};

/** An event's status and disputed badges. */
export function StatusBadges({ status, disputed }: { status: OsintStatus; disputed: boolean }) {
  const { t } = useT();
  return (
    <span className="inline-flex items-center gap-1">
      <span
        className={cn(
          "rounded-control border px-1.5 py-px font-data text-[10px] uppercase tracking-wider",
          STATUS_TONE[status],
        )}
      >
        {t(`osint.status.${status}` as Key)}
      </span>
      {disputed && (
        <span className="rounded-control border border-primary/40 px-1.5 py-px font-data text-[10px] uppercase tracking-wider text-primary">
          {t("osint.disputed")}
        </span>
      )}
    </span>
  );
}

const field =
  "rounded-control border border-hairline bg-ground px-1.5 py-1 text-[12px] text-content";

function OsintFeed({
  onSelect,
  highlight,
}: {
  onSelect: (e: OsintEvent) => void;
  highlight?: string | null;
}) {
  const { lang, t } = useT();
  const [filter, setFilter] = useState({ category: "", camp: "", status: "", minScore: "" });
  const [events, setEvents] = useState<OsintEvent[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState(false);

  const query = (before: string | null) => {
    const p = new URLSearchParams({ limit: "30" });
    for (const [k, v] of Object.entries(filter)) if (v) p.set(k, v);
    if (before) p.set("before", before);
    return `/api/osint/events?${p.toString()}`;
  };
  const load = (before: string | null) =>
    backgroundFetch(query(before), { cache: "no-store" })
      .then((r) =>
        r.ok ? (r.json() as Promise<{ events: OsintEvent[]; next: string | null }>) : null,
      )
      .then((j) => {
        if (!j) throw new Error("unavailable");
        setEvents((cur) => (before && cur ? [...cur, ...j.events] : j.events));
        setNext(j.next);
        setError(false);
      })
      .catch(() => setError(true));

  useEffect(() => {
    setEvents(null);
    void load(null);
    // A new filter starts the list again.
  }, [filter.category, filter.camp, filter.status, filter.minScore]);

  const set = (k: keyof typeof filter) => (e: { target: { value: string } }) =>
    setFilter((f) => ({ ...f, [k]: e.target.value }));

  return (
    <div className="flex flex-col gap-2">
      <div className="grid grid-cols-2 gap-1.5">
        <select
          value={filter.category}
          onChange={set("category")}
          className={field}
          aria-label={t("osint.category")}
        >
          <option value="">{t("osint.allCategories")}</option>
          {OSINT_CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {t(`osint.cat.${c}` as Key)}
            </option>
          ))}
        </select>
        <select
          value={filter.camp}
          onChange={set("camp")}
          className={field}
          aria-label={t("osint.camp")}
        >
          <option value="">{t("osint.allCamps")}</option>
          {OSINT_CAMPS.map((c) => (
            <option key={c} value={c}>
              {campLabel(c)}
            </option>
          ))}
        </select>
        <select
          value={filter.status}
          onChange={set("status")}
          className={field}
          aria-label={t("osint.statusLabel")}
        >
          <option value="">{t("osint.allStatuses")}</option>
          {OSINT_STATUSES.map((s) => (
            <option key={s} value={s}>
              {t(`osint.status.${s}` as Key)}
            </option>
          ))}
        </select>
        <select
          value={filter.minScore}
          onChange={set("minScore")}
          className={field}
          aria-label={t("osint.minScore")}
        >
          <option value="">{t("osint.anyScore")}</option>
          {["0.3", "0.5", "0.7"].map((s) => (
            <option key={s} value={s}>
              {t("osint.scoreAtLeast", { n: s })}
            </option>
          ))}
        </select>
      </div>
      {error && <p className="text-[12px] text-no">{t("osint.unavailable")}</p>}
      {events === null && !error && (
        <p className="text-[12px] text-content-faint">{t("osint.loading")}</p>
      )}
      {events?.length === 0 && <p className="text-[12px] text-content-faint">{t("osint.empty")}</p>}
      <ul className="flex flex-col gap-2">
        {events?.map((e) => (
          <li key={e.id}>
            <div
              className={cn(
                "rounded-control border bg-ground p-2",
                highlight === e.id ? "border-primary" : "border-hairline",
              )}
            >
              <button
                type="button"
                onClick={() => onSelect(e)}
                className="block w-full text-left"
                title={e.lat === null ? undefined : t("osint.showOnMap")}
              >
                <div className="flex items-start justify-between gap-2">
                  <p className="leading-snug text-content">{e.title[lang]}</p>
                  <span className="shrink-0 font-data text-[11px] text-content-faint">
                    {ago(e.lastPostAt)}
                  </span>
                </div>
                <p className="mt-0.5 line-clamp-2 text-[12px] leading-snug text-content-muted">
                  {e.summary[lang]}
                </p>
                <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 font-data text-[11px] text-content-faint">
                  <StatusBadges status={e.status} disputed={e.disputed} />
                  <span>{t("osint.scoreValue", { n: e.score.toFixed(2) })}</span>
                  <span>{t(`osint.cat.${e.category}` as Key)}</span>
                  {e.camps.length > 0 && (
                    <span className="text-signal">{e.camps.map(campLabel).join(", ")}</span>
                  )}
                  <span>{t("osint.channels", { n: e.channelCount })}</span>
                  {(e.place || e.country) && (
                    <span>{[e.place, e.country].filter(Boolean).join(", ")}</span>
                  )}
                </div>
              </button>
              {e.sources.length > 0 && (
                <div className="mt-1 flex flex-wrap gap-x-2 font-data text-[11px]">
                  {e.sources.map((s) => (
                    <a
                      key={s.url}
                      href={s.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-0.5 text-content-muted hover:text-content"
                    >
                      <ArrowSquareOut size={10} />@{s.channel}
                    </a>
                  ))}
                </div>
              )}
            </div>
          </li>
        ))}
      </ul>
      {next && (
        <button
          type="button"
          onClick={() => void load(next)}
          className="self-center rounded-control border border-hairline px-3 py-1 font-data text-[12px] text-content-muted hover:bg-surface-raised hover:text-content"
        >
          {t("osint.more")}
        </button>
      )}
    </div>
  );
}

export function NewsPanel({
  tab,
  onTab,
  onSelectEvent,
  highlight,
}: {
  tab: Tab;
  onTab: (tab: Tab) => void;
  onSelectEvent: (e: OsintEvent) => void;
  highlight?: string | null;
}) {
  const { t } = useT();
  return (
    <div className="flex flex-col gap-3">
      <nav className="flex rounded-control border border-hairline p-0.5" aria-label={t("nav.news")}>
        {(["news", "osint"] as const).map((id) => (
          <button
            key={id}
            type="button"
            onClick={() => onTab(id)}
            aria-pressed={tab === id}
            className={cn(
              "flex-1 rounded-[calc(var(--radius-control)-2px)] px-3 py-1.5 text-[13px] transition-colors",
              tab === id
                ? "bg-surface-raised text-content"
                : "text-content-muted hover:text-content",
            )}
          >
            {t(id === "news" ? "news.tabNews" : "news.tabOsint")}
          </button>
        ))}
      </nav>
      {tab === "news" ? (
        <NewsList endpoint="/api/news?limit=40" empty={t("news.empty")} />
      ) : (
        <OsintFeed onSelect={onSelectEvent} highlight={highlight} />
      )}
    </div>
  );
}
