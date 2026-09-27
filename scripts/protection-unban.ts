// Break glass (spec 0020 AC-11): lift a ban straight in Redis, for when the gate
// blocks the admin's own address and the Protection tab is out of reach.
//   npx tsx scripts/protection-unban.ts <ip or IPv6 /64> [--no-wait]
// Railway's Redis is private: the commands run in the web container over `railway ssh`
// (scripts/railway-redis.ts), so it works whatever address the edge has banned.
// PROTECTION_REDIS_URL points it at a reachable Redis instead (the Compose suite).
import { eventFields, ipKey, type SecurityEvent } from "../packages/domain/src/protection";
import { redisCall, redisClose } from "./railway-redis";

const EDGE_CACHE_SECS = 30;

async function main() {
  const [raw, flag] = process.argv.slice(2);
  const key = raw ? ipKey(raw.trim().replace(/\/64$/, "")) : null;
  if (!key) throw new Error("usage: protection-unban.ts <ip or IPv6 /64> [--no-wait]");
  const e: SecurityEvent = {
    ts: Date.now(),
    ip: key,
    userId: "protection-unban",
    kind: "unban",
    layer: "web",
    mode: "enforce",
    rule: "break_glass",
    route: "scripts/protection-unban.ts",
  };
  try {
    const [removed] = await redisCall([
      ["DEL", `ban:ip:${key}`],
      ["ZREM", "bans", key],
      ["XADD", "sec:events", "MAXLEN", "~", 10_000, "*", ...eventFields(e)],
    ]);
    console.log(removed ? `unbanned ${key}` : `${key} had no ban; recorded the unban anyway`);
  } finally {
    redisClose();
  }
  if (flag === "--no-wait") return;
  console.log(`waiting ${EDGE_CACHE_SECS} s for the edge's gate cache…`);
  await new Promise((resolve) => setTimeout(resolve, EDGE_CACHE_SECS * 1000));
  console.log("done: the edge lets the address through again");
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
