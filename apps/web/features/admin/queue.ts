// Pure queue and market-browser filter/paginate helpers (spec 0015 AC-3,
// AC-4). Kept free of SQL so the filtering rules are unit tested directly;
// `db.ts` does the equivalent `WHERE` in Postgres for a real query, this is
// what the client-side (or a cache) filters against for the same result.
import type { AdminMarketRow, MarketStatus, ReportStatus } from "./types";

export interface MarketFilter {
  status?: MarketStatus;
  source?: "ai" | "community";
  q?: string;
}

export function filterMarkets(
  markets: readonly AdminMarketRow[],
  filter: MarketFilter,
): AdminMarketRow[] {
  const q = filter.q?.trim().toLowerCase();
  return markets.filter((m) => {
    if (filter.status && m.status !== filter.status) return false;
    if (filter.source && m.source !== filter.source) return false;
    if (q && !m.question.toLowerCase().includes(q)) return false;
    return true;
  });
}

export function filterByStatus<T extends { status: ReportStatus }>(
  rows: readonly T[],
  status?: ReportStatus,
): T[] {
  return status ? rows.filter((r) => r.status === status) : [...rows];
}

/** Cursor pagination by a monotonically increasing string id (bigints as
 * strings compare correctly by length-then-lexicographic, mirroring the
 * `ORDER BY id DESC` a real query would use). */
export function paginateByCursor<T extends { id: string }>(
  rows: readonly T[],
  cursor: string | null,
  pageSize: number,
): { page: T[]; nextCursor: string | null } {
  const startIndex = cursor ? rows.findIndex((r) => r.id === cursor) + 1 : 0;
  const page = rows.slice(startIndex, startIndex + pageSize);
  const nextCursor =
    startIndex + pageSize < rows.length ? (page[page.length - 1]?.id ?? null) : null;
  return { page, nextCursor };
}
