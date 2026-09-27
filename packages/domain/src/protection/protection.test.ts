import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  MemoryWindows,
  SLIDING_WINDOW_LUA,
  classRules,
  dayKey,
  decide,
  eventFields,
  ipKey,
  isPrivateAddress,
  mapBudget,
  modeOf,
  windowStart,
} from "./index";

describe("the sliding window script (spec 0020 AC-13)", () => {
  it("is byte identical to the file the engine compiles in", () => {
    const file = readFileSync(
      fileURLToPath(new URL("./sliding-window.lua", import.meta.url)),
      "utf8",
    );
    expect(SLIDING_WINDOW_LUA).toBe(file);
  });
});

describe("the sliding window math (spec 0020 AC-13)", () => {
  const W = 60;
  const t0 = 1_800_000_000_000; // a window start: divisible by 60,000
  it("allows up to the limit in one window and counts down", () => {
    expect(windowStart(t0 + 59_999, W)).toBe(t0);
    expect(windowStart(t0 + 60_000, W)).toBe(t0 + 60_000);
    expect(decide({ cur: 0, prev: 0 }, t0, 10, W)).toEqual({
      allowed: true,
      remaining: 9,
      retryAfter: 0,
    });
    expect(decide({ cur: 9, prev: 0 }, t0 + 1_000, 10, W)).toEqual({
      allowed: true,
      remaining: 0,
      retryAfter: 0,
    });
    // Full: wait until the window ends.
    expect(decide({ cur: 10, prev: 0 }, t0 + 15_000, 10, W)).toEqual({
      allowed: false,
      remaining: 0,
      retryAfter: 45,
    });
  });

  it("weights the previous window by its overlap, so the boundary allows no double burst", () => {
    // 10 in the previous window, 0 now, a quarter into this one: 7.5 still count.
    expect(decide({ cur: 0, prev: 10 }, t0 + 15_000, 10, W).allowed).toBe(true);
    expect(decide({ cur: 1, prev: 10 }, t0 + 15_000, 10, W)).toEqual({
      allowed: true,
      remaining: 0,
      retryAfter: 0,
    });
    // 2 now plus 7.5 leaves no room for one more: wait until 18 s in (3 s from now).
    expect(decide({ cur: 2, prev: 10 }, t0 + 15_000, 10, W)).toEqual({
      allowed: false,
      remaining: 0,
      retryAfter: 3,
    });
    // 3 now plus 7.5 is over: the previous window must decay to 6, 24 s in (9 s from now).
    expect(decide({ cur: 3, prev: 10 }, t0 + 15_000, 10, W)).toEqual({
      allowed: false,
      remaining: 0,
      retryAfter: 9,
    });
    // Right at the boundary a full previous window blocks entirely.
    expect(decide({ cur: 0, prev: 10 }, t0, 10, W).allowed).toBe(false);
  });

  it("limits in memory the same way, rolling windows over", () => {
    const m = new MemoryWindows(3);
    for (let i = 0; i < 5; i++) expect(m.hit("k", 5, W, t0 + i).allowed).toBe(true);
    expect(m.hit("k", 5, W, t0 + 10).allowed).toBe(false);
    // Next window, 30 s in: half of the 5 still counts, so 2 more fit.
    expect(m.hit("k", 5, W, t0 + 90_000).allowed).toBe(true);
    expect(m.hit("k", 5, W, t0 + 90_001).allowed).toBe(true);
    expect(m.hit("k", 5, W, t0 + 90_002).allowed).toBe(false);
    // Bounded: the oldest key is dropped.
    for (const k of ["a", "b", "c"]) m.hit(k, 5, W, t0);
    expect(m.hit("k", 5, W, t0 + 90_003).allowed).toBe(true);
  });
});

describe("addresses (spec 0020 contracts 1 and 2)", () => {
  it("keys IPv4 as is and IPv6 by its /64", () => {
    expect(ipKey("203.0.113.9")).toBe("203.0.113.9");
    expect(ipKey(" 2001:db8:1:2:3:4:5:6 ")).toBe("2001:db8:1:2::/64");
    expect(ipKey("2001:db8:1:2::9")).toBe("2001:db8:1:2::/64");
    expect(ipKey("[2001:db8::1]")).toBe("2001:db8:0:0::/64");
    expect(ipKey("::ffff:198.51.100.7")).toBe("198.51.100.7");
    expect(ipKey("::ffff:c633:6407")).toBe("198.51.100.7");
    expect(ipKey("256.1.1.1")).toBeNull();
    expect(ipKey("unknown")).toBeNull();
    expect(ipKey("1::2::3")).toBeNull();
  });

  it("recognizes private, loopback, unique local and link local addresses", () => {
    for (const a of [
      "10.1.2.3",
      "127.0.0.1",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.1.1",
      "169.254.1.1",
      "100.64.0.1",
      "::1",
      "fd12::10",
      "fe80::1",
      "::",
      "::ffff:10.0.0.1",
    ])
      expect(isPrivateAddress(a), a).toBe(true);
    for (const a of ["203.0.113.9", "172.32.0.1", "8.8.8.8", "2001:db8::1", "2a00:1450::1"])
      expect(isPrivateAddress(a), a).toBe(false);
  });
});

describe("classes, budget and events (spec 0020 AC-14, contract 5)", () => {
  it("sizes the map class from the layer count", () => {
    // 60 moves per minute (the load profile of 2026-09-27) × 2 tabs per layer.
    expect(mapBudget(24)).toBe(2_880);
    expect(mapBudget(25)).toBe(3_000);
    expect(classRules("map", 24)[0]!.perUser).toBe(2_880);
    expect(classRules("public_read", 24)[0]).toEqual({
      name: "public_read",
      perUser: 240,
      perVisitorIp: 240,
      backstopIp: 480,
    });
    expect(classRules("health", 24)).toEqual([]);
  });

  it("defaults modes to observe and flattens events", () => {
    expect(modeOf(null)).toBe("observe");
    expect(modeOf("enforce")).toBe("enforce");
    expect(modeOf("ENFORCE")).toBe("observe");
    expect(
      eventFields({
        ts: 1,
        ip: "1.2.3.4",
        kind: "limit",
        layer: "web",
        mode: "observe",
        rule: "r",
        route: "/api/x",
        userId: undefined,
      }),
    ).toEqual([
      "ts",
      "1",
      "ip",
      "1.2.3.4",
      "kind",
      "limit",
      "layer",
      "web",
      "mode",
      "observe",
      "rule",
      "r",
      "route",
      "/api/x",
    ]);
    expect(dayKey(Date.UTC(2026, 8, 26, 23, 59))).toBe("20260926");
  });
});
