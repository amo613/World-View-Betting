// The client's 429 handling (spec 0020 AC-18).
import { describe, expect, it, vi } from "vitest";
import { backgroundFetch, retryAfterSecs } from "./backoff";

const limited = (after: string | null) =>
  new Response(JSON.stringify({ error: "rate_limited" }), {
    status: 429,
    headers: after === null ? {} : { "retry-after": after },
  });

describe("retryAfterSecs", () => {
  it("reads the header, rounds up, clamps to 1 to 60, and ignores other statuses", () => {
    expect(retryAfterSecs(limited("7"))).toBe(7);
    expect(retryAfterSecs(limited("0.2"))).toBe(1);
    expect(retryAfterSecs(limited("999"))).toBe(60);
    expect(retryAfterSecs(limited(null))).toBe(1);
    expect(retryAfterSecs(limited("soon"))).toBe(1);
    expect(retryAfterSecs(new Response("", { status: 503 }))).toBeNull();
  });
});

describe("backgroundFetch", () => {
  it("waits Retry-After and tries again until it gets through", async () => {
    vi.useFakeTimers();
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(limited("2"))
      .mockResolvedValueOnce(new Response("ok"));
    const p = backgroundFetch("/api/markets", undefined, fetcher);
    await vi.advanceTimersByTimeAsync(1_999);
    expect(fetcher).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(await (await p).text()).toBe("ok");
    expect(fetcher).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });

  it("gives up after two retries and returns the 429 for the caller to ignore", async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => limited("1"));
    const p = backgroundFetch("/api/markets", undefined, fetcher);
    await vi.advanceTimersByTimeAsync(2_000);
    expect((await p).status).toBe(429);
    expect(fetcher).toHaveBeenCalledTimes(3);
    vi.useRealTimers();
  });

  it("an abort during the wait rejects and stops", async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(limited("30"));
    const controller = new AbortController();
    const p = backgroundFetch("/api/map/quakes", { signal: controller.signal }, fetcher);
    const caught = p.catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(10);
    controller.abort();
    expect(await caught).toBeDefined();
    expect(fetcher).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it("passes any other answer straight through", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response("", { status: 500 }));
    expect((await backgroundFetch("/x", undefined, fetcher)).status).toBe(500);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
