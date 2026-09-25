// Dev helper: what the engine wrote into Redis (snapshots and map layer blobs). Run: npx tsx scripts/redis-status.ts
import { config } from "dotenv";
import { gunzipSync } from "node:zlib";
import Redis from "ioredis";
config({ path: ".env.local" });
const r = new Redis(process.env.REDIS_URL!, { maxRetriesPerRequest: 2 });
async function main() {
  const snaps = await r.keys("snap:*");
  const maps = await r.keys("map:*:latest");
  console.log("snap keys:", snaps.length, snaps.slice(0, 5));
  console.log("map keys:", maps.length, maps);
  for (const k of maps) {
    const packed = await r.getBuffer(k);
    const stamp = await r.get(k.replace(":latest", ":stamp"));
    const json = packed ? gunzipSync(packed).toString("utf8") : null;
    console.log(
      k,
      "gz bytes",
      packed?.length,
      "json bytes",
      json?.length,
      "points",
      json ? (JSON.parse(json).points as unknown[]).length : 0,
      "stamp",
      stamp,
    );
  }
  const one = snaps.find((k) => k.includes(":odds"));
  if (one) console.log(one, (await r.get(one))?.slice(0, 160));
  r.disconnect();
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
