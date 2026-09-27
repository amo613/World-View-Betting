// The rate limit classes and their numbers (spec 0020, rate limiting child): every
// API route names one class in `protect()`; each class holds the rules it runs.
// Starting values; the calibration run confirms or raises them before enforce.
import { mapBudget } from "./budget";

export type ProtectionClass =
  | "public_read"
  | "map"
  | "public_api"
  | "money"
  | "social"
  | "proxy_rpc"
  | "proxy_geocode"
  | "proxy_radio"
  | "admin"
  | "health";

/** One limit rule over a 60 s sliding window. `perUser` counts a signed in user;
 * `perVisitorIp` counts an anonymous request's address; `backstopIp` counts the
 * address of a signed in request too (null: no such check). */
export interface Rule {
  name: string;
  perUser: number | null;
  perVisitorIp: number | null;
  backstopIp: number | null;
}

export const WINDOW_SECS = 60;

/** The rules of every class; the map class needs the registry's layer count. */
export function classRules(cls: ProtectionClass, mapLayerCount: number): Rule[] {
  switch (cls) {
    case "public_read":
      return [{ name: cls, perUser: 240, perVisitorIp: 240, backstopIp: 480 }];
    case "map": {
      const b = mapBudget(mapLayerCount);
      return [{ name: cls, perUser: b, perVisitorIp: b, backstopIp: b }];
    }
    case "public_api":
      return [{ name: cls, perUser: null, perVisitorIp: 60, backstopIp: 60 }];
    case "money":
      return [{ name: cls, perUser: 20, perVisitorIp: 60, backstopIp: 60 }];
    case "social":
      return [{ name: cls, perUser: 30, perVisitorIp: 60, backstopIp: 60 }];
    case "proxy_rpc":
      return [{ name: cls, perUser: 120, perVisitorIp: 120, backstopIp: 120 }];
    case "proxy_geocode":
      return [{ name: cls, perUser: 20, perVisitorIp: 20, backstopIp: 20 }];
    case "proxy_radio":
      return [{ name: cls, perUser: 60, perVisitorIp: 60, backstopIp: 60 }];
    case "admin":
      return [{ name: cls, perUser: 60, perVisitorIp: 60, backstopIp: 60 }];
    case "health":
      return [];
  }
}

/** Extra rules a route can add on top of its class. */
export const EXTRA_RULES = {
  /** Chat posts keep their old limit of 10 per minute per user (spec 0013 AC-9). */
  chat_post: { name: "chat_post", perUser: 10, perVisitorIp: null, backstopIp: null },
} as const satisfies Record<string, Rule>;

export type ExtraRule = keyof typeof EXTRA_RULES;

/** A request without any User-Agent uses the public API numbers on every route
 * (the shield's `no_agent` tag). */
export const NO_AGENT_RULE: Rule = {
  name: "no_agent",
  perUser: null,
  perVisitorIp: 60,
  backstopIp: 60,
};

/** The classes whose Redis outage behavior is the in memory fallback (all of them,
 * spec 0020 AC-16); kept as data so a later change is one line. */
export const FALLBACK_TO_MEMORY: readonly ProtectionClass[] = [
  "public_read",
  "map",
  "public_api",
  "money",
  "social",
  "proxy_rpc",
  "proxy_geocode",
  "proxy_radio",
  "admin",
];
