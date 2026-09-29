// The false positive corpus (spec 0020 AC-8, the verification child): real texts from
// the Railway database, sent the way the web sends them, plus the hand written hard
// cases. Every line must pass the edge with the CRS blocking (`npm run test:edge`).
// Regenerate: npx tsx scripts/protection-corpus.ts  (read only; writes the JSON file)
import { writeFileSync } from "node:fs";
import { config } from "dotenv";
import { sql } from "drizzle-orm";
import { createDbFromEnv } from "../packages/db/src/index";

config({ path: ".env.local" });

export interface CorpusItem {
  name: string;
  method: "GET" | "POST" | "DELETE" | "PATCH";
  path: string;
  body?: unknown;
}

const OUT = "tests/edge/corpus/benign.json";
const q = (s: string) => encodeURIComponent(s);
const endsAt = 1_800_000_000;

/** Deterministic bytes, so a regenerated corpus only changes with the data. */
function bytes(n: number, seed: number): Buffer {
  const b = Buffer.alloc(n);
  let x = seed;
  for (let i = 0; i < n; i++) {
    x = (x * 1_103_515_245 + 12_345) % 2 ** 31;
    b[i] = x & 0xff;
  }
  return b;
}

const mcp = (query: string) => ({
  jsonrpc: "2.0",
  id: 1,
  method: "tools/call",
  params: { name: "list_markets", arguments: { query, status: "any", limit: 5 } },
});

/** The cases the spec names, and more of the same kind. */
function handWritten(): CorpusItem[] {
  const texts = [
    "Will the SELECT committee vote before Friday?",
    "Drop in Bitcoin below $100k?",
    "O'Brien wins",
    "<3 this market",
    "Will the union of the two parties hold? (1 = yes; 0 = no)",
    "Insert coin: will GameStop close above $30 -- or not?",
    "Script ends: will the writers' strike end by June?",
    "Will AT&T & T-Mobile merge?",
    'He said "update your table" before the vote',
    "50% chance > 40% chance? #odds",
    "C:\\Users\\me won't matter here",
    "Will Côte d'Ivoire beat Senegal? 🇨🇮⚽",
  ];
  const out: CorpusItem[] = [];
  for (const [i, t] of texts.entries()) {
    out.push({
      name: `chat: ${t}`,
      method: "POST",
      path: "/api/chat/rooms/1/messages",
      body: { body: t },
    });
    out.push({
      name: `free form: ${t}`,
      method: "POST",
      path: "/api/markets/free-form",
      body: { question: t, endsAt },
    });
    if (i % 2 === 0)
      out.push({ name: `mcp: ${t}`, method: "POST", path: "/api/mcp", body: mcp(t) });
  }
  const tx = bytes(420, 7).toString("base64");
  out.push(
    {
      name: "tx build",
      method: "POST",
      path: "/api/tx/build",
      body: {
        kind: "buy",
        marketId: "42",
        outcome: 1,
        amountE6: "5000000",
        address: "A5u8zXokDHLiV7DxEhZAXZJUPzKpZNFi3Uw2kFKXG3BZ",
      },
    },
    {
      name: "tx execute: a base64 signed transaction",
      method: "POST",
      path: "/api/tx/execute",
      body: { signedTransaction: tx, lastValidBlockHeight: 312_000_123 },
    },
    {
      name: "rpc: getMultipleAccounts",
      method: "POST",
      path: "/api/rpc",
      body: {
        jsonrpc: "2.0",
        id: 1,
        method: "getMultipleAccounts",
        params: [
          [
            "2ZEq8L6JRFbgKbiLHM9cBPPjCuBEC5yBbeTt1F4ti8t9",
            "7tdUsgvFhytSueCHhWtxUiZjbZhT5YyQaDVezECNVuPb",
          ],
          { encoding: "base64", commitment: "confirmed" },
        ],
      },
    },
    {
      name: "rpc: getLatestBlockhash",
      method: "POST",
      path: "/api/rpc",
      body: {
        jsonrpc: "2.0",
        id: 2,
        method: "getLatestBlockhash",
        params: [{ commitment: "finalized" }],
      },
    },
    { name: "delete a watch area", method: "DELETE", path: "/api/areas/17" },
    {
      name: "pause an OSINT channel (admin)",
      method: "PATCH",
      path: "/api/admin/osint/channels/12",
      body: { reason: "Posts only reposts since Monday", confirm: true, status: "paused" },
    },
    {
      name: "delete the push subscription",
      method: "DELETE",
      path: "/api/push",
      body: {
        endpoint:
          "https://fcm.googleapis.com/fcm/send/dGhpcyBpcyBhIHRlc3Q:APA91bH" +
          bytes(60, 3).toString("base64url"),
      },
    },
    {
      name: "push subscription keys",
      method: "POST",
      path: "/api/push",
      body: {
        endpoint:
          "https://updates.push.services.mozilla.com/wpush/v2/" +
          bytes(90, 5).toString("base64url"),
        keys: {
          p256dh: bytes(65, 9).toString("base64url"),
          auth: bytes(16, 11).toString("base64url"),
        },
      },
    },
    {
      name: "the Privy sign in return",
      method: "GET",
      path: `/?privy_oauth_code=${bytes(24, 13).toString("base64url")}&privy_oauth_state=${bytes(24, 17).toString("base64url")}&privy_oauth_provider=google`,
    },
    {
      name: "hint: a news link",
      method: "POST",
      path: "/api/markets/1/hints",
      body: { url: "https://www.reuters.com/world/europe/ecb-cuts-rates-again-2026-09-12/" },
    },
    {
      name: "hint: a link with a query",
      method: "POST",
      path: "/api/markets/1/hints",
      body: { url: "https://www.bundestag.de/abstimmung?id=2026-114&sort=desc&filter=name,date" },
    },
    {
      name: "watch area",
      method: "POST",
      path: "/api/areas",
      body: {
        name: "Home: Berlin & Potsdam (50 km)",
        shape: { kind: "rect", bbox: [12.9, 52.3, 13.8, 52.7] },
        layers: ["quakes", "fires"],
        markets: true,
      },
    },
    {
      name: "admin void with a reason",
      method: "POST",
      path: "/api/admin/markets/12/void",
      body: { reason: "Source down since 12:00; refund all -- see #ops" },
    },
    { name: "market list by country", method: "GET", path: "/api/markets?country=DE" },
    {
      name: "map layer with bbox",
      method: "GET",
      path: "/api/map/quakes?bbox=-180,-85,180,85&zoom=2&since=86400",
    },
  );
  for (const place of [
    "São Paulo",
    "Köln",
    "N'Djamena",
    "Washington, D.C.",
    "Tel Aviv-Yafo",
    "Rue de la Paix 1, Paris",
  ])
    out.push({ name: `geocode: ${place}`, method: "GET", path: `/api/geocode?q=${q(place)}` });
  return out;
}

async function main() {
  const db = createDbFromEnv();
  const rows = async <T>(query: ReturnType<typeof sql>) => (await db.execute(query)).rows as T[];

  const markets = await rows<{
    question: string;
    rules: string | null;
    region: string | null;
    latitude: number | null;
    longitude: number | null;
  }>(sql`
    select question, rules_text as rules, region, latitude, longitude from markets
    where question is not null order by id desc limit 80`);
  const headlines = await rows<{ headline: string }>(sql`
    select distinct on (headline) headline from news_items
    where headline is not null and length(headline) between 10 and 300
    order by headline, published_at desc limit 60`);
  const chats = await rows<{ room: string; body: string }>(sql`
    select room_id::text as room, body from chat_messages where not is_deleted order by id limit 50`);

  const items: CorpusItem[] = [];
  for (const m of markets) {
    items.push({
      name: `market question: ${m.question}`,
      method: "POST",
      path: "/api/markets/free-form",
      body: { question: m.question.slice(0, 400), endsAt },
    });
    items.push({
      name: `public search: ${m.question}`,
      method: "GET",
      path: `/api/public/v1/markets?query=${q(m.question.slice(0, 200))}`,
    });
    if (m.rules)
      items.push({
        name: `market rules: ${m.question}`,
        method: "POST",
        path: "/api/mcp",
        body: mcp(m.rules.slice(0, 500)),
      });
    if (m.region && m.latitude !== null && m.longitude !== null) {
      items.push({
        name: `geocode: ${m.region}`,
        method: "GET",
        path: `/api/geocode?q=${q(m.region)}`,
      });
      items.push({
        name: `create at ${m.region}`,
        method: "POST",
        path: "/api/markets/create",
        body: {
          template: "weather.temp_above",
          name: m.region,
          latitude: Number(m.latitude),
          longitude: Number(m.longitude),
          threshold: 25,
          horizonSecs: 86_400,
        },
      });
    }
  }
  for (const h of headlines)
    items.push({
      name: `headline search: ${h.headline}`,
      method: "GET",
      path: `/api/public/v1/markets?query=${q(h.headline)}`,
    });
  for (const c of chats)
    items.push({
      name: `chat: ${c.body}`,
      method: "POST",
      path: `/api/chat/rooms/${c.room}/messages`,
      body: { body: c.body },
    });

  const all = [...handWritten(), ...items];
  writeFileSync(OUT, JSON.stringify(all, null, 1) + "\n");
  console.log(`${OUT}: ${all.length} requests (${items.length} from Railway data)`);
  process.exit(0);
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
