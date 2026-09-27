"use client";
// The OSINT part of the map card (spec 0021 AC-10): an event's title and summary in the
// viewer's language, status, disputed badge, camps and up to 5 sources (channel, camp,
// stance, time, link); a raw row says it is not analyzed yet. Plain text only (AC-22).
import { ArrowSquareOut } from "@phosphor-icons/react";
import type { Key } from "@/features/i18n/dict";
import { useT } from "@/features/i18n/useT";
import { StatusBadges } from "./NewsPanel";
import { campLabel } from "./ticker";
import { OSINT_STATUSES, isOneOf, type OsintSource } from "./types";

type Meta = Record<string, string | number | null>;

const list = <T,>(v: unknown): T[] => {
  if (typeof v !== "string") return [];
  try {
    const parsed: unknown = JSON.parse(v);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
};

const when = (ts: number) =>
  new Date(ts * 1000).toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

export function OsintCard({ meta }: { meta: Meta }) {
  const { lang, t } = useT();
  if (meta.kind !== "event")
    return <p className="text-[11px] leading-snug text-content-faint">{t("osint.unanalyzed")}</p>;
  const title = lang === "de" ? meta.titleDe : meta.titleEn;
  const summary = lang === "de" ? meta.summaryDe : meta.summaryEn;
  const camps = list<string>(meta.camps);
  const sources = list<OsintSource>(meta.sources);
  return (
    <div className="flex flex-col gap-1.5">
      {typeof title === "string" && (
        <p className="font-semibold leading-snug text-content">{title}</p>
      )}
      {typeof summary === "string" && <p className="leading-snug text-content-muted">{summary}</p>}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-data text-[11px] text-content-faint">
        {isOneOf(OSINT_STATUSES, meta.status) && (
          <StatusBadges status={meta.status} disputed={meta.disputed === 1} />
        )}
        {camps.length > 0 && <span className="text-signal">{camps.map(campLabel).join(", ")}</span>}
      </div>
      {sources.length > 0 && (
        <div className="flex flex-col gap-0.5">
          <span className="font-data text-[10px] uppercase tracking-[0.08em] text-content-faint">
            {t("osint.sources")}
          </span>
          {sources.map((s) => (
            <a
              key={s.url}
              href={s.url}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-1.5 font-data text-[11px] text-content-muted hover:text-content"
            >
              <ArrowSquareOut size={11} className="shrink-0" />
              <span className="truncate">
                @{s.channel} · {campLabel(s.camp)} · {t(`osint.stance.${s.stance}` as Key)} ·{" "}
                {when(s.postedAt)}
              </span>
            </a>
          ))}
        </div>
      )}
    </div>
  );
}
