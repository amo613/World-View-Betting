// The live acceptance of spec 0021 (OSINT channel intelligence) against Railway, with
// the engine running there: the channel list and its fetch loop, analyzed posts in both
// languages, events placed on the map, the OSINT budget kept apart from the agent's,
// the feed and event detail, the public API and MCP without post text, and the admin
// routes closed to strangers. It waits at most 4 minutes for the first analyzed posts.
//   EDGE_PUBLIC_URL=https://<edge> npx tsx --tsconfig apps/web/tsconfig.json scripts/e2e-osint.ts
// Every check prints PASS or FAIL; the exit code is the number of failures.
import { config } from "dotenv";
import { sql } from "drizzle-orm";
import { createDbFromEnv } from "../packages/db/src/index";

config({ path: ".env.local" });

const EDGE = (process.env.EDGE_PUBLIC_URL ?? "").replace(/\/$/, "");
if (!EDGE) throw new Error("EDGE_PUBLIC_URL is required (the public edge)");
const UA = { "User-Agent": "gev-e2e-osint/1.0" };
const db = createDbFromEnv();

let failures = 0;
function check(ok: boolean, label: string, detail = ""): boolean {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? `\n        ${detail}` : ""}`);
  if (!ok) failures++;
  return ok;
}

async function one<T>(q: ReturnType<typeof sql>): Promise<T> {
  return (await db.execute(q)).rows[0] as T;
}

async function get(path: string): Promise<{ status: number; body: unknown }> {
  const r = await fetch(`${EDGE}${path}`, { headers: UA, cache: "no-store" });
  return { status: r.status, body: await r.json().catch(() => null) };
}

/** Whether any object inside `v` has a `text` key (post text must never leave). */
function hasText(v: unknown): boolean {
  if (Array.isArray(v)) return v.some(hasText);
  if (v && typeof v === "object")
    return Object.entries(v).some(([k, x]) => k === "text" || hasText(x));
  return false;
}

const TME = /^https:\/\/t\.me\/[A-Za-z][A-Za-z0-9_]{3,31}\/\d+$/;

async function main(): Promise<void> {
  // AC-1, AC-2: the seeded list, fetched by the running engine.
  const ch = await one<{ total: number; active: number; fetched: number; paused: number }>(sql`
    select count(*)::int as total, count(*) filter (where status = 'active')::int as active,
           count(*) filter (where last_fetch_at > now() - interval '65 minutes')::int as fetched,
           count(*) filter (where status = 'paused' and status_reason = 'fetch_failures')::int as paused
    from osint_channels`);
  check(
    ch.total >= 50,
    "the channel list is seeded (AC-1)",
    `${ch.total} channels, ${ch.active} active`,
  );
  check(
    ch.fetched > 0,
    "the engine fetches the active channels (AC-2)",
    `${ch.fetched} fetched in the last hour`,
  );
  check(
    ch.paused <= 3,
    "at most a few channels are paused by fetch failures (AC-2)",
    `${ch.paused} paused`,
  );

  // AC-4: analyzed posts with both languages; wait for the first ones after a deploy.
  let posts = 0;
  const until = Date.now() + 4 * 60_000;
  for (;;) {
    posts = (
      await one<{ n: number }>(sql`
        select count(*)::int as n from osint_posts
        where created_at > now() - interval '24 hours' and text_en is not null and text_de is not null`)
    ).n;
    if (posts > 0 || Date.now() > until) break;
    console.log("        waiting for the first analyzed posts…");
    await new Promise((r) => setTimeout(r, 20_000));
  }
  check(
    posts > 0,
    "the analyst stores relevant posts in English and German (AC-4)",
    `${posts} posts in 24 h`,
  );

  // AC-5, AC-6: events with a place or a country point, several posts joined.
  const ev = await one<{ events: number; placed: number; joined: number }>(sql`
    select count(*)::int as events,
           count(*) filter (where latitude is not null)::int as placed,
           count(*) filter (where (select count(*) from osint_posts p where p.event_id = e.id) > 1)::int as joined
    from osint_events e where last_post_at > now() - interval '24 hours'`);
  check(
    ev.events > 0,
    "posts form events (AC-6)",
    `${ev.events} events, ${ev.joined} with several posts`,
  );
  check(
    ev.placed > 0,
    "events are placed by the gazetteer or the country (AC-5)",
    `${ev.placed} placed`,
  );

  // AC-18: the OSINT spend stays under its own cap.
  const spend = await one<{ osint: number; runs: number }>(sql`
    select coalesce(sum(cost_usd), 0)::float8 as osint, count(*)::int as runs from agent_runs
    where kind::text in ('osint_analyze', 'osint_confirm', 'osint_assess') and started_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc'`);
  check(
    spend.runs > 0,
    "the analyst runs are recorded under their own kinds (AC-18)",
    `${spend.runs} runs today`,
  );
  check(
    spend.osint <= 2.5,
    "the OSINT spend today stays near its 2 USD cap (AC-18)",
    `${spend.osint.toFixed(4)} USD`,
  );

  // The map layer: the publish job ran and wrote event or raw rows.
  const layer = await one<{ rows: number; events: number; fresh: boolean }>(sql`
    select count(*)::int as rows, count(*) filter (where props->>'kind' = 'event')::int as events,
           coalesce((select last_success_at > now() - interval '5 minutes' from feed_jobs where job = 'osint'), false) as fresh
    from map_events_latest where layer = 'osint'`);
  check(
    layer.rows > 0 && layer.fresh,
    "the OSINT layer is published every minute (AC-10)",
    `${layer.rows} rows, ${layer.events} events`,
  );

  // AC-11: the feed, newest activity first, with source links; the event detail.
  const feed = await get("/api/osint/events?limit=5");
  const events =
    (feed.body as { events?: { id: string; lastPostAt: number; sources: { url: string }[] }[] })
      ?.events ?? [];
  check(
    feed.status === 200 && events.length > 0,
    "the OSINT feed answers (AC-11)",
    `status ${feed.status}, ${events.length} events`,
  );
  check(
    events.every((e, i) => i === 0 || e.lastPostAt <= events[i - 1]!.lastPostAt) &&
      events.every((e) => e.sources.length <= 5 && e.sources.every((s) => TME.test(s.url))),
    "the feed is ordered by activity with up to 5 t.me links each (AC-10, AC-11)",
  );
  check((await get("/api/osint/events?status=rumour")).status === 400, "a bad filter is a 400");
  if (events[0]) {
    const detail = await get(`/api/osint/events/${events[0].id}`);
    const p = (detail.body as { posts?: { text: { original: string } }[] })?.posts ?? [];
    check(
      detail.status === 200 && p.length > 0 && typeof p[0]!.text.original === "string",
      "an event opens with its posts",
      `${p.length} posts`,
    );
  }
  check((await get("/api/osint/events/999999999999")).status === 404, "an unknown event is a 404");

  // AC-16: the public API and MCP, never post text.
  const pub = await get("/api/public/v1/osint/events?limit=5");
  check(
    pub.status === 200 && !hasText(pub.body),
    "the public API lists events without post text (AC-16)",
    `status ${pub.status}`,
  );
  const pubLayer = await get("/api/public/v1/layers/osint?limit=50");
  check(
    pubLayer.status === 200 && !hasText((pubLayer.body as { points?: unknown })?.points),
    "the public layer read strips post text (AC-16)",
    `status ${pubLayer.status}`,
  );
  const mcp = await fetch(`${EDGE}/api/mcp`, {
    method: "POST",
    headers: { ...UA, "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "list_osint_events", arguments: { limit: 3 } },
    }),
  });
  const mcpBody = (await mcp.json().catch(() => null)) as {
    result?: { content?: { text: string }[]; isError?: boolean };
  } | null;
  const mcpData: unknown = mcpBody?.result?.content?.[0]
    ? JSON.parse(mcpBody.result.content[0].text)
    : null;
  check(
    mcp.status === 200 && mcpBody?.result?.isError === false && !hasText(mcpData),
    "MCP list_osint_events answers without post text (AC-16)",
  );

  // AC-21: the admin routes are closed to a stranger.
  for (const path of ["/api/admin/osint/channels", "/api/admin/osint/candidates"]) {
    const r = await get(path);
    check(
      r.status === 401 || r.status === 403,
      `${path} refuses a stranger (AC-21)`,
      `status ${r.status}`,
    );
  }

  // AC-14, AC-15: the flow on is wired (it fires only once events are confirmed).
  const flow = await one<{ confirmed: number; seeds: number; alerts: number }>(sql`
    select (select count(*) from osint_events where status = 'confirmed')::int as confirmed,
           (select count(*) from topic_seeds where source = 'osint')::int as seeds,
           (select count(*) from notifications where kind in ('osint_area', 'osint_market'))::int as alerts`);
  console.log(
    `INFO  ${flow.confirmed} confirmed events, ${flow.seeds} market seeds, ${flow.alerts} alerts so far`,
  );
}

main()
  .catch((e: unknown) => {
    check(false, "the run finished", e instanceof Error ? e.message : String(e));
  })
  .finally(() => {
    console.log(`\n${failures === 0 ? "ALL PASS" : `${failures} FAILED`}`);
    process.exit(failures);
  });
