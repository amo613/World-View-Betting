import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LAYER_REFRESH_MS, refreshTicks } from "./refresh";

/** A document stand in: the visibility state plus the visibilitychange event. */
function fakeDoc(initial: DocumentVisibilityState) {
  const target = new EventTarget();
  const doc = {
    visibilityState: initial,
    addEventListener: target.addEventListener.bind(target),
    removeEventListener: target.removeEventListener.bind(target),
    set(state: DocumentVisibilityState) {
      doc.visibilityState = state;
      target.dispatchEvent(new Event("visibilitychange"));
    },
  };
  return doc;
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("the map refresh clock", () => {
  it("ticks every interval while the tab is visible", () => {
    const tick = vi.fn();
    refreshTicks(tick, LAYER_REFRESH_MS, fakeDoc("visible") as unknown as Document);
    vi.advanceTimersByTime(LAYER_REFRESH_MS - 1);
    expect(tick).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(tick).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(LAYER_REFRESH_MS * 3);
    expect(tick).toHaveBeenCalledTimes(4);
  });

  it("pauses while hidden and catches up once when the tab shows again", () => {
    const tick = vi.fn();
    const doc = fakeDoc("visible");
    refreshTicks(tick, LAYER_REFRESH_MS, doc as unknown as Document);
    doc.set("hidden");
    vi.advanceTimersByTime(LAYER_REFRESH_MS * 10);
    expect(tick).not.toHaveBeenCalled();
    doc.set("visible");
    expect(tick).toHaveBeenCalledTimes(1);
    // A second "visible" without a hidden in between is no new catch up.
    doc.set("visible");
    expect(tick).toHaveBeenCalledTimes(1);
  });

  it("stops for good once stopped", () => {
    const tick = vi.fn();
    const doc = fakeDoc("visible");
    const stop = refreshTicks(tick, LAYER_REFRESH_MS, doc as unknown as Document);
    stop();
    vi.advanceTimersByTime(LAYER_REFRESH_MS * 5);
    doc.set("hidden");
    doc.set("visible");
    expect(tick).not.toHaveBeenCalled();
  });
});
