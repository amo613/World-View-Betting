// Bans and the allowlist as the web reads them (spec 0020 contract 7): one pipeline
// per request. A ban key always blocks (automatic bans are only written in enforce
// mode; a manual ban is written in any mode).
import { withBudget } from "./store";

export interface Standing {
  /** Unix seconds the ban ends, or null when not banned. */
  bannedUntil: number | null;
  allowlisted: boolean;
}

export async function standing(ipKey: string, nowMs = Date.now()): Promise<Standing> {
  const reply = await withBudget(async (r) => {
    const out = await r
      .pipeline()
      .hget(`ban:ip:${ipKey}`, "end")
      .sismember("protection:allow", ipKey)
      .exec();
    return out;
  });
  if (!reply) return { bannedUntil: null, allowlisted: false };
  const end = Number(reply[0]?.[1] ?? NaN);
  return {
    bannedUntil: Number.isFinite(end) && end * 1000 > nowMs ? end : null,
    allowlisted: reply[1]?.[1] === 1,
  };
}
