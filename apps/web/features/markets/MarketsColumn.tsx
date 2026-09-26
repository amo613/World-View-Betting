"use client";
// The markets column on the left of the globe (the UI overhaul): search ("/" jumps
// here), filters for data and optimistic markets, ending soon and mapped ones, the
// market cards, and the one amber action, creating a market.
import { MagnifyingGlass } from "@phosphor-icons/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/cn";
import { useT } from "@/features/i18n/useT";
import type { MarketView } from "@/features/trade/types";
import { MarketCard } from "./MarketCard";
import {
  FILTERS,
  SORTS,
  isTradable,
  listMarkets,
  nearMe,
  type Bounds,
  type ListFilter,
  type ListSort,
} from "./list";

const nowSecs = () => Math.floor(Date.now() / 1000);

export function MarketsColumn({
  markets,
  selectedId,
  onOpen,
  onCreate,
  onFaucet,
  viewers = {},
  bounds = null,
}: {
  markets: MarketView[];
  selectedId: string | null;
  onOpen: (id: string) => void;
  onCreate: () => void;
  onFaucet: () => void;
  /** Live viewers per market id (spec 0019 AC-1). */
  viewers?: Record<string, number>;
  /** The visible map, for "closing within 1 h in view" (spec 0019 AC-10). */
  bounds?: Bounds | null;
}) {
  const { t } = useT();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<ListFilter>("all");
  const [sort, setSort] = useState<ListSort>("busy");
  const [soonInView, setSoonInView] = useState(false);
  // "Near me": the browser's location, asked on the click, kept only in memory.
  const [near, setNear] = useState<{ latitude: number; longitude: number } | null>(null);
  const [nearNote, setNearNote] = useState<string | null>(null);
  const toggleNear = () => {
    if (near) return setNear(null);
    if (!("geolocation" in navigator)) return setNearNote(t("markets.noLocation"));
    navigator.geolocation.getCurrentPosition(
      (p) => {
        setNear({ latitude: p.coords.latitude, longitude: p.coords.longitude });
        setNearNote(null);
      },
      () => setNearNote(t("markets.locationDenied")),
      { maximumAge: 600_000, timeout: 10_000 },
    );
  };
  const [now, setNow] = useState(nowSecs);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const id = setInterval(() => setNow(nowSecs()), 30_000);
    return () => clearInterval(id);
  }, []);
  // "/" focuses the search unless the viewer is typing somewhere else.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.key !== "/" || t?.closest("input, textarea, [contenteditable]")) return;
      e.preventDefault();
      inputRef.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const shown = useMemo(() => {
    const list = listMarkets(markets, query, filter, now, sort, soonInView ? bounds : null);
    return near ? nearMe(list, near) : list;
  }, [markets, query, filter, now, sort, soonInView, bounds, near]);
  const open = useMemo(() => markets.filter((m) => isTradable(m, now)).length, [markets, now]);

  return (
    <section aria-label={t("nav.markets")} className="flex h-full min-h-0 flex-col gap-2.5 p-3.5">
      <div className="flex items-baseline justify-between">
        <h1 className="text-[16px] font-semibold text-content">{t("nav.markets")}</h1>
        <span className="font-data text-[12px] tabular-nums text-content-muted">
          {t("markets.open", { n: open })}
        </span>
      </div>
      <label className="flex h-9 items-center gap-2 rounded-control border border-hairline bg-ground px-2.5 focus-within:border-primary">
        <MagnifyingGlass size={16} className="shrink-0 text-content-muted" aria-hidden />
        <span className="sr-only">{t("markets.search")}</span>
        <input
          ref={inputRef}
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t("markets.placeholder")}
          className="min-w-0 flex-1 bg-transparent text-[13px] text-content outline-none placeholder:text-content-faint"
        />
        <kbd className="rounded-[2px] border border-hairline px-1.5 font-data text-[11px] text-content-faint">
          /
        </kbd>
      </label>
      <div role="group" aria-label={t("markets.filter")} className="flex flex-wrap gap-1.5">
        {FILTERS.map((f) => (
          <button
            key={f.id}
            type="button"
            aria-pressed={filter === f.id}
            onClick={() => setFilter(f.id)}
            className={cn(
              "flex h-7 items-center gap-1.5 rounded-control border px-2.5 text-[12px] transition-colors ease-station",
              filter === f.id
                ? "border-content-muted bg-surface-raised text-content"
                : "border-hairline text-content-muted hover:text-content",
            )}
          >
            {f.id === "data" && <span className="h-2 w-2 rounded-[1px] bg-viz-1" aria-hidden />}
            {f.id === "optimistic" && (
              <span className="h-2 w-2 rounded-[1px] bg-viz-3" aria-hidden />
            )}
            {t(`filter.${f.id}`)}
          </button>
        ))}
        <button
          type="button"
          aria-pressed={near !== null}
          onClick={toggleNear}
          title={t("markets.nearTitle")}
          className={cn(
            "flex h-7 items-center rounded-control border px-2.5 text-[12px] transition-colors ease-station",
            near
              ? "border-primary text-content"
              : "border-hairline text-content-muted hover:text-content",
          )}
        >
          {t("markets.nearMe")}
        </button>
        {filter === "map" && bounds && (
          <button
            type="button"
            aria-pressed={soonInView}
            onClick={() => setSoonInView((s) => !s)}
            className={cn(
              "flex h-7 items-center rounded-control border px-2.5 text-[12px] transition-colors ease-station",
              soonInView
                ? "border-primary text-content"
                : "border-dashed border-hairline text-content-muted hover:text-content",
            )}
          >
            {t("markets.closingInView")}
          </button>
        )}
      </div>

      {nearNote && <p className="font-data text-[11px] text-content-faint">{nearNote}</p>}
      <div role="group" aria-label={t("markets.sortGroup")} className="flex items-center gap-1">
        <span className="mr-1 font-data text-[10px] uppercase tracking-[0.08em] text-content-faint">
          {t("markets.sort")}
        </span>
        {SORTS.map((o) => (
          <button
            key={o.id}
            type="button"
            aria-pressed={sort === o.id}
            onClick={() => setSort(o.id)}
            className={cn(
              "h-6 rounded-[2px] px-2 font-data text-[11px] transition-colors ease-station",
              sort === o.id
                ? "border border-hairline bg-surface-raised text-content"
                : "text-content-muted hover:text-content",
            )}
          >
            {t(`sort.${o.id}`)}
          </button>
        ))}
      </div>

      <div className="hud-scroll -mr-1.5 flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto pr-1.5">
        {shown.length === 0 ? (
          <p className="py-6 text-center font-data text-[12px] text-content-faint">
            {markets.length === 0
              ? t("markets.none")
              : sort === "busy"
                ? t("markets.noMatch")
                : t("markets.noMovers")}
          </p>
        ) : (
          shown.map((m) => (
            <MarketCard
              key={m.marketId}
              market={m}
              now={now}
              selected={m.marketId === selectedId}
              onOpen={onOpen}
              viewers={viewers[m.marketId] ?? 0}
            />
          ))
        )}
      </div>

      <div className="flex gap-2">
        <button
          type="button"
          onClick={onCreate}
          className="h-10 flex-1 rounded-control bg-primary text-[14px] font-semibold text-primary-fg transition ease-station hover:brightness-110"
        >
          {t("markets.create")}
        </button>
        <button
          type="button"
          onClick={onFaucet}
          title={t("markets.faucetTitle")}
          className="h-10 rounded-control border border-hairline px-3 font-data text-[12px] text-content-muted hover:bg-surface-raised hover:text-content"
        >
          {t("markets.faucet")}
        </button>
      </div>
    </section>
  );
}
