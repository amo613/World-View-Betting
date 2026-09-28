// Switch an app protection layer between observe and enforce (spec 0020 AC-17, task
// 24) the way the Protection tab does: the `protection:mode` field plus an admin
// security event, so the switch shows in the event log. The web and the engine read it
// within 5 s; no deploy. Without arguments it prints the current modes.
//   npx tsx scripts/protection-mode.ts [web_limits|ws_limits|bans observe|enforce]
// Railway's Redis is private: the commands run in the web container (railway-redis.ts).
import {
  MODE_FIELDS,
  eventFields,
  type ModeField,
  type ProtectionMode,
  type SecurityEvent,
} from "../packages/domain/src/protection";
import { hash, redisCall, redisClose } from "./railway-redis";

async function main() {
  const [field, mode] = process.argv.slice(2);
  try {
    if (field !== undefined) {
      if (!MODE_FIELDS.includes(field as ModeField) || (mode !== "observe" && mode !== "enforce"))
        throw new Error(`usage: protection-mode.ts [${MODE_FIELDS.join("|")} observe|enforce]`);
      const e: SecurityEvent = {
        ts: Date.now(),
        ip: "-",
        userId: "protection-mode",
        kind: "admin",
        layer: "web",
        mode: "enforce",
        rule: `mode:${field}`,
        route: "scripts/protection-mode.ts",
        detail: mode as ProtectionMode,
      };
      await redisCall([
        ["HSET", "protection:mode", field, mode],
        ["XADD", "sec:events", "MAXLEN", "~", 10_000, "*", ...eventFields(e)],
      ]);
    }
    const [modes] = await redisCall([["HGETALL", "protection:mode"]]);
    const set = hash(modes);
    for (const f of MODE_FIELDS) console.log(`${f.padEnd(10)} ${set[f] ?? "observe (unset)"}`);
  } finally {
    redisClose();
  }
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
