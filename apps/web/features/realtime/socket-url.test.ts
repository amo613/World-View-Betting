import { describe, expect, it } from "vitest";
import { socketUrl } from "./socket-url";

describe("the socket URL (spec 0020 AC-4)", () => {
  it("prefers the configured URL, else the same origin /ws", () => {
    expect(socketUrl("wss://engine.example/ws", { protocol: "https:", host: "edge.example" })).toBe(
      "wss://engine.example/ws",
    );
    expect(socketUrl(undefined, { protocol: "https:", host: "edge.example" })).toBe(
      "wss://edge.example/ws",
    );
    expect(socketUrl("", { protocol: "http:", host: "localhost:8081" })).toBe(
      "ws://localhost:8081/ws",
    );
  });
});
