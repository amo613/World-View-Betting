// The resolution readout (spec 0019 AC-9) as the popup shows it: the engine's
// answer (apps/engine/src/oracle/readout.rs) and the plain lines it turns into.
// Values arrive already scaled to the source's unit. Pure, no I/O.

export type ReadoutRule =
  | { kind: "threshold"; comparator: ">" | ">=" | "<" | "<="; line: number }
  | { kind: "buckets"; buckets: ({ lo: number | null; hi: number | null } | null)[] }
  | {
      kind: "judgment";
      hints: string[] | null;
      window_start: number | null;
      window_end: number | null;
    };

export interface Readout {
  market: string;
  mode: "direct" | "optimistic";
  status: string;
  kind: string | null;
  source: { id: string; name: string | null; url: string | null; fallback: string | null };
  metric: string | null;
  query: string;
  unit: string;
  rule: ReadoutRule;
  tolerance: number | null;
  live: { value: number; observed_at: number; outcome: number | null } | null;
  live_error: string | null;
  resolve_at: number | null;
  grace_secs: number;
  revision: string | null;
  resolved: { value: number | null; at: number; outcome: number } | null;
  void_reason: string | null;
  /** An outside venue's price for a market seeded from it (AC-13); never decides. */
  external: {
    venue: "Polymarket" | "Kalshi";
    url: string | null;
    question: string;
    yes_bps: number;
    volume_24h: number;
  } | null;
  checked_at: number;
}

const COMPARATOR_WORDS: Record<string, string> = {
  ">": "above",
  ">=": "at or above",
  "<": "below",
  "<=": "at or below",
};

/** A value in its unit: "$2,650.12", "18.9 °C", "29.5%", "Kp 5.33", "55 detections". */
export function formatValue(v: number, unit: string): string {
  const n = (digits: number) => v.toLocaleString("en-US", { maximumFractionDigits: digits });
  switch (unit) {
    case "$":
      return `$${v.toLocaleString("en-US", {
        minimumFractionDigits: Math.abs(v) >= 1 ? 2 : 4,
        maximumFractionDigits: Math.abs(v) >= 1 ? 2 : 6,
      })}`;
    case "°C":
      return `${n(1)} °C`;
    case "%":
      return `${n(1)}%`;
    case "Kp":
      return `Kp ${n(2)}`;
    case "EUR/MWh":
      return `${n(2)} EUR/MWh`;
    case "category":
      return v === 0 ? "below hurricane" : `category ${n(0)}`;
    case "":
      return n(4);
    default:
      return `${n(2)} ${unit}`;
  }
}

/** One bucket's range in words: "below 0", "0 or more", "10 to under 50". */
export function bucketText(b: { lo: number | null; hi: number | null }, unit: string): string {
  if (b.lo === null && b.hi === null) return "any value";
  if (b.lo === null) return `below ${formatValue(b.hi ?? 0, unit)}`;
  if (b.hi === null) return `${formatValue(b.lo, unit)} or more`;
  return `${formatValue(b.lo, unit)} to under ${formatValue(b.hi, unit)}`;
}

/** What the rule decides, one line per outcome where it has one. */
export function ruleLines(r: Readout, labels: string[]): string[] {
  const rule = r.rule;
  switch (rule.kind) {
    case "threshold":
      return [
        `${labels[0] ?? "Yes"} if the value is ${COMPARATOR_WORDS[rule.comparator] ?? rule.comparator} ${formatValue(rule.line, r.unit)}, else ${labels[1] ?? "No"}`,
      ];
    case "buckets":
      return rule.buckets.map(
        (b, i) =>
          `${labels[i] ?? `Outcome ${i + 1}`}: ${b ? bucketText(b, r.unit) : "the named case"}`,
      );
    case "judgment": {
      const from = rule.hints?.length ? ` from ${rule.hints.slice(0, 4).join(", ")}` : "";
      return [`An AI judge weighs the published evidence${from}; a dispute goes to the admin`];
    }
  }
}

/** "3 min ago", "2 h ago", "just now". */
export function ago(at: number, now: number): string {
  const s = Math.max(0, now - at);
  if (s < 60) return "just now";
  if (s < 3_600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86_400) return `${Math.floor(s / 3_600)} h ago`;
  return `${Math.floor(s / 86_400)} d ago`;
}

/** The live line: the value now and where it points, or why there is none. */
export function liveLine(r: Readout, labels: string[], now: number): string | null {
  if (r.live) {
    const where =
      r.live.outcome === null ? "" : ` · ${labels[r.live.outcome] ?? "?"} if it resolved now`;
    return `Now ${formatValue(r.live.value, r.unit)} (${ago(r.live.observed_at, now)})${where}`;
  }
  if (r.live_error) return `No live reading: ${r.live_error}`;
  return null;
}

/** The deciding value after resolution. */
export function resolvedLine(
  r: Readout,
  labels: string[],
  day: (t: number) => string,
): string | null {
  if (!r.resolved) return null;
  const value =
    r.resolved.value !== null && r.rule.kind !== "judgment"
      ? `${formatValue(r.resolved.value, r.unit)} `
      : "";
  return `Decided ${value}on ${day(r.resolved.at)}: ${labels[r.resolved.outcome] ?? "?"}`;
}

/** "Polymarket: Yes 42.5% on “Will Lula win…”" (AC-13). */
export function externalLine(r: Readout): string | null {
  const x = r.external;
  if (!x) return null;
  const pct = (x.yes_bps / 100).toLocaleString("en-US", { maximumFractionDigits: 1 });
  const q = x.question.length > 70 ? `${x.question.slice(0, 69)}…` : x.question;
  return `${x.venue}: Yes ${pct}% on “${q}”`;
}

/** "24 h" for the grace window. */
export function graceText(secs: number): string {
  if (secs <= 0) return "none";
  if (secs % 86_400 === 0) return `${secs / 86_400} d`;
  if (secs % 3_600 === 0) return `${secs / 3_600} h`;
  return `${Math.round(secs / 60)} min`;
}
