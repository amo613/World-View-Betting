// The security event (spec 0020, cross child contract 5): one shape for every
// layer, written to the Redis stream `sec:events`.

export type EventKind =
  "limit" | "shield" | "honeypot" | "scanner" | "ban" | "unban" | "ws" | "gate" | "admin";
export type EventLayer = "edge" | "web" | "engine";
export type ProtectionMode = "observe" | "enforce";
export type EventStatus =
  "would_limit" | "limited" | "would_block" | "blocked" | "would_ban" | "banned";

export interface SecurityEvent {
  ts: number;
  ip: string;
  userId?: string;
  kind: EventKind;
  layer: EventLayer;
  mode: ProtectionMode;
  rule: string;
  cls?: string;
  route: string;
  status?: EventStatus;
  detail?: string;
}

/** The mode fields of `protection:mode` (spec 0020 contract 4). */
export type ModeField = "web_limits" | "ws_limits" | "bans";

export const MODE_FIELDS: readonly ModeField[] = ["web_limits", "ws_limits", "bans"];

/** A stored mode value, defaulting to observe (spec 0020 AC-17). */
export const modeOf = (v: string | null | undefined): ProtectionMode =>
  v === "enforce" ? "enforce" : "observe";

/** The Redis stream fields of an event (flat strings, as XADD wants them). */
export function eventFields(e: SecurityEvent): string[] {
  const out: string[] = [];
  for (const [k, v] of Object.entries(e)) if (v !== undefined && v !== null) out.push(k, String(v));
  return out;
}

/** The daily key suffix `YYYYMMDD` in UTC. */
export const dayKey = (ms: number): string =>
  new Date(ms).toISOString().slice(0, 10).replaceAll("-", "");
