// The socket gateway's protection in the Compose stack (spec 0020 AC-20, AC-21): the
// engine directly on :8089 (the client address from X-Forwarded-For, as without an
// edge) and once through the edge on :8088 (the address from the edge's X-Real-IP).
import { createHmac } from "node:crypto";
import Redis from "ioredis";
import WebSocket from "ws";
import { afterAll, describe, expect, it } from "vitest";

const ENGINE_WS = "ws://127.0.0.1:8089/ws";
const EDGE_WS = "ws://127.0.0.1:8088/ws";
const redis = new Redis("redis://127.0.0.1:6390", { maxRetriesPerRequest: 1 });
afterAll(() => redis.quit());

type Frame = { type: string; channel?: string; code?: number; exp?: number; message?: string };

/** The engine reads `protection:mode` at most every 5 s. */
async function setMode(field: string, value: string | null) {
  if (value) await redis.hset("protection:mode", field, value);
  else await redis.hdel("protection:mode", field);
  await new Promise((r) => setTimeout(r, 5_500));
}

function ticket(sub: string, wallets: string[], exp = Math.floor(Date.now() / 1000) + 600) {
  const payload = Buffer.from(JSON.stringify({ sub, wallets, exp }));
  const sig = createHmac("sha256", "test-ticket-secret").update(payload).digest();
  return `${payload.toString("base64url")}.${sig.toString("base64url")}`;
}

interface Socket {
  ws: WebSocket;
  frames: Frame[];
  closed: Promise<{ code: number; reason: string }>;
  send: (m: unknown) => void;
  next: (pred: (f: Frame) => boolean, ms?: number) => Promise<Frame>;
}

/** Open a socket as `ip`; rejects with the HTTP status when the upgrade is refused. */
function open(ip: string, url = ENGINE_WS): Promise<Socket> {
  const header = url === EDGE_WS ? "x-test-client" : "x-forwarded-for";
  const ws = new WebSocket(url, { headers: { [header]: ip, "user-agent": "edge-suite" } });
  const frames: Frame[] = [];
  const waiters: { pred: (f: Frame) => boolean; done: (f: Frame) => void }[] = [];
  ws.on("message", (data) => {
    const f = JSON.parse(String(data)) as Frame;
    frames.push(f);
    for (const w of waiters.splice(0)) {
      if (w.pred(f)) w.done(f);
      else waiters.push(w);
    }
  });
  const closed = new Promise<{ code: number; reason: string }>((resolve) =>
    ws.on("close", (code, reason) => resolve({ code, reason: String(reason) })),
  );
  const s: Socket = {
    ws,
    frames,
    closed,
    send: (m) => ws.send(typeof m === "string" ? m : JSON.stringify(m)),
    next: (pred, ms = 5_000) =>
      new Promise((resolve, reject) => {
        const hit = frames.find(pred);
        if (hit) return resolve(hit);
        const t = setTimeout(() => reject(new Error("no such frame")), ms);
        waiters.push({ pred, done: (f) => (clearTimeout(t), resolve(f)) });
      }),
  };
  return new Promise((resolve, reject) => {
    ws.on("open", () => resolve(s));
    ws.on("unexpected-response", (_req, res) => reject(new Error(`status ${res.statusCode}`)));
    ws.on("error", reject);
  });
}

const reply = (channel: string) => (f: Frame) => f.channel === channel;

describe("socket sign in (AC-21)", () => {
  it("serves a wallet's portfolio and a user's inbox only to their ticket, through the edge", async () => {
    const s = await open("198.51.100.201", EDGE_WS);
    s.send({ type: "subscribe", channel: "user:W1:portfolio" });
    expect(await s.next(reply("user:W1:portfolio"))).toMatchObject({ type: "error", code: 401 });

    s.send({ type: "auth", ticket: ticket("did:privy:t1", ["W1"]) });
    const ok = await s.next((f) => f.type === "auth_ok");
    expect(ok.exp).toBeGreaterThan(Date.now() / 1000);

    s.frames.length = 0;
    s.send({
      subscribe: [
        "user:W1:portfolio",
        "user:W2:portfolio",
        "inbox:did:privy:t1",
        "inbox:did:privy:x",
      ],
    });
    expect(await s.next(reply("user:W1:portfolio"))).toMatchObject({ type: "snapshot" });
    expect(await s.next(reply("inbox:did:privy:t1"))).toMatchObject({ type: "snapshot" });
    expect(await s.next(reply("user:W2:portfolio"))).toMatchObject({ type: "error", code: 401 });
    expect(await s.next(reply("inbox:did:privy:x"))).toMatchObject({ type: "error", code: 401 });
    s.ws.close();
  });

  it("refuses forged and expired tickets and stays anonymous", async () => {
    const s = await open("198.51.100.202");
    const forged = ticket("did:privy:t1", ["W1"]).replace(/.$/, (c) => (c === "A" ? "B" : "A"));
    for (const t of [forged, ticket("did:privy:t1", ["W1"], 1_000), "junk"]) {
      s.frames.length = 0;
      s.send({ type: "auth", ticket: t });
      expect(await s.next((f) => f.type === "error")).toMatchObject({ code: 401 });
    }
    s.frames.length = 0;
    s.send({ type: "subscribe", channel: "user:W1:portfolio" });
    expect(await s.next(reply("user:W1:portfolio"))).toMatchObject({ type: "error", code: 401 });
    // Public channels never need a ticket.
    s.send({ type: "subscribe", channel: "market:7:odds" });
    expect(await s.next(reply("market:7:odds"))).toMatchObject({ type: "snapshot" });
    s.ws.close();
  });
});

describe("socket limits (AC-20)", () => {
  const events = async (ip: string) =>
    (await redis.xrevrange("sec:events", "+", "-", "COUNT", 2000))
      .map(([, f]) => Object.fromEntries(f.flatMap((v, i) => (i % 2 ? [] : [[v, f[i + 1]!]]))))
      .filter((e) => e.ip === ip && e.kind === "ws");

  it("observe mode records a bad message and keeps the socket", async () => {
    await setMode("ws_limits", null);
    const ip = "198.51.100.210";
    await redis.del(`wsabuse:${ip}`, `strikes:${ip}`);
    const s = await open(ip);
    s.send("not json");
    s.send({ type: "ping" });
    expect(await s.next((f) => f.type === "pong")).toBeTruthy();
    await new Promise((r) => setTimeout(r, 300));
    expect(await events(ip)).toContainEqual(
      expect.objectContaining({
        rule: "bad_message",
        status: "would_limit",
        mode: "observe",
        layer: "engine",
      }),
    );
    expect(s.ws.readyState).toBe(WebSocket.OPEN);
    s.ws.close();
  });

  it("three abuse breaches make one strike", async () => {
    const ip = "198.51.100.211";
    await redis.del(`wsabuse:${ip}`, `strikes:${ip}`);
    const s = await open(ip);
    for (let i = 0; i < 3; i++) s.send(Buffer.from([1, 2, 3]));
    s.send({ type: "ping" });
    await s.next((f) => f.type === "pong");
    await new Promise((r) => setTimeout(r, 300));
    expect(await redis.zcard(`strikes:${ip}`)).toBe(1);
    expect(await redis.exists(`wsabuse:${ip}`)).toBe(0);
    s.ws.close();
    await redis.del(`strikes:${ip}`);
  });

  it("a banned address is refused before the upgrade", async () => {
    const ip = "198.51.100.212";
    await redis.hset(`ban:ip:${ip}`, "end", String(Math.floor(Date.now() / 1000) + 600));
    try {
      await expect(open(ip)).rejects.toThrow("status 403");
    } finally {
      await redis.del(`ban:ip:${ip}`);
    }
  });

  it("enforce mode closes with 1008 and the reason", async () => {
    await setMode("ws_limits", "enforce");
    try {
      const cases: [string, (s: Socket) => void][] = [
        ["bad_message", (s) => s.send(Buffer.from([1]))],
        ["message_too_large", (s) => s.send({ type: "ping", pad: "x".repeat(5_000) })],
        [
          "subscribe_rate",
          (s) => {
            for (let i = 0; i < 61; i++) s.send({ type: "subscribe", channel: `market:${i}:odds` });
          },
        ],
        [
          "too_many_subscriptions",
          (s) => s.send({ subscribe: Array.from({ length: 65 }, (_, i) => `market:${i}:odds`) }),
        ],
      ];
      let n = 220;
      for (const [reason, act] of cases) {
        const ip = `198.51.100.${n++}`;
        const s = await open(ip);
        act(s);
        expect(await s.closed, reason).toEqual({ code: 1008, reason });
        await redis.del(`wsabuse:${ip}`, `strikes:${ip}`);
      }

      // The 21st socket of one address.
      const ip = "198.51.100.230";
      await redis.del(`ws:ip:${ip}`);
      const sockets = await Promise.all(Array.from({ length: 20 }, () => open(ip)));
      const extra = await open(ip);
      expect(await extra.closed).toEqual({ code: 1008, reason: "too_many_connections" });
      expect(await redis.zcard(`ws:ip:${ip}`)).toBe(20);
      for (const s of sockets) s.ws.close();
      // A clean close leaves the set.
      await new Promise((r) => setTimeout(r, 500));
      expect(await redis.zcard(`ws:ip:${ip}`)).toBe(0);
    } finally {
      await setMode("ws_limits", null);
    }
  }, 60_000);
});
