// Probe: chat over the engine's WebSocket. Subscribes `room:global:chat` through the
// edge (`EDGE_PUBLIC_URL`, spec 0020 AC-28), else on the engine
// (NEXT_PUBLIC_REALTIME_WS_URL), publishes one chat update on Redis the
// way the web's message route does (features/chat/live.ts), and expects the
// delta frame back within a few seconds. Run: npx tsx --tsconfig apps/web/tsconfig.json scripts/chat-ws-probe.ts
import { config } from "dotenv";
config({ path: ".env.local" });
import { redisCall } from "./railway-redis";
import WebSocket from "ws";

async function main() {
  const { chatUpdate } = await import("../apps/web/features/chat/live");
  const edge = process.env.EDGE_PUBLIC_URL?.replace(/\/$/, "");
  const url = edge
    ? `${edge.replace(/^http/, "ws")}/ws`
    : (process.env.NEXT_PUBLIC_REALTIME_WS_URL ?? "ws://localhost:8080/ws");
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
  // Railway's Redis is private: published from inside the web container.
  const [receivers] = await redisCall([
    ["PUBLISH", "room:global:chat", JSON.stringify(chatUpdate("global", message))],
  ]);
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
