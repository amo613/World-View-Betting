import { describe, expect, it } from "vitest";
import { clientIp } from "./client-ip";
import { constantEqual, edgeSecrets, fromEdge } from "./edge";

const h = (o: Record<string, string>) => new Headers(o);

describe("the edge secret (spec 0020 contract 3)", () => {
  it("accepts any listed secret and nothing else", () => {
    expect(edgeSecrets(" a1 , b2 ,")).toEqual(["a1", "b2"]);
    expect(edgeSecrets(undefined)).toEqual([]);
    expect(fromEdge(h({ "x-edge-auth": "b2" }), ["a1", "b2"])).toBe(true);
    expect(fromEdge(h({ "x-edge-auth": "b3" }), ["a1", "b2"])).toBe(false);
    expect(fromEdge(h({}), ["a1"])).toBe(false);
    expect(fromEdge(h({ "x-edge-auth": "" }), [])).toBe(false);
    expect(constantEqual("abc", "abc")).toBe(true);
    expect(constantEqual("abc", "abd")).toBe(false);
    expect(constantEqual("ab", "abc")).toBe(false);
    expect(constantEqual("abcd", "abc")).toBe(false);
  });
});

describe("the client address (spec 0020 contract 1)", () => {
  it("trusts X-Real-IP only from the edge", () => {
    expect(clientIp(h({ "x-edge-auth": "s", "x-real-ip": "203.0.113.9" }), ["s"])).toBe(
      "203.0.113.9",
    );
    // A forged X-Real-IP without the secret is ignored: the last forwarded value wins.
    expect(
      clientIp(h({ "x-real-ip": "6.6.6.6", "x-forwarded-for": "6.6.6.6, 198.51.100.7" }), ["s"]),
    ).toBe("198.51.100.7");
    expect(clientIp(h({}), ["s"])).toBe("127.0.0.1");
  });
});

describe("the edge requirement (spec 0020 AC-2, AC-24)", () => {
  const env = { required: true, publicUrl: "https://edge.example.app", secrets: ["s"] };
  it("passes edge traffic and the health check, refuses the API, redirects pages", async () => {
    const { edgeGate } = await import("./edge");
    expect(edgeGate("/", "", h({ "x-edge-auth": "s" }), env)).toEqual({ kind: "pass" });
    expect(edgeGate("/api/health", "", h({}), env)).toEqual({ kind: "pass" });
    expect(edgeGate("/api/markets", "", h({}), env)).toEqual({ kind: "refuse" });
    expect(edgeGate("/", "?market=7", h({ "x-edge-auth": "wrong" }), env)).toEqual({
      kind: "redirect",
      to: "https://edge.example.app/?market=7",
    });
    expect(edgeGate("/embed/market/7", "", h({}), { ...env, publicUrl: undefined })).toEqual({
      kind: "refuse",
    });
    expect(edgeGate("/api/markets", "", h({}), { ...env, required: false })).toEqual({
      kind: "pass",
    });
  });
});
