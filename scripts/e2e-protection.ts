// The live acceptance of spec 0020 (AC-28) through the edge on Railway, in whatever
// modes are set: a socket through the edge; per class a burst past the limit (a
// `would_limit` event in observe, 429 with the contract headers in enforce); an
// attack probe (a `would_block` event, or 403), five of them (a `would_ban`, or a ban
// the gate answers with 403), lifted by the break glass script; after the cut over
// (`--after-cutover`) the old domains and a clean Railway plan.
//   EDGE_PUBLIC_URL=https://<edge> npx tsx --tsconfig apps/web/tsconfig.json scripts/e2e-protection.ts
//   ... --after-cutover  (also OLD_WEB_URL=https://<web domain> OLD_ENGINE_URL=https://<engine domain>)
//   ... --only map,money  (just these class bursts; `ws` for the socket rules, `edge`
//        for the edge's own rules and limits)
//   ... --edge enforce --crs On  (what the edge runs: EDGE_MODE and MODSEC_RULE_ENGINE
//        as set in .railway/railway.ts; defaults observe and DetectionOnly)
// REDIS_URL (.env.local) reads the security events. Never prints a secret.
import { execFileSync } from "node:child_process";
import WebSocket from "ws";
import { classRules, dayKey } from "../packages/domain/src/protection";
import { MAP_LAYER_COUNT } from "../apps/web/features/protection/map-count";
import {
  BURSTS,
  EDGE,
  UA,
  XSS,
  attackProbe,
  burst,
  events,
  must,
  PROBE_PREFIX,
  myAddresses,
  sleep,
  until,
} from "./protection-lib";
import { hash, redisCall } from "./railway-redis";

const AFTER_CUTOVER = process.argv.includes("--after-cutover");
const flag = (name: string, fallback: string) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1]! : fallback;
};
/** The edge's modes (not readable from outside: /healthz/deep answers private callers). */
const EDGE_MODE = flag("--edge", "observe");
const CRS_ON = flag("--crs", "DetectionOnly") === "On";
const onlyArg = process.argv.indexOf("--only");
/** `--only map,money`: just these class bursts (a quick rerun). */
const ONLY = onlyArg > 0 ? new Set(process.argv[onlyArg + 1]!.split(",")) : null;

let failures = 0;
function check(ok: boolean, label: string, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"} ${label}${detail ? ` (${detail})` : ""}`);
  if (!ok) failures++;
}

async function socketThroughTheEdge(): Promise<void> {
  const ws = new WebSocket(`${EDGE.replace(/^http/, "ws")}/ws`, { headers: UA });
  const snapshot = await new Promise<boolean>((resolve) => {
    ws.on("open", () => ws.send(JSON.stringify({ type: "subscribe", channel: "market:1:odds" })));
    ws.on("message", (d) => String(d).includes('"snapshot"') && resolve(true));
    ws.on("error", () => resolve(false));
    setTimeout(() => resolve(false), 10_000);
  });
  ws.close();
  check(snapshot, "a socket through the edge gets a public snapshot (AC-4)");
}

/** Classes behind the edge's micro cache, whose RateLimit headers it strips (AC-6). */
const EDGE_STRIPS_RATELIMIT = new Set(["public_api"]);
/** Classes above the edge's API zone per address (40 a second plus 400 burst, about
 * 2800 a minute): with the edge enforcing, its 429 comes first (the calibration of
 * 2026-09-27 accepts that for the map budget of 2880). */
const EDGE_FIRST = new Set(["map"]);

/** The edge's own 429 (AC-5): Retry-After 1, the contract body, no RateLimit headers. */
async function isEdge429(r: Response): Promise<boolean> {
  if (r.status !== 429 || r.headers.has("ratelimit-limit")) return false;
  const body = (await r
    .clone()
    .json()
    .catch(() => null)) as { error?: string; retryAfter?: number } | null;
  return (
    r.headers.get("retry-after") === "1" && body?.error === "rate_limited" && body.retryAfter === 1
  );
}

/** Today's count of a `rule|cls|status` key (every hit counts; the event stream keeps
 * only the first per address, rule and window, so a second hit may add no event). */
async function tally(key: string): Promise<number> {
  const [n] = await redisCall([["HGET", `sec:count:${dayKey(Date.now())}`, key]]);
  return Number(n ?? 0);
}

/** Whether the count of `key` rose above `before` within 30 s (the forwarder posts the
 * edge's lines every second). */
const rose = async (key: string, before: number) =>
  !!(await until(async () => ((await tally(key)) > before ? true : null), 30_000));

/** The edge's own rules and limits (AC-5, AC-8, AC-9): a scanner user agent, a
 * honeypot path (only while bans observe: it bans at once), a page flood past the
 * pages zone, and an attack against the CRS; each denied when enforced and recorded as
 * would be otherwise. */
async function edgeChecks(bansMode: string): Promise<void> {
  const enforce = EDGE_MODE === "enforce";
  const own = enforce ? "blocked" : "would_block";
  const denied = async (r: Response) =>
    r.status === 403 &&
    ((await r.json().catch(() => null)) as { error?: string } | null)?.error === "blocked";

  let key = `9500010||${own}`;
  let before = await tally(key);
  const scanner = await fetch(`${EDGE}${PROBE_PREFIX}scanner-${Date.now()}`, {
    headers: { "user-agent": "sqlmap/1.7.2#stable (https://sqlmap.org)" },
  });
  const scannerDenied = await denied(scanner);
  check(
    (enforce ? scannerDenied : !scannerDenied) && (await rose(key, before)),
    `a scanner user agent: ${enforce ? "403 blocked" : `passes, ${own}`} (AC-9)`,
    `status ${scanner.status}`,
  );

  if (bansMode !== "enforce") {
    key = `9500001||${own}`;
    before = await tally(key);
    const honey = await fetch(`${EDGE}/wp-login.php`, { headers: UA });
    const honeyDenied = await denied(honey);
    check(
      (enforce ? honeyDenied : !honeyDenied) && (await rose(key, before)),
      `a honeypot path: ${enforce ? "403 blocked" : `passes, ${own}`} (AC-9)`,
      `status ${honey.status}`,
    );
  } else
    check(
      true,
      "a honeypot path: skipped while bans enforce (it bans at once; the ban check covers bans)",
    );

  key = `edge_req||${enforce ? "limited" : "would_limit"}`;
  before = await tally(key);
  const stamp = Date.now();
  const pages = (
    await burst(
      { cls: "public_read", method: "GET", path: (i) => `${PROBE_PREFIX}pages-${stamp}-${i}` },
      90 * 2,
      150,
    )
  ).map((a) => a.res);
  let edge429 = false;
  for (const r of pages) if (!edge429 && (await isEdge429(r))) edge429 = true;
  for (const r of pages) await r.body?.cancel().catch(() => {});
  check(
    (enforce ? edge429 : !edge429) && (await rose(key, before)),
    `a page flood past 10 a second plus 60: ${enforce ? "the edge's 429 with Retry-After 1" : "passes, would_limit"} (AC-5)`,
    `edge 429 ${edge429}`,
  );
  await sleep(8_000); // let the pages zone drain before the next checks

  key = `949110||${CRS_ON ? "blocked" : "would_block"}`;
  before = await tally(key);
  const attack = await fetch(`${EDGE}${PROBE_PREFIX}crs-${Date.now()}?${XSS}`, { headers: UA });
  const attackDenied = await denied(attack);
  check(
    (CRS_ON ? attackDenied : !attackDenied) && (await rose(key, before)),
    `an XSS attack: ${CRS_ON ? "403 blocked by the CRS" : "passes, would_block"} (AC-8)`,
    `status ${attack.status}`,
  );
}

/** A socket's close code and reason, or null while it stays open for `ms`. */
function closeOf(ws: WebSocket, ms: number): Promise<{ code: number; reason: string } | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    ws.on("close", (code, reason) => {
      clearTimeout(timer);
      resolve({ code, reason: reason.toString() });
    });
    ws.on("error", () => {});
  });
}

const opened = (ws: WebSocket) =>
  new Promise<boolean>((resolve) => {
    ws.on("open", () => resolve(true));
    ws.on("error", () => resolve(false));
    setTimeout(() => resolve(false), 10_000);
  });

/** The socket rules (AC-20) through the edge: more than 20 sockets on an address, the
 * 61st subscribe message in 10 s and a message over 4 KB close with 1008 in enforce
 * mode and are recorded as would_limit in observe mode. Two abuse breaches per run, so
 * a run never adds up to a strike (the third within 10 minutes is one). */
async function socketLimits(me: string[], wsMode: string): Promise<void> {
  const url = `${EDGE.replace(/^http/, "ws")}/ws`;
  const expect = async (
    rule: string,
    closes: { code: number; reason: string }[],
    since: number,
  ) => {
    if (wsMode === "enforce") {
      check(
        closes.some((c) => c.code === 1008 && c.reason === rule),
        `socket ${rule}: closed with 1008 (AC-20)`,
        closes.map((c) => `${c.code} ${c.reason}`).join(", ") || "no close",
      );
      return;
    }
    const ev = await until(
      async () =>
        (await events(since, (e) => e.kind === "ws" && e.rule === rule && me.includes(e.ip!)))[0],
      20_000,
    );
    check(ev?.status === "would_limit", `socket ${rule}: would_limit while observed (AC-20)`);
  };

  const n = 20 * me.length + 6;
  let since = Date.now();
  if (EDGE_MODE === "enforce") {
    // A flood of upgrades at once meets the edge's socket zone first (2 a second plus
    // 20 per address, AC-5): the extra ones never reach the engine.
    const before = await tally("edge_req||limited");
    const flood = Array.from({ length: n }, () => new WebSocket(url, { headers: UA }));
    const refused = (await Promise.all(flood.map((ws) => closeOf(ws, 8_000)))).filter(
      (c) => c !== null && c.code === 1006,
    ).length;
    for (const ws of flood) ws.close();
    check(
      refused > 0 && (await rose("edge_req||limited", before)),
      `a socket flood: the edge's socket zone refuses the extra upgrades (AC-5)`,
      `${refused} refused`,
    );
    await sleep(12_000); // the zone refills at 2 a second
    since = Date.now();
  }
  // More sockets than 20 per address, opened below the edge's socket rate, so the
  // engine's count per address is what closes the extra ones.
  const closes: { code: number; reason: string }[] = [];
  const paced: WebSocket[] = [];
  for (let i = 0; i < n; i++) {
    const ws = new WebSocket(url, { headers: UA });
    ws.on("close", (code, reason) => closes.push({ code, reason: reason.toString() }));
    ws.on("error", () => {});
    paced.push(ws);
    await sleep(700);
  }
  await sleep(3_000);
  for (const ws of paced) ws.close();
  await expect("too_many_connections", closes, since);
  await sleep(2_000);

  // The 61st subscribe message within 10 s on one socket.
  since = Date.now();
  const chatty = new WebSocket(url, { headers: UA });
  if (await opened(chatty)) {
    const closed = closeOf(chatty, 8_000);
    for (let i = 0; i < 70; i++)
      chatty.send(JSON.stringify({ type: "subscribe", channel: "market:1:odds" }));
    const c = await closed;
    chatty.close();
    await expect("subscribe_rate", c ? [c] : [], since);
  } else check(false, "socket subscribe_rate: the socket opens");

  // A text message over 4 KB.
  since = Date.now();
  const big = new WebSocket(url, { headers: UA });
  if (await opened(big)) {
    const closed = closeOf(big, 8_000);
    big.send(JSON.stringify({ type: "subscribe", channel: "x".repeat(5_000) }));
    const c = await closed;
    big.close();
    await expect("message_too_large", c ? [c] : [], since);
  } else check(false, "socket message_too_large: the socket opens");
}

/** Past each class's per address limit on every address of this machine (the burst
 * splits across them), inside one minute. */

async function classLimits(me: string[], webMode: string): Promise<void> {
  for (const b of BURSTS) {
    if (ONLY && !ONLY.has(b.cls)) continue;
    const limit = classRules(b.cls, MAP_LAYER_COUNT)[0]!.perVisitorIp!;
    const count = Math.ceil(limit * me.length * 1.2) + 5;
    const since = Date.now();
    const edgeBefore = await tally("edge_req||limited");
    const answers = (await burst(b, count, Math.max(30, Math.ceil(count / 50)))).map((a) => a.res);
    if (webMode === "enforce") {
      // The app's 429 (the edge's own carries no RateLimit headers). On the micro cached
      // public API the edge strips every RateLimit header (AC-6), so there the event log
      // tells the app's 429 from the edge's.
      const stripped = EDGE_STRIPS_RATELIMIT.has(b.cls);
      if (EDGE_MODE === "enforce" && EDGE_FIRST.has(b.cls)) {
        let edge429 = false;
        for (const r of answers) if (!edge429 && (await isEdge429(r))) edge429 = true;
        const edgeLimited = await rose("edge_req||limited", edgeBefore);
        check(
          edge429 && edgeLimited,
          `${b.cls}: the edge's API zone answers 429 first, below the app's ${limit} per minute (AC-5)`,
          `edge 429 ${edge429}`,
        );
        for (const r of answers) await r.body?.cancel().catch(() => {});
        continue;
      }
      const limited = answers.find(
        (r) => r.status === 429 && (stripped || r.headers.has("ratelimit-limit")),
      );
      const body = limited
        ? ((await limited.json()) as { error?: string; retryAfter?: number })
        : null;
      const rateHeaders = ["ratelimit-limit", "ratelimit-remaining", "ratelimit-reset"];
      check(
        !!limited &&
          body?.error === "rate_limited" &&
          typeof body.retryAfter === "number" &&
          limited.headers.has("retry-after") &&
          (stripped
            ? rateHeaders.every((h) => !limited.headers.has(h))
            : rateHeaders.every((h) => limited.headers.has(h))),
        stripped
          ? `${b.cls}: 429 with Retry-After and the body past ${limit} per minute, RateLimit headers stripped by the edge (AC-13, AC-6)`
          : `${b.cls}: 429 with the contract past ${limit} per minute (AC-13)`,
      );
      if (stripped) {
        const ev = await until(
          async () =>
            (
              await events(
                since,
                (e) =>
                  e.kind === "limit" &&
                  e.layer === "web" &&
                  e.rule === b.cls &&
                  e.status === "limited" &&
                  me.includes(e.ip!),
              )
            )[0],
          20_000,
        );
        check(!!ev, `${b.cls}: the app's limiter recorded the 429 (AC-17)`);
      }
    } else {
      const ev = await until(
        async () =>
          (
            await events(
              since,
              (e) =>
                e.kind === "limit" && e.layer === "web" && e.rule === b.cls && me.includes(e.ip!),
            )
          )[0],
        20_000,
      );
      check(ev?.status === "would_limit", `${b.cls}: would_limit past ${limit} per minute (AC-17)`);
    }
    for (const r of answers) await r.body?.cancel().catch(() => {});
  }
}

/** Five strikes on every address of this machine: a would_ban (observe) or a ban the
 * gate answers, lifted by the break glass script (enforce). */
async function attacksAndBan(me: string[], bansMode: string): Promise<void> {
  const allowed = await redisCall(me.map((ip) => ["SISMEMBER", "protection:allow", ip]));
  if (allowed.some((a) => a === 1)) {
    check(true, "attack and ban: skipped, an address of this machine is on the allowlist");
    return;
  }
  const since = Date.now();
  // In parallel: each request opens its own connection, and the line picks the address
  // per connection, so every address gets its five strikes (one after the other they
  // would share one kept alive connection, one address).
  await Promise.all(
    Array.from({ length: 15 * me.length }, (_, i) =>
      fetch(`${EDGE}/e2e-attack-${since}-${i}?${XSS}`, { headers: UA }).then((r) =>
        r.body?.cancel(),
      ),
    ),
  );
  const bans = await until(async () => {
    const found = await events(since, (e) => e.kind === "ban" && me.includes(e.ip!));
    return found.length >= me.length ? found : null;
  }, 30_000);
  if (bansMode !== "enforce") {
    check(
      !!bans && bans.every((b) => b.status === "would_ban"),
      `strikes on ${me.length} address(es): would_ban while bans are observed (AC-10)`,
    );
    const banned = await redisCall(me.map((ip) => ["EXISTS", `ban:ip:${ip}`]));
    check(
      banned.every((b) => b === 0),
      "observe writes no ban",
    );
    return;
  }
  check(!!bans && bans.every((b) => b.status === "banned"), "five strikes: banned (AC-10)");
  const gated = await until(async () => {
    const r = await fetch(`${EDGE}/`, { headers: UA });
    return r.status === 403 ? ((await r.json()) as { error?: string; until?: number }) : null;
  }, 40_000);
  check(
    gated?.error === "banned" && typeof gated.until === "number",
    "the gate answers banned with until (AC-11)",
  );
  for (const ip of me)
    execFileSync("npx", ["tsx", "scripts/protection-unban.ts", ip, "--no-wait"], {
      stdio: "inherit",
    });
  const free = await until(async () => {
    const answers = await Promise.all(
      Array.from({ length: 6 }, () => fetch(`${EDGE}/`, { headers: UA })),
    );
    return answers.every((r) => r.ok) ? true : null;
  }, 45_000);
  check(!!free, "the break glass unban lets the addresses through within 30 s (AC-11)");
}

async function afterCutover(): Promise<void> {
  const web = must("OLD_WEB_URL").replace(/\/$/, "");
  const page = await fetch(`${web}/`, { headers: UA, redirect: "manual" });
  check(
    page.status === 308 && (page.headers.get("location") ?? "").startsWith(EDGE),
    "the web's old domain redirects pages to the edge (AC-2)",
    `${page.status} ${page.headers.get("location") ?? ""}`,
  );
  const api = await fetch(`${web}/api/markets`, { headers: UA });
  const apiBody = (await api.json().catch(() => ({}))) as { error?: string };
  check(
    api.status === 403 && apiBody.error === "edge_required",
    "the web's old domain refuses its API (AC-2)",
  );
  const engine = must("OLD_ENGINE_URL").replace(/\/$/, "");
  const health = await fetch(`${engine}/health`, {
    headers: UA,
    signal: AbortSignal.timeout(10_000),
  }).catch(() => null);
  check(
    !health?.ok,
    "the engine's old domain no longer answers (AC-1)",
    health ? String(health.status) : "no answer",
  );
  // A lean environment: the npm and .env.local variables this script inherits make
  // the CLI's IaC runner resolve the wrong railway package.
  const plan = execFileSync("railway", ["config", "plan"], {
    encoding: "utf8",
    env: {
      PATH: process.env.PATH ?? "",
      HOME: process.env.HOME ?? "",
      NODE_ENV: process.env.NODE_ENV,
    },
  });
  check(
    /no changes|up to date|nothing to (apply|change)/i.test(plan),
    "the Railway plan is clean (AC-22)",
    plan.trim().split("\n").at(-1),
  );
}

async function main() {
  const modes = hash((await redisCall([["HGETALL", "protection:mode"]]))[0]);
  const webMode = modes.web_limits ?? "observe";
  const bansMode = modes.bans ?? "observe";
  console.log(
    `e2e-protection against ${EDGE}: web_limits ${webMode}, ws_limits ${modes.ws_limits ?? "observe"}, bans ${bansMode}, edge ${EDGE_MODE}, CRS ${CRS_ON ? "On" : "DetectionOnly"}`,
  );
  const me = await myAddresses();
  console.log(`this machine reaches the edge as ${me.join(", ")}`);
  const probe = await attackProbe();
  check(
    !!probe && me.includes(probe.ip!),
    "an attack probe reaches the event log with this machine's address (AC-2, AC-10)",
    probe ? `${probe.kind} ${probe.rule} ${probe.status ?? ""}` : "no event",
  );
  await socketThroughTheEdge();
  if (!ONLY || ONLY.has("ws")) await socketLimits(me, modes.ws_limits ?? "observe");
  if (!ONLY || ONLY.has("edge")) await edgeChecks(bansMode);
  await classLimits(me, webMode);
  if (!ONLY) await attacksAndBan(me, bansMode);
  if (AFTER_CUTOVER) await afterCutover();
  console.log(failures === 0 ? "ALL PASS" : `${failures} FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
