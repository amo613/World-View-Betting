// Security events from the web (spec 0020 contract 5): at most one stream entry per
// subject, rule and window (later breaches only count), the daily counts per
// rule, class and status, and the day's top addresses.
import { dayKey, eventFields, type SecurityEvent } from "@gev/domain/protection";
import { withBudget } from "./store";

const seen = new Map<string, number>();

/** Whether this subject, rule and window already wrote a stream entry. */
function firstInWindow(key: string, windowEndMs: number, nowMs: number): boolean {
  const until = seen.get(key);
  if (until !== undefined && until > nowMs) return false;
  seen.set(key, windowEndMs);
  if (seen.size > 20_000) for (const [k, v] of seen) if (v <= nowMs) seen.delete(k);
  return true;
}

export async function record(
  e: SecurityEvent,
  subject: string,
  windowEndMs: number,
): Promise<void> {
  const day = dayKey(e.ts);
  const writeStream = firstInWindow(`${e.rule}|${subject}|${windowEndMs}`, windowEndMs, e.ts);
  await withBudget(async (r) => {
    const p = r.pipeline();
    if (writeStream) p.xadd("sec:events", "MAXLEN", "~", "10000", "*", ...eventFields(e));
    p.hincrby(`sec:count:${day}`, `${e.rule}|${e.cls ?? ""}|${e.status ?? ""}`, 1);
    p.expire(`sec:count:${day}`, 8 * 86_400);
    p.zincrby(`sec:top:${day}`, 1, e.ip);
    p.expire(`sec:top:${day}`, 7 * 86_400);
    await p.exec();
  });
}
