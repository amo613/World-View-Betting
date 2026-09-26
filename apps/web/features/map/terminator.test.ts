import { describe, expect, it } from "vitest";
import { nightPolygon, subSolarPoint } from "./terminator";

describe("terminator", () => {
  it("puts the sun over the equator near Greenwich at the March equinox noon", () => {
    const s = subSolarPoint(new Date("2026-03-20T12:00:00Z"));
    expect(Math.abs(s.lat)).toBeLessThan(0.5);
    expect(Math.abs(s.lon)).toBeLessThan(2.5);
  });

  it("puts the sun over the Tropic of Cancer at the June solstice", () => {
    const s = subSolarPoint(new Date("2026-06-21T12:00:00Z"));
    expect(s.lat).toBeGreaterThan(23.2);
    expect(s.lat).toBeLessThan(23.6);
  });

  it("closes the night over the south pole in June and crosses the equator 90 degrees from the sun", () => {
    const date = new Date("2026-06-21T12:00:00Z");
    const ring = nightPolygon(date, 1).geometry.coordinates[0] ?? [];
    expect(ring.some(([, lat]) => lat === -90)).toBe(true);
    const sun = subSolarPoint(date);
    const at = ring.find(([lon]) => Math.round(lon ?? 0) === Math.round(sun.lon + 90));
    // The vertex sits within half a degree of longitude of the crossing; the line is steep there.
    expect(Math.abs(at?.[1] ?? 99)).toBeLessThan(2);
  });
});
