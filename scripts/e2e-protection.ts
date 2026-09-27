// The live acceptance of spec 0020 (AC-28) through the edge on Railway, in whatever
// modes are set: a socket through the edge; per class a burst past the limit (a
// `would_limit` event in observe, 429 with the contract headers in enforce); an
// attack probe (a `would_block` event, or 403), five of them (a `would_ban`, or a ban
// the gate answers with 403), lifted by the break glass script; after the cut over
// (`--after-cutover`) the old domains and a clean Railway plan.
//   EDGE_PUBLIC_URL=https://<edge> npx tsx --tsconfig apps/web/tsconfig.json scripts/e2e-protection.ts
//   ... --after-cutover  (also OLD_WEB_URL=https://<web domain> OLD_ENGINE_URL=https://<engine domain>)
//   ... --only map,money  (just these class bursts)
// REDIS_URL (.env.local) reads the security events. Never prints a secret.
import { execFileSync } from "node:child_process";
import WebSocket from "ws";
import { classRules } from "../packages/domain/src/protection";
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
  myAddresses,
  until,
} from "./protection-lib";
import { hash, redisCall } from "./railway-redis";

const AFTER_CUTOVER = process.argv.includes("--after-cutover");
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

/** Past each class's per address limit on every address of this machine (the burst
 * splits across them), inside one minute. */
async function classLimits(me: string[], webMode: string): Promise<void> {
  for (const b of BURSTS) {
    if (ONLY && !ONLY.has(b.cls)) continue;
    const limit = classRules(b.cls, MAP_LAYER_COUNT)[0]!.perVisitorIp!;
    const count = Math.ceil(limit * me.length * 1.2) + 5;
    const since = Date.now();
    const answers = (await burst(b, count, Math.max(30, Math.ceil(count / 50)))).map((a) => a.res);
    if (webMode === "enforce") {
      // The app's 429 (the edge's own carries no RateLimit headers).
      const limited = answers.find((r) => r.status === 429 && r.headers.has("ratelimit-limit"));
      const body = limited
        ? ((await limited.json()) as { error?: string; retryAfter?: number })
        : null;
      check(
        !!limited &&
          body?.error === "rate_limited" &&
          typeof body.retryAfter === "number" &&
          ["retry-after", "ratelimit-limit", "ratelimit-remaining", "ratelimit-reset"].every((h) =>
            limited.headers.has(h),
          ),
        `${b.cls}: 429 with the contract past ${limit} per minute (AC-13)`,
      );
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
  for (let i = 0; i < 6 * me.length + 4; i++)
    await fetch(`${EDGE}/e2e-attack-${since}-${i}?${XSS}`, { headers: UA });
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
    `e2e-protection against ${EDGE}: web_limits ${webMode}, ws_limits ${modes.ws_limits ?? "observe"}, bans ${bansMode}`,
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
