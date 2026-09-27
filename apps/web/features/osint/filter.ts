// The OSINT event list filter (spec 0021 API surface), pure: the query of
// /api/osint/events and its public twin, and the arguments of the MCP tool, checked
// before any row is read. A bad value is a 400 (or an MCP invalid params error).
import {
  OSINT_CAMPS,
  OSINT_CATEGORIES,
  OSINT_STATUSES,
  isOneOf,
  type OsintCamp,
  type OsintCategory,
  type OsintStatus,
} from "./types";

export interface EventFilter {
  category: OsintCategory | null;
  camp: OsintCamp | null;
  status: OsintStatus | null;
  minScore: number | null;
  minImportance: number | null;
  country: string | null;
  sinceHours: number | null;
  limit: number;
  /** The keyset cursor: events strictly older than this (last post, id). */
  before: { at: string; id: string } | null;
}

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

export const DEFAULT_LIMIT = 50;
export const MAX_LIMIT = 100;

const blank = (v: unknown) => v === undefined || v === null || v === "";

function share(v: unknown, name: string): number | null | Error {
  if (blank(v)) return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 && n <= 1 ? n : new Error(`${name} is a number from 0 to 1`);
}

function whole(v: unknown, min: number, max: number): number | null | "bad" {
  if (blank(v)) return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= min && n <= max ? n : "bad";
}

/** Parse a filter from loose input (URL query values or MCP arguments). */
export function parseEventFilter(input: Record<string, unknown>): Parsed<EventFilter> {
  const oneOf = <T extends string>(key: string, list: readonly T[]): T | null | Error => {
    const v = input[key];
    if (blank(v)) return null;
    return isOneOf(list, v) ? v : new Error(`${key} must be one of ${list.join(", ")}`);
  };
  const category = oneOf("category", OSINT_CATEGORIES);
  const camp = oneOf("camp", OSINT_CAMPS);
  const status = oneOf("status", OSINT_STATUSES);
  const minScore = share(input.minScore, "minScore");
  const minImportance = share(input.minImportance, "minImportance");
  for (const v of [category, camp, status, minScore, minImportance])
    if (v instanceof Error) return { ok: false, error: v.message };
  let country: string | null = null;
  if (!blank(input.country)) {
    if (typeof input.country !== "string" || !/^[A-Za-z]{2}$/.test(input.country))
      return { ok: false, error: "country is an ISO 3166 alpha-2 code" };
    country = input.country.toUpperCase();
  }
  const sinceHours = whole(input.sinceHours, 1, 720);
  if (sinceHours === "bad")
    return { ok: false, error: "sinceHours is a whole number from 1 to 720" };
  const limit = whole(input.limit, 1, MAX_LIMIT);
  if (limit === "bad")
    return { ok: false, error: `limit is a whole number from 1 to ${MAX_LIMIT}` };
  let before: EventFilter["before"] = null;
  if (!blank(input.before)) {
    const m =
      typeof input.before === "string"
        ? /^(\d{1,12}(?:\.\d{1,6})?):(\d{1,20})$/.exec(input.before)
        : null;
    if (!m) return { ok: false, error: "before is <last post epoch>:<id>" };
    before = { at: m[1]!, id: m[2]! };
  }
  return {
    ok: true,
    value: {
      category: category as OsintCategory | null,
      camp: camp as OsintCamp | null,
      status: status as OsintStatus | null,
      minScore: minScore as number | null,
      minImportance: minImportance as number | null,
      country,
      sinceHours,
      limit: limit ?? DEFAULT_LIMIT,
      before,
    },
  };
}
