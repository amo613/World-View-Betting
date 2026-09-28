// The card system (spec 0016 UI direction child): one family of instruments every
// panel, brief and map card is built from, so no screen is a bare list of
// `key: value` text. Hairline border, raised surface, 2 px radius, label row in
// 11 px uppercase tracked mono, value row in 15 px semibold mono; a `tone` for
// yes, no and signal. Tokens only (design.md); amber never decorative.
import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

export type Tone = "yes" | "no" | "signal" | "muted";

const toneText: Record<Tone, string> = {
  yes: "text-yes",
  no: "text-no",
  signal: "text-signal",
  muted: "text-content-muted",
};

/** A labelled value in a tile. */
export function Card({
  label,
  value,
  hint,
  tone,
  sub,
  className,
  children,
}: {
  label: string;
  value?: ReactNode;
  hint?: string;
  tone?: Tone;
  sub?: ReactNode;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <div
      className={cn("rounded-panel border border-hairline bg-surface-raised p-3", className)}
      title={hint}
    >
      <div className="font-data text-[11px] uppercase tracking-[0.08em] text-content-faint">
        {label}
      </div>
      {value !== undefined && (
        <div
          className={cn(
            "mt-0.5 font-data text-[15px] font-semibold leading-tight",
            tone ? toneText[tone] : "text-content",
          )}
        >
          {value}
        </div>
      )}
      {sub && <div className="mt-0.5 font-data text-[11px] text-content-faint">{sub}</div>}
      {children}
    </div>
  );
}

/** A grid of tiles: two up by default. */
export function StatTiles({
  children,
  cols = 2,
  className,
}: {
  children: ReactNode;
  cols?: 2 | 3 | 4 | 5;
  className?: string;
}) {
  const grid = { 2: "grid-cols-2", 3: "grid-cols-3", 4: "grid-cols-4", 5: "grid-cols-5" }[cols];
  return <dl className={cn("grid gap-2", grid, className)}>{children}</dl>;
}

/** A label left, value right row inside a section. */
export function DataRow({
  label,
  value,
  tone,
  className,
}: {
  label: ReactNode;
  value: ReactNode;
  tone?: Tone;
  className?: string;
}) {
  return (
    <div className={cn("flex items-baseline justify-between gap-3 py-0.5", className)}>
      <dt className="font-data text-[12px] text-content-faint">{label}</dt>
      <dd
        className={cn("font-data text-[13px] tabular-nums", tone ? toneText[tone] : "text-content")}
      >
        {value}
      </dd>
    </div>
  );
}

/** The mono uppercase label row every section starts with, with its freshness at the right. */
export function SectionLabel({ children, right }: { children: ReactNode; right?: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="font-data text-[11px] uppercase tracking-[0.08em] text-content-faint">
        {children}
      </span>
      {right && <span className="font-data text-[11px] text-content-faint">{right}</span>}
    </div>
  );
}

/** A section: label row plus content, on the surface with a hairline. */
export function Section({
  label,
  right,
  children,
  className,
}: {
  label: ReactNode;
  right?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn("rounded-panel border border-hairline bg-surface p-3", className)}>
      <SectionLabel right={right}>{label}</SectionLabel>
      <div className="mt-2">{children}</div>
    </section>
  );
}

/** live, stale, source and plain badges. */
export function Badge({
  kind = "plain",
  children,
  className,
  title,
}: {
  kind?: "live" | "stale" | "source" | "plain" | "yes" | "no";
  children: ReactNode;
  className?: string;
  /** The full text on hover, for a badge that truncates. */
  title?: string;
}) {
  const styles: Record<string, string> = {
    live: "border-signal/50 text-signal",
    stale: "border-no/50 text-no",
    source: "border-hairline text-content-muted",
    plain: "border-hairline text-content-faint",
    yes: "border-yes/50 text-yes",
    no: "border-no/50 text-no",
  };
  return (
    <span
      title={title}
      className={cn(
        "inline-flex items-center gap-1 rounded-control border px-1.5 py-px font-data text-[10px] uppercase tracking-wider",
        styles[kind],
        className,
      )}
    >
      {children}
    </span>
  );
}

/** The instability gauge: an arc from 0 to 100 with the score and the trend arrow. */
export function Gauge({
  score,
  trend,
  size = 104,
  label = "Index",
}: {
  score: number | null;
  trend?: "rising" | "falling" | "steady" | null;
  size?: number;
  label?: string;
}) {
  const r = 44;
  const c = Math.PI * r; // half circle
  const pct = score === null ? 0 : Math.max(0, Math.min(100, score)) / 100;
  const color =
    score === null
      ? "var(--color-text-faint)"
      : score >= 66
        ? "var(--color-no)"
        : score >= 33
          ? "var(--color-signal)"
          : "var(--color-yes)";
  const arrow =
    trend === "rising" ? "↑" : trend === "falling" ? "↓" : trend === "steady" ? "→" : "";
  return (
    <div className="flex flex-col items-center" style={{ width: size }}>
      <svg
        viewBox="0 0 120 70"
        width={size}
        height={size * 0.58}
        role="img"
        aria-label={`${label} ${score ?? "n/a"}`}
      >
        <path
          d="M 16 64 A 44 44 0 0 1 104 64"
          fill="none"
          stroke="var(--color-border)"
          strokeWidth="8"
          strokeLinecap="round"
        />
        <path
          d="M 16 64 A 44 44 0 0 1 104 64"
          fill="none"
          stroke={color}
          strokeWidth="8"
          strokeLinecap="round"
          strokeDasharray={`${c * pct} ${c}`}
        />
        <text
          x="60"
          y="58"
          textAnchor="middle"
          fontFamily="var(--font-plex-mono), monospace"
          fontSize="24"
          fontWeight="600"
          fill={color}
        >
          {score === null ? "n/a" : Math.round(score)}
        </text>
      </svg>
      <div className="-mt-1 font-data text-[11px] uppercase tracking-[0.08em] text-content-faint">
        {label} {arrow && <span style={{ color }}>{arrow}</span>}
      </div>
    </div>
  );
}

/** A horizontal score bar (0..100) with the value at the right. */
export function ScoreBar({ label, value }: { label: string; value: number | null }) {
  const v = value === null ? null : Math.max(0, Math.min(100, value));
  const bar = v === null ? "" : v >= 66 ? "bg-no" : v >= 33 ? "bg-signal" : "bg-yes";
  const text =
    v === null ? "text-content-faint" : v >= 66 ? "text-no" : v >= 33 ? "text-signal" : "text-yes";
  return (
    <div className="flex items-center gap-2">
      <span className="w-24 shrink-0 font-data text-[12px] text-content-muted">{label}</span>
      <span className="h-1.5 flex-1 overflow-hidden rounded-[1px] bg-ground">
        <span
          className={cn("block h-full transition-[width] ease-station", bar)}
          style={{ width: `${v ?? 0}%` }}
        />
      </span>
      <span className={cn("w-8 text-right font-data text-[12px] tabular-nums", text)}>
        {v === null ? "—" : Math.round(v)}
      </span>
    </div>
  );
}

/** A token colored series line; `up` picks yes, otherwise no; null draws the muted line. */
export function Sparkline({
  values,
  up,
  height = 40,
  className,
}: {
  values: number[];
  up?: boolean | null;
  height?: number;
  className?: string;
}) {
  const clean = values.filter((v) => Number.isFinite(v));
  if (clean.length < 2)
    return (
      <div className={cn("font-data text-[11px] text-content-faint", className)}>
        not enough points
      </div>
    );
  const min = Math.min(...clean);
  const max = Math.max(...clean);
  const span = max - min || 1;
  const w = 240;
  const d = clean
    .map(
      (v, i) =>
        `${((i / (clean.length - 1)) * w).toFixed(1)},${(height - 2 - ((v - min) / span) * (height - 4)).toFixed(1)}`,
    )
    .join(" ");
  const stroke =
    up === null || up === undefined
      ? "var(--color-text-muted)"
      : up
        ? "var(--color-yes)"
        : "var(--color-no)";
  return (
    <svg
      viewBox={`0 0 ${w} ${height}`}
      className={cn("w-full", className)}
      style={{ height }}
      preserveAspectRatio="none"
      role="img"
      aria-label="series"
    >
      <polyline
        points={d}
        fill="none"
        stroke={stroke}
        strokeWidth="1.5"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}

/** A stacked odds bar for 2..8 outcomes (bps per outcome). */
export function OddsBar({
  pricesBps,
  classes,
  height = "h-1.5",
}: {
  pricesBps: number[];
  classes: (i: number) => string;
  height?: string;
}) {
  return (
    <div className={cn("flex w-full overflow-hidden rounded-[1px] bg-ground", height)}>
      {pricesBps.map((p, i) => (
        <div key={i} className={classes(i)} style={{ width: `${Math.max(0, p) / 100}%` }} />
      ))}
    </div>
  );
}

/** A loading skeleton block (design.md: skeletons for data, never spinners). */
export function Skeleton({ className }: { className?: string }) {
  return (
    <div className={cn("animate-pulse rounded-panel bg-surface-raised", className)} aria-hidden />
  );
}

/** The empty state kit: a quiet line, never a raw error string. */
export function Empty({ children = "no data yet" }: { children?: ReactNode }) {
  return <p className="font-data text-[12px] text-content-faint">{children}</p>;
}
