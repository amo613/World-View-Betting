// The ticker's OSINT share (spec 0021 AC-12), pure: confirmed events go in after every
// 3 headlines, at most 5 per loop, labelled OSINT with their camps.
import type { OsintEvent } from "./types";

export const OSINT_EVERY = 3;
export const OSINT_PER_LOOP = 5;
/** The ticker's OSINT read (spec 0021 value sourcing). */
export const TICKER_QUERY =
  "/api/osint/events?status=confirmed&minImportance=0.5&sinceHours=24&limit=20";

export const campLabel = (camp: string) => camp.replace(/_/g, " ");

/** One ticker line for a confirmed event, in the viewer's language. */
export function osintLine(e: OsintEvent, lang: "en" | "de"): string {
  const camps = e.camps.map(campLabel).join(", ");
  return `OSINT${camps ? ` (${camps})` : ""} · ${e.title[lang]}`;
}

/** Headlines with one OSINT line after every 3, at most 5 OSINT lines. */
export function interleave(headlines: string[], osint: string[]): string[] {
  const extra = osint.slice(0, OSINT_PER_LOOP);
  const out: string[] = [];
  headlines.forEach((h, i) => {
    out.push(h);
    if ((i + 1) % OSINT_EVERY === 0 && extra.length) out.push(extra.shift()!);
  });
  return out;
}
