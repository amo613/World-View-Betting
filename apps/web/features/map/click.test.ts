import { describe, expect, it } from "vitest";
import { CARD_MIN_HEIGHT, cardMaxHeight, popupAnchor, resolveClick } from "./click";
import type { ClickedFeature } from "./fusion";

const plane: ClickedFeature = {
  layerId: "flights",
  name: "EJA458",
  longitude: 2,
  latitude: 48,
  isBin: false,
  meta: { callsign: "EJA458" },
};
const bin: ClickedFeature = {
  layerId: "fires",
  name: "40 events",
  longitude: 2,
  latitude: 48,
  isBin: true,
  binCount: 40,
};
const france = { iso: "FR", name: "France" };

describe("click order (spec 0016 AC-14, AC-15)", () => {
  it("a data feature under the cursor opens a card even over a country", () => {
    expect(resolveClick([plane], france)).toEqual({ kind: "card", feature: plane });
  });
  it("a bin expands instead of opening a card", () => {
    expect(resolveClick([null, bin], france)).toEqual({ kind: "expand", feature: bin });
  });
  it("with no data feature the country polygon opens the brief, instability layer or not", () => {
    expect(resolveClick([], france)).toEqual({ kind: "country", country: france });
    expect(resolveClick([null], france)).toEqual({ kind: "country", country: france });
  });
  it("nothing under the cursor is a close", () => {
    expect(resolveClick([], null)).toEqual({ kind: "none" });
  });
});

describe("card anchor never covers its point (AC-15a)", () => {
  const vp = { width: 1000, height: 800 };
  it("hangs below a point in the top half and sits above one in the bottom half", () => {
    expect(popupAnchor({ x: 500, y: 100 }, vp)).toBe("top");
    expect(popupAnchor({ x: 500, y: 700 }, vp)).toBe("bottom");
  });
  it("flips toward the inside near the side edges", () => {
    expect(popupAnchor({ x: 50, y: 100 }, vp)).toBe("top-left");
    expect(popupAnchor({ x: 950, y: 700 }, vp)).toBe("bottom-right");
  });
  it("stays between the HUD bars and scrolls when the space is short", () => {
    // Below a point at y 449 of 900: 900 - 104 - 449 - 24.
    expect(cardMaxHeight({ y: 449 }, "top", 900)).toBe(323);
    // Above a point at y 700 of 800: 700 - 44 - 24.
    expect(cardMaxHeight({ y: 700 }, "bottom-right", 800)).toBe(632);
    expect(cardMaxHeight({ y: 60 }, "bottom", 800)).toBe(CARD_MIN_HEIGHT);
  });
});
