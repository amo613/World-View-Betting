// The web's Redis handle (spec 0016 slice 12): the engine's write through
// snapshots (`map:{layer}:latest`, `snap:{channel}`) are read here first, so a
// viewer's read costs no Postgres query when the snapshot is warm. Null when
// REDIS_URL is unset or the connection is down; every caller falls back to rows.
import Redis from "ioredis";

let client: Redis | null | undefined;

export function getRedis(): Redis | null {
  if (client !== undefined) return client;
  const url = process.env.REDIS_URL;
  if (!url) {
    client = null;
    return client;
  }
  try {
    client = new Redis(url, {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      connectTimeout: 2_000,
      enableOfflineQueue: false,
    });
    client.on("error", (e: Error) => console.warn("[redis] error:", e.message));
    void client.connect().catch(() => {});
  } catch {
    client = null;
  }
  return client;
}

/** The connected handle, waiting up to `waitMs` for a connection still being made
 * (the first request after a server start); null when unset or down. */
export async function readyRedis(waitMs = 2_000): Promise<Redis | null> {
  const r = getRedis();
  if (!r || r.status === "ready") return r;
  if (r.status === "end" || r.status === "close") return null;
  const ready = await new Promise<boolean>((resolve) => {
    const done = (ok: boolean) => {
      clearTimeout(timer);
      r.off("ready", onReady);
      resolve(ok);
    };
    const onReady = () => done(true);
    const timer = setTimeout(() => done(false), waitMs);
    r.once("ready", onReady);
  });
  return ready ? r : null;
}

/** GET a key as a string, or null when Redis is unset, down, or the key is cold. */
export async function cacheGet(key: string): Promise<string | null> {
  const r = getRedis();
  if (!r || r.status !== "ready") return null;
  try {
    return await r.get(key);
  } catch {
    return null;
  }
}

/** PUBLISH an engine bus update (the engine's `Update` JSON) on a channel key; false
 * when Redis is unset or down. The engine's bus subscribes `room:*`, `market:*`
 * and `user:*` and fans the update out to every WebSocket viewer of that channel. */
export async function busPublish(
  channelKey: string,
  update: { channel: unknown; seq: number; payload: string },
): Promise<boolean> {
  const r = getRedis();
  if (!r || r.status !== "ready") return false;
  try {
    await r.publish(channelKey, JSON.stringify(update));
    return true;
  } catch {
    return false;
  }
}

/** GET a key's bytes (a gzipped blob), or null. */
export async function cacheGetBuffer(key: string): Promise<Buffer | null> {
  const r = getRedis();
  if (!r || r.status !== "ready") return null;
  try {
    return await r.getBuffer(key);
  } catch {
    return null;
  }
}
