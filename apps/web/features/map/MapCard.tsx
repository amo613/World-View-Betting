"use client";
// The map card (spec 0016 click model child, AC-15, AC-15a; UI direction child):
// everything that is not a country opens here, anchored to its point on the map,
// Osiris style: a title row with the layer glyph and a source badge, a two column
// field grid from the layer's ingest keys (card-fields.ts), the layer's extras (a
// camera's live image, a headline's summary, a quote's 24 h sparkline, a track
// toggle for planes and satellites), the linked markets and the create action.
// Keyboard focus lands in the card; Escape closes it.
import { ArrowSquareOut, Plus, Radio, X } from "@phosphor-icons/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Badge, Sparkline } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { CreateMarketFlow } from "@/features/market-create/CreateMarketFlow";
import { eventPreset, type EventPreset } from "@/features/market-create/presets";
import { canCreateMarket, draftFromEvent } from "@/features/market-create/prefill";
import type { MarketDraftSubmission } from "@/features/market-create/types";
import { cardFields, trackKind } from "./card-fields";
import { cameraFromMeta } from "./cameras";
import { CameraView } from "./CameraView";
import type { ClickedFeature } from "./fusion";
import { haversineMeters, type LinkableMarket } from "./linking";
import { layerById } from "./registry";
import { TRAIL_MINUTES } from "./track";
import { ModeBadge } from "@/features/markets/ModeBadge";
import { backgroundFetch } from "@/features/protection/backoff";
import { OsintCard } from "@/features/osint/OsintCard";

export interface MapCardProps {
  feature: ClickedFeature;
  /** The room between the HUD bars (px); a taller card scrolls inside. */
  maxHeight?: number;
  linkedMarkets: LinkableMarket[];
  trackOn: boolean;
  onToggleTrack: (on: boolean) => void;
  onClose: () => void;
  onOpenMarket: (marketId: string) => void;
  onCreateMarket: (submission: MarketDraftSubmission) => void;
  onRadio: (lat: number, lon: number, label: string) => void;
  /** Opens the event template of a resolvable feed (spec 0019 AC-18). */
  onCreateEvent?: (preset: EventPreset) => void;
  /** Watch a 300 km circle around this point (spec 0019 AC-25). */
  onWatchPoint?: (lat: number, lon: number) => void;
}

interface NewsDetail {
  summary: string | null;
  url: string;
}
interface QuotePoint {
  t: number;
  price: string;
}

const ago = (ts: number) => {
  const s = Math.max(0, Math.floor(Date.now() / 1000 - ts));
  if (s < 90) return "just now";
  if (s < 3_600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86_400) return `${Math.floor(s / 3_600)} h ago`;
  return `${Math.floor(s / 86_400)} d ago`;
};

export function MapCard({
  feature,
  maxHeight,
  linkedMarkets,
  trackOn,
  onToggleTrack,
  onClose,
  onOpenMarket,
  onCreateMarket,
  onRadio,
  onCreateEvent,
  onWatchPoint,
}: MapCardProps) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [news, setNews] = useState<NewsDetail | null>(null);
  const [readOpen, setReadOpen] = useState(false);
  const [quotes, setQuotes] = useState<QuotePoint[] | null>(null);

  const config = layerById(feature.layerId);
  const meta = feature.meta ?? {};
  const fields = useMemo(
    () => cardFields(feature.layerId, feature.meta),
    [feature.layerId, feature.meta],
  );
  const preset = useMemo(() => eventPreset(feature), [feature]);
  const draft = useMemo(
    () => (canCreateMarket(feature.layerId) ? draftFromEvent(feature) : null),
    [feature],
  );
  // A news pin arrives without its link (the map list leaves it out); the card loads
  // it with the summary from /api/news/[id] when it opens.
  const url = typeof meta.url === "string" ? meta.url : news?.url || null;
  const source =
    typeof meta.source === "string" ? meta.source : (config?.source.attribution ?? null);
  const track = trackKind(feature.layerId);
  const camera =
    feature.layerId === "cameras"
      ? cameraFromMeta(meta, feature.name, feature.latitude, feature.longitude)
      : undefined;
  const observed =
    feature.observedAt ?? (typeof meta.observed_at === "number" ? meta.observed_at : null);

  // The wheel scrolls a tall card, never zooms the map under it (MapLibre listens on
  // its container, which the popup sits in, so a React handler would come too late).
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const stop = (e: WheelEvent) => e.stopPropagation();
    el.addEventListener("wheel", stop, { passive: true });
    return () => el.removeEventListener("wheel", stop);
  }, []);

  // Focus lands in the card (AC-15a); Escape closes.
  useEffect(() => {
    ref.current?.focus();
  }, [feature]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !createOpen) onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose, createOpen]);

  // A quote pin: the 24 h line from the stored quotes.
  useEffect(() => {
    if (feature.layerId !== "quotes" || typeof meta.symbol !== "string") return;
    let ok = true;
    setQuotes(null);
    backgroundFetch(`/api/quotes/${encodeURIComponent(meta.symbol)}?range=24h`, {
      cache: "no-store",
    })
      .then((r) => (r.ok ? (r.json() as Promise<{ points?: QuotePoint[] }>) : null))
      .then((j) => ok && setQuotes(j?.points ?? []))
      .catch(() => ok && setQuotes([]));
    return () => {
      ok = false;
    };
  }, [feature.layerId, meta.symbol]);

  useEffect(() => {
    setNews(null);
    if (feature.layerId !== "news" || typeof meta._key !== "string") return;
    let ok = true;
    backgroundFetch(`/api/news/${meta._key}`, { cache: "no-store" })
      .then(async (r) => {
        if (!r.ok) throw new Error(`news request failed (${r.status})`);
        return (await r.json()) as { summary?: string | null; url?: string };
      })
      .then((j) => ok && setNews({ summary: j.summary ?? null, url: j.url ?? "" }))
      .catch(() => ok && setNews({ summary: null, url: "" }));
    return () => {
      ok = false;
    };
  }, [feature.layerId, meta._key]);

  const read = () => setReadOpen((open) => !open);

  const summary =
    feature.layerId === "news" && readOpen
      ? news
        ? (news.summary ?? "No summary stored for this headline.")
        : "Loading…"
      : null;
  const quoteValues = (quotes ?? []).map((p) => Number(p.price));
  const quoteUp = typeof meta.change_pct === "number" ? meta.change_pct >= 0 : null;

  return (
    <div
      ref={ref}
      tabIndex={-1}
      role="dialog"
      aria-label={`${config?.label ?? feature.layerId}: ${feature.name}`}
      style={maxHeight ? { maxHeight } : undefined}
      className="flex w-[320px] max-w-[85vw] flex-col gap-2.5 overflow-y-auto overscroll-contain rounded-panel border border-hairline bg-surface px-3 pb-3 font-sans text-[12px] text-content shadow-[0_16px_40px_rgba(0,0,0,0.55),inset_0_0_0_1px_rgba(245,166,35,0.08)] outline-none"
    >
      {/* Header: glyph, layer, age, source badge and close on one line, the name on its
          own line below. It stays in view while a tall card scrolls; a long source (the
          full attribution also sits at the bottom of the map) truncates, never the name. */}
      <div className="sticky top-0 z-10 -mx-3 flex flex-col gap-0.5 border-b border-hairline bg-surface px-3 pb-2 pt-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 flex-1 items-center gap-1.5 whitespace-nowrap font-data text-[10px] uppercase tracking-[0.08em] text-content-faint">
            <span
              className="inline-block h-1.5 w-1.5 shrink-0 rounded-full"
              style={{
                background: config
                  ? `rgba(${config.color.slice(0, 3).join(",")},1)`
                  : "var(--color-text-faint)",
              }}
              aria-hidden
            />
            <span className="min-w-0 truncate">{config?.label ?? feature.layerId}</span>
            {observed && <span className="shrink-0 text-content-faint">· {ago(observed)}</span>}
          </div>
          <div className="flex min-w-0 max-w-[35%] shrink-0 items-center gap-1">
            {source && (
              <Badge kind="source" title={source} className="min-w-0">
                <span className="min-w-0 truncate">{source}</span>
              </Badge>
            )}
            <button
              onClick={onClose}
              aria-label="Close card"
              className="shrink-0 rounded-control p-0.5 text-content-muted hover:bg-surface-raised hover:text-content"
            >
              <X size={14} />
            </button>
          </div>
        </div>
        <p
          className="line-clamp-2 text-[14px] font-semibold leading-snug text-content"
          title={feature.name}
        >
          {feature.name}
        </p>
      </div>

      {camera && <CameraView camera={camera} />}

      {/* The first field is the headline number; the rest sit in tiles below it. */}
      {fields[0] && (
        <div className="flex items-baseline gap-2">
          <span className="font-data text-[28px] font-semibold leading-8 tabular-nums text-content">
            {fields[0].value}
          </span>
          <span className="font-data text-[10px] uppercase tracking-[0.08em] text-content-faint">
            {fields[0].label}
          </span>
        </div>
      )}
      {fields.length > 1 && (
        <dl className="grid grid-cols-3 gap-1.5">
          {fields.slice(1).map((f) => (
            <div
              key={f.key}
              className="min-w-0 rounded-panel border border-hairline bg-ground px-2 py-1.5"
            >
              <dt className="font-data text-[9px] uppercase tracking-[0.08em] text-content-faint">
                {f.label}
              </dt>
              <dd
                className="truncate font-data text-[13px] font-semibold tabular-nums text-content"
                title={f.value}
              >
                {f.value}
              </dd>
            </div>
          ))}
        </dl>
      )}

      {feature.layerId === "osint" && <OsintCard meta={meta} />}

      {feature.layerId === "quotes" && (
        <div className="rounded-panel border border-hairline bg-surface p-2">
          <div className="mb-1 font-data text-[10px] uppercase tracking-[0.08em] text-content-faint">
            24 h
          </div>
          {quotes === null ? (
            <div className="h-10 animate-pulse rounded-panel bg-surface-raised" />
          ) : (
            <Sparkline values={quoteValues} up={quoteUp} />
          )}
        </div>
      )}

      {feature.layerId === "news" && (
        <div className="flex flex-col gap-1">
          <button
            onClick={read}
            className="self-start font-data text-[12px] text-signal hover:underline"
          >
            {readOpen ? "Hide" : "Read"}
          </button>
          {summary && (
            <p className="whitespace-pre-line leading-snug text-content-muted">{summary}</p>
          )}
        </div>
      )}

      {track && (
        <label className="flex items-center gap-2 font-data text-[12px] text-content-muted">
          <input
            type="checkbox"
            checked={trackOn}
            onChange={(e) => onToggleTrack(e.target.checked)}
            className="accent-[var(--color-primary)]"
          />
          {track === "history"
            ? `Track on globe (last ${TRAIL_MINUTES} min)`
            : "Orbit track on globe (next 90 min)"}
        </label>
      )}

      {url && feature.layerId !== "cameras" && (
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          className="flex items-center gap-1.5 font-data text-[12px] text-signal hover:underline"
        >
          <ArrowSquareOut size={12} /> Source
        </a>
      )}

      <div className="flex flex-col gap-1 border-t border-hairline pt-2">
        <p className="font-data text-[10px] uppercase tracking-[0.08em] text-content-faint">
          Linked markets · {linkedMarkets.length}
        </p>
        {linkedMarkets.length === 0 ? (
          <p className="font-data text-[12px] text-content-faint">none yet</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {linkedMarkets.slice(0, 4).map((m) => (
              <li key={m.marketId}>
                <button
                  onClick={() => onOpenMarket(m.marketId)}
                  className="flex w-full items-center gap-2 rounded-control border border-hairline px-2 py-1.5 text-left text-[12px] hover:bg-surface-raised"
                >
                  <ModeBadge mode={m.mode ?? 0} />
                  <span className="min-w-0 flex-1 truncate text-content">
                    {m.title ?? `Market #${m.marketId}`}
                  </span>
                  <span className="shrink-0 font-data text-content-muted">
                    {typeof m.chanceBps === "number"
                      ? `${Math.round(m.chanceBps / 100)}%`
                      : feature.layerId === "quotes"
                        ? "by instrument"
                        : `${Math.round(haversineMeters(feature, m) / 1_000)} km`}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="flex items-center gap-2">
        {draft && (
          <Button
            variant="primary"
            onClick={() => setCreateOpen(true)}
            className="flex-1 justify-center py-1 text-[12px]"
          >
            <Plus size={12} weight="bold" /> Create a market on this
          </Button>
        )}
        {!draft && preset && onCreateEvent && (
          <Button
            variant="primary"
            onClick={() => onCreateEvent(preset)}
            className="flex-1 justify-center py-1 text-[12px]"
          >
            <Plus size={12} weight="bold" /> Create a market on this
          </Button>
        )}
        {onWatchPoint && (
          <button
            onClick={() => onWatchPoint(feature.latitude, feature.longitude)}
            className="rounded-control border border-hairline px-2 py-1 font-data text-[11px] text-content-muted hover:bg-surface-raised hover:text-content"
            title="Alert me about new events within 300 km"
          >
            Watch around here
          </button>
        )}
        <button
          onClick={() => onRadio(feature.latitude, feature.longitude, feature.name)}
          className="rounded-control border border-hairline p-1.5 text-content-muted hover:bg-surface-raised hover:text-content"
          title="Radio near here"
          aria-label="Radio near here"
        >
          <Radio size={14} />
        </button>
      </div>

      {draft && (
        <CreateMarketFlow
          key={`${draft.sourceLayerId}:${draft.sourceEventName}:${draft.latitude}:${draft.longitude}`}
          open={createOpen}
          onOpenChange={setCreateOpen}
          draft={draft}
          onSubmit={(s) => {
            setCreateOpen(false);
            onCreateMarket(s);
          }}
        />
      )}
    </div>
  );
}
