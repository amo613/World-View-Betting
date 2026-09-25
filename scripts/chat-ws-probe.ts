// Probe: chat over the engine's WebSocket. Subscribes `room:global:chat` on the
// engine (NEXT_PUBLIC_REALTIME_WS_URL), publishes one chat update on Redis the
// way the web's message route does (features/chat/live.ts), and expects the
// delta frame back within a few seconds. Run: npx tsx --tsconfig apps/web/tsconfig.json scripts/chat-ws-probe.ts
import { config } from "dotenv";
config({ path: ".env.local" });
import Redis from "ioredis";
import WebSocket from "ws";

async function main() {
  const { chatUpdate } = await import("../apps/web/features/chat/live");
  const url = process.env.NEXT_PUBLIC_REALTIME_WS_URL ?? "ws://localhost:8080/ws";
  const redisUrl = process.env.REDIS_URL;
  if (!redisUrl) throw new Error("REDIS_URL missing");
  const ws = new WebSocket(url);
  const frames: string[] = [];
  const opened = new Promise<void>((resolve, reject) => {
    ws.on("open", () => resolve());
    ws.on("error", reject);
  });
  ws.on("message", (d) => frames.push(d.toString()));
  await opened;
  ws.send(JSON.stringify({ type: "subscribe", channel: "room:global:chat" }));
  await new Promise((r) => setTimeout(r, 500));
  const snapshot = frames.find((f) => f.includes('"snapshot"'));
  console.log("snapshot frame:", snapshot);

  const id = String(Date.now());
  const message = {
    id,
    roomId: "1",
    author: { userId: "probe", displayName: "probe" },
    body: "hello over the socket",
    createdAt: new Date().toISOString(),
    isDeleted: false,
  };
  const redis = new Redis(redisUrl);
  const receivers = await redis.publish(
    "room:global:chat",
    JSON.stringify(chatUpdate("global", message)),
  );
  console.log("redis subscribers that got the publish:", receivers);
  const started = Date.now();
  while (Date.now() - started < 5_000) {
    const delta = frames.find((f) => f.includes('"delta"') && f.includes(id));
    if (delta) {
      console.log("delta frame:", delta);
      console.log(
        "PASS  chat message fanned out over the engine socket in",
        Date.now() - started,
        "ms",
      );
      ws.close();
      redis.disconnect();
      return;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  console.log("frames seen:", frames);
  throw new Error("FAIL  no delta frame within 5 s");
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
