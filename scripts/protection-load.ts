// The load profile (spec 0020 AC-27, the verification child): a real headless
// browser uses the site hard through the edge: a cold load in two tabs at once, every
// map layer on, a map move or zoom every 2 to 4 s, the last 24 hours played back
// once, the market list open, a market popup with its ticks and trades, and the
// markets and analysis panels in turn. It passes only with zero would_limit and zero
// would_block events for this machine's address, and reports the highest request
// rate per class it produced (the evidence for the class numbers).
//   EDGE_PUBLIC_URL=https://<edge> npx tsx --tsconfig apps/web/tsconfig.json scripts/protection-load.ts [--minutes 10]
import { chromium, type Page } from "playwright";
import { classRules, type ProtectionClass } from "../packages/domain/src/protection";
import { MAP_LAYER_COUNT } from "../apps/web/features/protection/map-count";
import { LAYERS } from "../apps/web/features/map/registry";
import {
  EDGE,
  PROBE_PREFIX,
  UA,
  classOf,
  events,
  peakPerMinute,
  routeClasses,
  sleep,
  myAddresses,
} from "./protection-lib";

const arg = process.argv.indexOf("--minutes");
const MINUTES = arg > 0 ? Number(process.argv[arg + 1]) : 10;
const rand = (lo: number, hi: number) => lo + Math.random() * (hi - lo);

/** A move or a zoom on the map canvas; counts the settled views. */
async function moveMap(page: Page): Promise<void> {
  const box = await page.locator("canvas.maplibregl-canvas").first().boundingBox();
  if (!box) return;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  if (Math.random() < 0.6) {
    await page.mouse.down();
    await page.mouse.move(x + rand(-250, 250), y + rand(-150, 150), { steps: 12 });
    await page.mouse.up();
  } else await page.mouse.wheel(0, Math.random() < 0.5 ? -400 : 400);
}

async function clickIfThere(page: Page, name: RegExp): Promise<boolean> {
  const b = page.getByRole("button", { name }).first();
  if (!(await b.isVisible().catch(() => false))) return false;
  await b.click().catch(() => {});
  return true;
}

async function main() {
  const table = routeClasses();
  const me = await myAddresses();
  const start = Date.now();
  console.log(`load profile: ${MINUTES} min through ${EDGE} as ${me.join(", ")}`);

  const markets = (await (await fetch(`${EDGE}/api/markets`, { headers: UA })).json()) as {
    markets?: { id?: string; marketId?: string }[];
  };
  const first = markets.markets?.[0];
  const marketId = first?.marketId ?? first?.id ?? "1";
  const layers = LAYERS.filter((l) => !l.hidden)
    .map((l) => l.id)
    .join(",");
  const home = `${EDGE}/?left=markets&layers=${layers}&view=10.00,30.00,2.5`;

  // The new headless mode with the GPU: the software renderer is too slow to keep a
  // move every 2 to 4 s with every layer on.
  const browser = await chromium.launch({
    channel: "chromium",
    args: ["--enable-gpu", "--ignore-gpu-blocklist", "--use-angle=metal"],
  });
  const context = await browser.newContext({
    locale: "en-US",
    viewport: { width: 1440, height: 900 },
  });
  const sent = new Map<string, number[]>();
  let moves = 0;
  context.on("request", (req) => {
    const url = new URL(req.url());
    if (url.origin !== EDGE) return;
    const cls =
      classOf(table, req.method(), url.pathname) ??
      (url.pathname === "/ws" ? "socket" : "page_or_asset");
    const times = sent.get(cls) ?? [];
    times.push(Date.now());
    sent.set(cls, times);
  });

  // The cold load: two tabs at once, the second with a market popup open.
  const [a, b] = await Promise.all([context.newPage(), context.newPage()]);
  await Promise.all([
    a.goto(home, { waitUntil: "domcontentloaded" }),
    b.goto(`${home}&market=${marketId}`, { waitUntil: "domcontentloaded" }),
  ]);
  await sleep(5_000);

  const end = start + MINUTES * 60_000;
  let replayed = false;
  let panel = 0;
  const perTab = [0, 0];
  // Each tab on its own clock: the next move starts 2 to 4 s after the last one began.
  const tab = async (page: Page, n: number) => {
    while (Date.now() < end) {
      const began = Date.now();
      await moveMap(page).catch(() => {});
      moves++;
      perTab[n]!++;
      if (n === 0 && !replayed && Date.now() - start > 60_000)
        replayed = await clickIfThere(page, /Replay the last 24 hours/);
      // The markets and analysis panels in turn, about every half minute.
      if (n === 0 && Math.random() < 0.1) {
        panel++;
        await clickIfThere(page, panel % 2 ? /^Analysis$/ : /^Markets$/);
      }
      await sleep(Math.max(0, rand(2_000, 4_000) - (Date.now() - began)));
    }
  };
  await Promise.all([tab(a, 0), tab(b, 1)]);
  await browser.close();
  console.log(`moves per tab: ${perTab.join(" and ")}`);

  await sleep(5_000); // the forwarder and the event writes
  const bad = await events(
    start,
    (e) =>
      me.includes(e.ip!) &&
      !(e.route ?? "").startsWith(PROBE_PREFIX) &&
      ["would_limit", "limited", "would_block", "blocked"].includes(e.status ?? ""),
  );
  const minutes = (Date.now() - start) / 60_000;
  console.log(
    `\n${moves} map moves in ${minutes.toFixed(1)} min over two tabs (${(moves / 2 / minutes).toFixed(1)} per tab per minute), replay ${replayed ? "played" : "not found"}`,
  );
  console.log("class          requests  peak/min  limit/min  headroom");
  for (const [cls, times] of [...sent].sort((x, y) => y[1].length - x[1].length)) {
    const rule =
      cls in CLASS_NAMES ? classRules(cls as ProtectionClass, MAP_LAYER_COUNT)[0] : undefined;
    const limit = rule?.perVisitorIp ?? rule?.perUser ?? null;
    const peak = peakPerMinute(times);
    console.log(
      `${cls.padEnd(14)} ${String(times.length).padStart(8)}  ${String(peak).padStart(8)}  ${String(limit ?? "-").padStart(9)}  ${limit ? `${(limit / Math.max(peak, 1)).toFixed(1)}x` : "-"}`,
    );
  }
  for (const e of bad) console.log(`EVENT ${e.kind} ${e.layer} ${e.rule} ${e.status} ${e.route}`);
  console.log(
    bad.length === 0
      ? "PASS: zero would_limit and zero would_block events"
      : `FAIL: ${bad.length} events`,
  );
  process.exit(bad.length === 0 ? 0 : 1);
}

const CLASS_NAMES: Record<ProtectionClass, true> = {
  public_read: true,
  map: true,
  public_api: true,
  money: true,
  social: true,
  proxy_rpc: true,
  proxy_geocode: true,
  proxy_radio: true,
  admin: true,
  health: true,
};

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
