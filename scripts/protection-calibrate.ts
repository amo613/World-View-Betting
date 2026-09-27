// The calibration run (spec 0020, the verification child), only while every layer
// observes: for each app class it sends visitor requests at a steady 25 per second
// until the class records `would_limit` and reports after how many requests in the
// minute it acted; for the edge's page and API zones it raises the rate step by step
// and reports the first rate the edge would have rejected. Compare each number with
// the load profile's peak and set the final numbers to at least three times it.
// The report goes to docs/.agent-cache/research/protection-calibration.md.
//   EDGE_PUBLIC_URL=https://<edge> npx tsx --tsconfig apps/web/tsconfig.json scripts/protection-calibrate.ts [--classes map,money]
import { mkdirSync, writeFileSync } from "node:fs";
import { classRules } from "../packages/domain/src/protection";
import { MAP_LAYER_COUNT } from "../apps/web/features/protection/map-count";
import {
  BURSTS,
  EDGE,
  UA,
  XSS,
  burst,
  events,
  sleep,
  myAddresses,
  type Burst,
} from "./protection-lib";
import { hash, redisCall } from "./railway-redis";

const REPORT = "docs/.agent-cache/research/protection-calibration.md";
const arg = process.argv.indexOf("--classes");
const ONLY = arg > 0 ? new Set(process.argv[arg + 1]!.split(",")) : null;

/** Every layer must observe: app modes from Redis, the edge's from its answers. */
async function assertObserve(): Promise<void> {
  const modes = hash((await redisCall([["HGETALL", "protection:mode"]]))[0]);
  const enforcing = Object.entries(modes).filter(([, v]) => v === "enforce");
  if (enforcing.length)
    throw new Error(
      `calibrate only in observe mode: ${enforcing.map(([k]) => k).join(", ")} enforce`,
    );
  for (const path of [`/?${XSS}`, "/wp-login.php"]) {
    const r = await fetch(`${EDGE}${path}`, { headers: UA });
    if (r.status === 403)
      throw new Error(
        `the edge blocks ${path}: set EDGE_MODE=observe and MODSEC_RULE_ENGINE=DetectionOnly`,
      );
  }
}

/** Wait until a fresh minute, so the edge's once per minute event dedup starts over. */
const nextMinute = () => sleep(60_000 - (Date.now() % 60_000) + 1_000);

async function appClass(me: string[], b: Burst): Promise<string> {
  const limit = classRules(b.cls, MAP_LAYER_COUNT)[0]!.perVisitorIp!;
  const since = Date.now();
  // The burst splits across this machine's addresses: each must pass the limit.
  const count = Math.ceil(limit * me.length * 1.3) + 5;
  const sent = await burst(b, count, Math.max(25, Math.ceil(count / 50)));
  for (const s of sent) await s.res.body?.cancel().catch(() => {});
  await sleep(3_000);
  const ev = (
    await events(
      since,
      (e) => e.kind === "limit" && e.layer === "web" && e.rule === b.cls && me.includes(e.ip!),
    )
  ).at(-1);
  const edge = (
    await events(since, (e) => e.kind === "limit" && e.layer === "edge" && me.includes(e.ip!))
  ).at(-1);
  const actedAt = ev ? sent.filter((s) => s.at <= Number(ev.ts)).length : null;
  const perAddress = (n: number) => `${n} (${Math.round(n / me.length)} per address)`;
  const edgeAt = edge ? sent.filter((s) => s.at <= Number(edge.ts)).length : null;
  return `| ${b.cls} | ${limit} | ${actedAt === null ? "not reached" : perAddress(actedAt)} | ${edge && edgeAt !== null ? `${edge.rule} after ${perAddress(edgeAt)}` : "none"} |`;
}

async function edgeZone(me: string[], zone: string, path: (i: number) => string): Promise<string> {
  const steps = [5, 10, 20, 40, 80, 160];
  await nextMinute();
  const since = Date.now();
  const marks: { rate: number; from: number }[] = [];
  let i = 0;
  for (const rate of steps) {
    marks.push({ rate, from: Date.now() });
    await burst({ cls: "public_read", method: "GET", path: (k) => path(i + k) }, rate * 3, rate);
    i += rate * 3;
  }
  await sleep(3_000);
  const ev = (
    await events(since, (e) => e.kind === "limit" && e.layer === "edge" && me.includes(e.ip!))
  ).at(-1);
  const step = ev ? [...marks].reverse().find((m) => m.from <= Number(ev.ts)) : null;
  const per = (r: number) => `${r} per second (${Math.round(r / me.length)} per address)`;
  return `| ${zone} | ${step ? per(step.rate) : `not reached at ${per(steps.at(-1)!)}`} |`;
}

async function main() {
  await assertObserve();
  const me = await myAddresses();
  console.log(`calibrating ${EDGE} as ${me.join(", ")}`);
  const lines = [
    `# Protection calibration (${new Date().toISOString()})`,
    "",
    `Target ${EDGE}, every layer in observe mode, from ${me.length} address(es) (${me.join(", ")}); the requests split about evenly across them. App classes: visitor requests at 25 per second or more; the first request count in the minute at which the class recorded would_limit.`,
    "",
    "| class | limit per minute | acted after | edge rejection |",
    "|---|---|---|---|",
  ];
  for (const b of BURSTS) {
    if (ONLY && !ONLY.has(b.cls)) continue;
    const row = await appClass(me, b);
    console.log(row);
    lines.push(row);
  }
  lines.push(
    "",
    "Edge zones: the rate raised every 3 s; the first rate the edge would have rejected.",
    "",
    "| zone | first rejection |",
    "|---|---|",
  );
  for (const [zone, path] of [
    ["pages (10 per second, burst 60)", (i: number) => `/?cal=${i}`],
    ["api (40 per second, burst 400)", (i: number) => `/api/markets?cal=${i}`],
  ] as const) {
    if (ONLY && !ONLY.has("edge")) break;
    const row = await edgeZone(me, zone, path);
    console.log(row);
    lines.push(row);
  }
  mkdirSync("docs/.agent-cache/research", { recursive: true });
  writeFileSync(REPORT, lines.join("\n") + "\n");
  console.log(`report: ${REPORT}`);
  process.exit(0);
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
