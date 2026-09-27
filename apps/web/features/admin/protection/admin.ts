// The admin Protection tab's server side (spec 0020 AC-12): read the modes, bans,
// allowlist, top addresses, daily counts and latest events from Redis, and change
// modes, bans and the allowlist. Every change is itself a security event.
import {
  MODE_FIELDS,
  dayKey,
  eventFields,
  ipKey,
  isPrivateAddress,
  modeOf,
  type ModeField,
  type ProtectionMode,
  type SecurityEvent,
} from "@gev/domain/protection";
import { readyRedis } from "@/lib/redis";

export interface BanView {
  ip: string;
  reason: string;
  level: number;
  source: string;
  start: number;
  end: number;
  by: string;
}

export interface ProtectionOverview {
  modes: Record<ModeField, ProtectionMode>;
  edge: { edgeMode: string; ruleEngine: string } | null;
  bans: BanView[];
  allowlist: string[];
  top: { ip: string; hits: number }[];
  counts: { rule: string; cls: string; status: string; count: number }[];
  events: (SecurityEvent & { id: string })[];
  redis: boolean;
}

/** An address or IPv6 /64 as the admin typed it, as its key; null when invalid or private. */
export function adminIpKey(raw: string): string | null {
  const s = raw.trim().replace(/\/64$/, "");
  if (isPrivateAddress(s)) return null;
  return ipKey(s);
}

async function edgeModes(): Promise<ProtectionOverview["edge"]> {
  const url = process.env.EDGE_INTERNAL_URL;
  if (!url) return null;
  try {
    const r = await fetch(`${url.replace(/\/$/, "")}/healthz/deep`, {
      signal: AbortSignal.timeout(1_000),
    });
    if (!r.ok) return null;
    const j = (await r.json()) as { edge_mode?: string; modsec_rule_engine?: string };
    return { edgeMode: j.edge_mode ?? "?", ruleEngine: j.modsec_rule_engine ?? "?" };
  } catch {
    return null;
  }
}

const num = (v: string | undefined) => Number(v ?? 0) || 0;

export async function overview(
  filter: { day?: string; kind?: string; layer?: string; mode?: string },
  nowMs = Date.now(),
): Promise<ProtectionOverview> {
  const day = filter.day && /^\d{8}$/.test(filter.day) ? filter.day : dayKey(nowMs);
  const edge = await edgeModes();
  const r = await readyRedis();
  const empty: ProtectionOverview = {
    modes: Object.fromEntries(MODE_FIELDS.map((f) => [f, "observe"])) as Record<
      ModeField,
      ProtectionMode
    >,
    edge,
    bans: [],
    allowlist: [],
    top: [],
    counts: [],
    events: [],
    redis: false,
  };
  if (!r) return empty;
  const nowS = Math.floor(nowMs / 1000);
  await r.zremrangebyscore("bans", "-inf", nowS);
  const [modes, banIps, allow, top, counts, stream] = await Promise.all([
    r.hgetall("protection:mode"),
    r.zrangebyscore("bans", nowS, "+inf"),
    r.smembers("protection:allow"),
    r.zrevrange(`sec:top:${day}`, 0, 19, "WITHSCORES"),
    r.hgetall(`sec:count:${day}`),
    r.xrevrange("sec:events", "+", "-", "COUNT", 1000),
  ]);
  const bans: BanView[] = [];
  for (const ip of banIps) {
    const h = await r.hgetall(`ban:ip:${ip}`);
    if (!h.end) continue;
    bans.push({
      ip,
      reason: h.reason ?? "",
      level: num(h.level),
      source: h.source ?? "",
      start: num(h.start),
      end: num(h.end),
      by: h.by ?? "",
    });
  }
  const events: ProtectionOverview["events"] = [];
  for (const [id, fields] of stream) {
    const e: Record<string, string> = {};
    for (let i = 0; i + 1 < fields.length; i += 2) e[fields[i]!] = fields[i + 1]!;
    if (filter.kind && e.kind !== filter.kind) continue;
    if (filter.layer && e.layer !== filter.layer) continue;
    if (filter.mode && e.mode !== filter.mode) continue;
    events.push({ ...(e as unknown as SecurityEvent), ts: num(e.ts), id });
    if (events.length >= 200) break;
  }
  const topList: ProtectionOverview["top"] = [];
  for (let i = 0; i + 1 < top.length; i += 2) topList.push({ ip: top[i]!, hits: num(top[i + 1]) });
  return {
    modes: Object.fromEntries(MODE_FIELDS.map((f) => [f, modeOf(modes[f])])) as Record<
      ModeField,
      ProtectionMode
    >,
    edge,
    bans: bans.sort((a, b) => b.end - a.end),
    allowlist: allow.sort(),
    top: topList,
    counts: Object.entries(counts)
      .map(([k, v]) => {
        const [rule = "", cls = "", status = ""] = k.split("|");
        return { rule, cls, status, count: num(v) };
      })
      .sort((a, b) => b.count - a.count),
    events,
    redis: true,
  };
}

async function audit(e: Omit<SecurityEvent, "ts" | "layer" | "mode">, nowMs: number) {
  const r = await readyRedis();
  if (!r) return;
  const ev: SecurityEvent = { ...e, ts: nowMs, layer: "web", mode: "enforce" };
  await r.xadd("sec:events", "MAXLEN", "~", "10000", "*", ...eventFields(ev));
}

export class ProtectionAdminError extends Error {}

async function redisOrThrow() {
  const r = await readyRedis();
  if (!r) throw new ProtectionAdminError("Redis is unavailable");
  return r;
}

export async function setMode(
  field: ModeField,
  mode: ProtectionMode,
  by: string,
  nowMs = Date.now(),
) {
  const r = await redisOrThrow();
  await r.hset("protection:mode", field, mode);
  await audit(
    {
      ip: "-",
      userId: by,
      kind: "admin",
      rule: `mode:${field}`,
      route: "/api/admin/protection/mode",
      detail: mode,
    },
    nowMs,
  );
}

/** A manual ban (always written, whatever the mode, AC-10). */
export async function ban(
  raw: string,
  hours: number,
  reason: string,
  by: string,
  nowMs = Date.now(),
) {
  const key = adminIpKey(raw);
  if (!key) throw new ProtectionAdminError("not a public IP address");
  if (!Number.isInteger(hours) || hours < 1 || hours > 720)
    throw new ProtectionAdminError("hours must be 1 to 720");
  const r = await redisOrThrow();
  const start = Math.floor(nowMs / 1000);
  const end = start + hours * 3600;
  await r
    .multi()
    .hset(`ban:ip:${key}`, {
      reason: reason.slice(0, 200),
      level: hours > 1 ? 2 : 1,
      source: "admin",
      start,
      end,
      by,
    })
    .expireat(`ban:ip:${key}`, end)
    .zadd("bans", end, key)
    .incr(`offenses:${key}`)
    .expire(`offenses:${key}`, 30 * 86_400)
    .exec();
  await audit(
    {
      ip: key,
      userId: by,
      kind: "ban",
      rule: "admin",
      route: "/api/admin/protection/bans",
      status: "banned",
      detail: reason.slice(0, 200),
    },
    nowMs,
  );
  return { ip: key, end };
}

export async function unban(raw: string, by: string, nowMs = Date.now()) {
  const key = adminIpKey(raw);
  if (!key) throw new ProtectionAdminError("not a public IP address");
  const r = await redisOrThrow();
  await r.multi().del(`ban:ip:${key}`).zrem("bans", key).exec();
  await audit(
    { ip: key, userId: by, kind: "unban", rule: "admin", route: "/api/admin/protection/bans" },
    nowMs,
  );
  return { ip: key };
}

export async function setAllowed(raw: string, allowed: boolean, by: string, nowMs = Date.now()) {
  const key = adminIpKey(raw);
  if (!key) throw new ProtectionAdminError("not a public IP address");
  const r = await redisOrThrow();
  if (allowed) await r.sadd("protection:allow", key);
  else await r.srem("protection:allow", key);
  await audit(
    {
      ip: key,
      userId: by,
      kind: "admin",
      rule: allowed ? "allow" : "disallow",
      route: "/api/admin/protection/allow",
    },
    nowMs,
  );
  return { ip: key };
}
