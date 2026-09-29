// The route wrapper (spec 0020, the rate limiting standard): every API handler is
// exported as `protect(class, handler)`. It resolves the client and the signed in
// user, refuses banned addresses, runs the class's rules in the shared limiter,
// records breaches, and in enforce mode answers the 429 contract.
import { NextResponse } from "next/server";
import {
  EXTRA_RULES,
  NO_AGENT_RULE,
  WINDOW_SECS,
  classRules,
  ipKey,
  isPrivateAddress,
  windowStart,
  type Decision,
  type ExtraRule,
  type ProtectionClass,
  type Rule,
} from "@gev/domain/protection";
import { getViewer, viewerWallet } from "@/lib/auth";
import { clientIp } from "./client-ip";
import { standing } from "./bans";
import { record } from "./events";
import { hit } from "./limiter";
import { modes } from "./modes";
import { MAP_LAYER_COUNT } from "./map-count";

type Handler<R extends Request, C> = (req: R, ctx: C) => Promise<Response> | Response;

export interface ProtectOptions {
  extra?: ExtraRule[];
}

const json = (body: unknown, status: number, headers: Record<string, string> = {}) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store", ...headers } });

interface Check {
  key: string;
  limit: number;
  subject: string;
  rule: Rule;
}

/** The limiter checks of one request: per user when signed in (plus the IP
 * backstop), per IP for a visitor. */
export function checksFor(rules: Rule[], ip: string, userId: string | null): Check[] {
  const out: Check[] = [];
  for (const rule of rules) {
    if (userId && rule.perUser !== null)
      out.push({
        key: `rl:${rule.name}:u:${userId}`,
        limit: rule.perUser,
        subject: `u:${userId}`,
        rule,
      });
    const perIp = userId ? rule.backstopIp : rule.perVisitorIp;
    if (perIp !== null)
      out.push({ key: `rl:${rule.name}:ip:${ip}`, limit: perIp, subject: `ip:${ip}`, rule });
  }
  return out;
}

/** The rules one request runs: its class, the route's extra rules, and for a request
 * without a User-Agent the public API numbers on top (spec 0020: a request that fits
 * two classes takes the stricter one). On top, never instead: replacing the class
 * would let a client drop the header to trade 20 money calls per user for 60 per IP. */
export function rulesFor(cls: ProtectionClass, extra: ExtraRule[], hasAgent: boolean): Rule[] {
  const rules = [...classRules(cls, MAP_LAYER_COUNT), ...extra.map((x) => EXTRA_RULES[x])];
  return hasAgent ? rules : [...rules, NO_AGENT_RULE];
}

const rateHeaders = (limit: number, d: Decision): Record<string, string> => ({
  "RateLimit-Limit": String(limit),
  "RateLimit-Remaining": String(d.remaining),
  "RateLimit-Reset": String(d.retryAfter || WINDOW_SECS),
});

export function protect<R extends Request, C>(
  cls: ProtectionClass,
  handler: Handler<R, C>,
  opts: ProtectOptions = {},
): Handler<R, C> {
  return async (req: R, ctx: C) => {
    if (cls === "health") return handler(req, ctx);
    const raw = clientIp(req.headers);
    const ip = ipKey(raw) ?? "unknown";
    const privateAddr = isPrivateAddress(raw);
    const route = new URL(req.url).pathname;
    const now = Date.now();

    const [viewer, st, m] = await Promise.all([
      getViewer(req),
      privateAddr ? Promise.resolve({ bannedUntil: null, allowlisted: true }) : standing(ip, now),
      modes(now),
    ]);
    if (st.bannedUntil !== null) return json({ error: "banned", until: st.bannedUntil }, 403);

    const userId = viewer?.userId ?? null;
    const adminWallet = process.env.SOLANA_ADMIN_PUBKEY;
    const isAdmin = !!viewer && !!adminWallet && viewerWallet(viewer)?.address === adminWallet;
    if (privateAddr || st.allowlisted || isAdmin) return handler(req, ctx);

    const checks = checksFor(
      rulesFor(cls, opts.extra ?? [], !!req.headers.get("user-agent")),
      ip,
      userId,
    );
    let tightest: { limit: number; d: Decision } | null = null;
    for (const c of checks) {
      const d = await hit(c.key, c.limit, now);
      if (!tightest || d.remaining < tightest.d.remaining) tightest = { limit: c.limit, d };
      if (d.allowed) continue;
      const enforce = m.web_limits === "enforce";
      await record(
        {
          ts: now,
          ip,
          userId: userId ?? undefined,
          kind: "limit",
          layer: "web",
          mode: m.web_limits,
          rule: c.rule.name,
          cls,
          route,
          status: enforce ? "limited" : "would_limit",
        },
        c.subject,
        windowStart(now, WINDOW_SECS) + WINDOW_SECS * 1000,
      );
      if (enforce)
        return json({ error: "rate_limited", retryAfter: d.retryAfter }, 429, {
          "Retry-After": String(d.retryAfter),
          ...rateHeaders(c.limit, d),
        });
    }

    const res = await handler(req, ctx);
    if (tightest)
      try {
        for (const [k, v] of Object.entries(rateHeaders(tightest.limit, tightest.d)))
          res.headers.set(k, v);
      } catch {
        // An immutable response (a redirect) keeps its headers.
      }
    return res;
  };
}
