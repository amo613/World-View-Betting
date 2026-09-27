// Railway's Redis for the spec 0020 live scripts. Redis stays private
// (redis.railway.internal, the engineer's choice of 2026-09-27): each call runs one
// small Node program inside the web container over `railway ssh`, where REDIS_URL and
// ioredis exist, and returns the replies as JSON. PROTECTION_REDIS_URL (the Compose
// suite) talks to a reachable Redis directly instead. The local REDIS_URL in
// .env.local is never used: it is a local Redis, not Railway's.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import Redis from "ioredis";

export type RedisArg = string | number;
export type RedisCommand = [string, ...RedisArg[]];

const MARK = "REDIS_RESULT ";

/** Runs in the web container: the commands arrive as base64 JSON in argv. */
const PROGRAM = `
const R = require("/app/node_modules/ioredis");
const r = new R(process.env.REDIS_URL, { maxRetriesPerRequest: 2 });
const cmds = JSON.parse(Buffer.from(process.argv[1], "base64").toString());
(async () => {
  const out = [];
  for (const [c, ...a] of cmds) out.push(await r.call(c, ...a));
  console.log(${JSON.stringify(MARK)} + JSON.stringify(out));
  r.disconnect();
})().catch((e) => { console.error(e.message); process.exit(1); });
`;

const b64 = (s: string) => Buffer.from(s).toString("base64");

/** One `railway ssh` run. ssh.railway.com sometimes answers from a second server
 * whose host key is not in known_hosts; strict checking stays on and the call is
 * simply tried again, which reaches the known server. */
async function remote(cmds: RedisCommand[], attempts = 4): Promise<unknown[]> {
  for (let attempt = 1; ; attempt++) {
    try {
      const { stdout } = await promisify(execFile)(
        "railway",
        [
          "ssh",
          "--service",
          "web",
          "--",
          "node",
          "-e",
          `eval(Buffer.from("${b64(PROGRAM)}","base64").toString())`,
          b64(JSON.stringify(cmds)),
        ],
        { timeout: 60_000, maxBuffer: 64 * 1024 * 1024 },
      );
      const line = stdout.split("\n").find((l) => l.startsWith(MARK));
      if (!line) throw new Error("railway ssh redis: no result");
      return JSON.parse(line.slice(MARK.length)) as unknown[];
    } catch (e) {
      const err = e as { stderr?: string; message: string };
      const hostKey = /Host key verification failed/.test(err.stderr ?? "");
      if (hostKey && attempt < attempts) continue;
      throw new Error(
        `railway ssh redis: ${hostKey ? "host key verification failed" : err.stderr?.trim() || err.message}`,
      );
    }
  }
}

let direct: Redis | null = null;

/** Run commands in order; one reply per command (raw Redis replies). */
export async function redisCall(cmds: RedisCommand[]): Promise<unknown[]> {
  const url = process.env.PROTECTION_REDIS_URL;
  if (!url) return remote(cmds);
  direct ??= new Redis(url, { maxRetriesPerRequest: 2 });
  const out: unknown[] = [];
  for (const [c, ...a] of cmds) out.push(await direct.call(c, ...a));
  return out;
}

export function redisClose(): void {
  direct?.disconnect();
  direct = null;
}

/** A flat HGETALL reply as an object. */
export function hash(reply: unknown): Record<string, string> {
  const a = (reply as string[] | null) ?? [];
  const out: Record<string, string> = {};
  for (let i = 0; i + 1 < a.length; i += 2) out[a[i]!] = a[i + 1]!;
  return out;
}
