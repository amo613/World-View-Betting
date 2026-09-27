// What an admin may ask of the OSINT channel list (spec 0021 AC-17, AC-21), pure: a
// handle, the channel fields, a filter, a candidate decision, the learned trust, and
// the facts read from a channel's public preview. The admin routes use these and
// nothing else, so nothing reaches the database or t.me unchecked.
import {
  CHANNEL_STATUSES,
  OSINT_CAMPS,
  OSINT_CATEGORIES,
  isOneOf,
  type ChannelStatus,
  type OsintCamp,
  type OsintCategory,
} from "./types";
import type { Parsed } from "./filter";

/** A public channel handle, checked before the server fetches its preview (AC-21). */
export const HANDLE = /^[A-Za-z][A-Za-z0-9_]{3,31}$/;

/** The weight of the prior in the learned trust (engine osint::rules::PRIOR_WEIGHT). */
export const PRIOR_WEIGHT = 10;

/** Learned trust (AC-8): `(prior × 10 + confirmed) / (10 + confirmed + contradicted)`. */
export function learnedTrust(prior: number, confirmed: number, contradicted: number): number {
  return (prior * PRIOR_WEIGHT + confirmed) / (PRIOR_WEIGHT + confirmed + contradicted);
}

/** A channel's post filter (engine osint::rules::Filter), as stored in `filter`. */
export interface ChannelFilter {
  minMagnitude?: number;
  keywordsAny?: string[];
  keywordsNone?: string[];
}

export interface ChannelFields {
  category: OsintCategory;
  camp: OsintCamp;
  bloc: string;
  language: string;
  homeIso: string | null;
  trustPrior: number;
  filter: ChannelFilter | null;
}

const words = (v: unknown): string[] | undefined | Error => {
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v) || v.length > 30 || !v.every((w) => typeof w === "string" && w.trim()))
    return new Error("keywords are a list of up to 30 words");
  return (v as string[]).map((w) => w.trim().slice(0, 60));
};

/** A filter from input: null clears it; an empty object is no filter. */
export function parseFilter(v: unknown): ChannelFilter | null | Error {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v !== "object" || Array.isArray(v)) return new Error("filter is an object");
  const o = v as Record<string, unknown>;
  const out: ChannelFilter = {};
  if (o.minMagnitude !== undefined && o.minMagnitude !== null && o.minMagnitude !== "") {
    const m = Number(o.minMagnitude);
    if (!Number.isFinite(m) || m < 0 || m > 10) return new Error("minMagnitude is 0 to 10");
    out.minMagnitude = m;
  }
  for (const key of ["keywordsAny", "keywordsNone"] as const) {
    const w = words(o[key]);
    if (w instanceof Error) return w;
    if (w?.length) out[key] = w;
  }
  return Object.keys(out).length ? out : null;
}

type FieldKey = keyof ChannelFields;

/** The channel fields present in `b`; `required` makes every one but homeIso and filter
 * mandatory (a new channel). */
export function parseFields(
  b: Record<string, unknown>,
  required: boolean,
): Parsed<Partial<ChannelFields>> {
  const out: Partial<ChannelFields> = {};
  const has = (k: FieldKey) => b[k] !== undefined;
  const need = (k: FieldKey) => required && !has(k);
  if (has("category") || need("category")) {
    if (!isOneOf(OSINT_CATEGORIES, b.category))
      return { ok: false, error: `category must be one of ${OSINT_CATEGORIES.join(", ")}` };
    out.category = b.category;
  }
  if (has("camp") || need("camp")) {
    if (!isOneOf(OSINT_CAMPS, b.camp))
      return { ok: false, error: `camp must be one of ${OSINT_CAMPS.join(", ")}` };
    out.camp = b.camp;
  }
  if (has("bloc") || need("bloc")) {
    const bloc = typeof b.bloc === "string" ? b.bloc.trim() : "";
    if (bloc.length < 2 || bloc.length > 40)
      return { ok: false, error: "bloc is a label of 2 to 40 characters" };
    out.bloc = bloc;
  }
  if (has("language") || need("language")) {
    if (typeof b.language !== "string" || !/^[a-z]{2}$/.test(b.language))
      return { ok: false, error: "language is an ISO 639-1 code" };
    out.language = b.language;
  }
  if (has("homeIso")) {
    if (b.homeIso === null || b.homeIso === "") out.homeIso = null;
    else if (typeof b.homeIso === "string" && /^[A-Za-z]{2}$/.test(b.homeIso))
      out.homeIso = b.homeIso.toUpperCase();
    else return { ok: false, error: "homeIso is an ISO 3166 alpha-2 code or empty" };
  } else if (required) out.homeIso = null;
  if (has("trustPrior") || need("trustPrior")) {
    const t = Number(b.trustPrior);
    if (b.trustPrior === null || b.trustPrior === "" || !Number.isFinite(t) || t < 0 || t > 1)
      return { ok: false, error: "trustPrior is a number from 0 to 1" };
    out.trustPrior = t;
  }
  if (has("filter")) {
    const f = parseFilter(b.filter);
    if (f instanceof Error) return { ok: false, error: f.message };
    out.filter = f;
  } else if (required) out.filter = null;
  return { ok: true, value: out };
}

/** A new channel (POST): a valid handle and every field. */
export function parseNewChannel(
  b: Record<string, unknown>,
): Parsed<ChannelFields & { handle: string }> {
  const handle = typeof b.handle === "string" ? b.handle.trim().replace(/^@/, "") : "";
  if (!HANDLE.test(handle))
    return {
      ok: false,
      error: "handle must be 4 to 32 letters, digits or _ and start with a letter",
    };
  const fields = parseFields(b, true);
  if (!fields.ok) return fields;
  return { ok: true, value: { ...(fields.value as ChannelFields), handle } };
}

/** A channel change (PATCH): any fields and a status; at least one of them. */
export function parseChannelPatch(
  b: Record<string, unknown>,
): Parsed<Partial<ChannelFields> & { status?: ChannelStatus }> {
  const fields = parseFields(b, false);
  if (!fields.ok) return fields;
  const out: Partial<ChannelFields> & { status?: ChannelStatus } = fields.value;
  if (b.status !== undefined) {
    if (!isOneOf(CHANNEL_STATUSES, b.status))
      return { ok: false, error: `status must be one of ${CHANNEL_STATUSES.join(", ")}` };
    out.status = b.status;
  }
  if (Object.keys(out).length === 0) return { ok: false, error: "nothing to change" };
  return { ok: true, value: out };
}

/** The audit action a channel change records: a requested status names itself. */
export function patchAction(
  status: unknown,
):
  "osint_channel_update" | "osint_channel_pause" | "osint_channel_resume" | "osint_channel_remove" {
  if (status === "removed") return "osint_channel_remove";
  if (status === "paused") return "osint_channel_pause";
  return status === "active" ? "osint_channel_resume" : "osint_channel_update";
}

/** A candidate decision (POST): approve with optional overrides, or reject. */
export function parseDecision(
  b: Record<string, unknown>,
): Parsed<{ decision: "approve" | "reject"; fields: Partial<ChannelFields> }> {
  if (b.decision !== "approve" && b.decision !== "reject")
    return { ok: false, error: "decision is approve or reject" };
  const fields = parseFields(b, false);
  if (!fields.ok) return fields;
  return { ok: true, value: { decision: b.decision, fields: fields.value } };
}

/** The fields an approval writes: the admin's overrides over the model's assessment,
 * which must then be complete. */
export function approvedFields(
  assessment: Record<string, unknown> | null,
  overrides: Partial<ChannelFields>,
): Parsed<ChannelFields> {
  const a = assessment ?? {};
  const merged: Record<string, unknown> = {
    category: a.category,
    camp: a.camp,
    bloc: a.bloc,
    language: a.language,
    homeIso: a.homeIso ?? null,
    trustPrior: a.suggestedPrior,
    ...overrides,
  };
  const parsed = parseFields(merged, true);
  return parsed.ok ? { ok: true, value: parsed.value as ChannelFields } : parsed;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" };
const decode = (s: string) => s.replace(/&(amp|lt|gt|quot|#39);/g, (_, e: string) => ENTITIES[e]!);

/** What a channel's public preview (`t.me/s/<handle>`) shows: its posts, title and
 * verified badge (the same markers as the engine's osint::preview). */
export function readPreview(html: string): {
  posts: number;
  title: string | null;
  verified: boolean;
} {
  const posts = html.match(/data-post="/g)?.length ?? 0;
  const raw = /tgme_channel_info_header_title"><span dir="auto">([^<]*)<\/span>/.exec(html)?.[1];
  const title = raw ? decode(raw).trim() || null : null;
  const verified = html.includes('tgme_channel_info_header_labels"><i class="verified-icon"');
  return { posts, title, verified };
}
