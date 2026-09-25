// SGP4 in the browser (spec 0016): an ISS element set propagates to a low earth
// orbit position that moves over a minute; garbage does not.
import { describe, expect, it } from "vitest";
import { ommFromMeta, propagateOmm } from "./satellites-client";

// An ISS (ZARYA) OMM as CelesTrak publishes it (values from a 2026 epoch).
const ISS = {
  OBJECT_NAME: "ISS (ZARYA)",
  OBJECT_ID: "1998-067A",
  EPOCH: "2026-09-22T10:00:00.000000",
  MEAN_MOTION: 15.49,
  ECCENTRICITY: 0.0004,
  INCLINATION: 51.64,
  RA_OF_ASC_NODE: 120.0,
  ARG_OF_PERICENTER: 60.0,
  MEAN_ANOMALY: 300.0,
  EPHEMERIS_TYPE: 0,
  CLASSIFICATION_TYPE: "U",
  NORAD_CAT_ID: 25544,
  ELEMENT_SET_NO: 999,
  REV_AT_EPOCH: 50000,
  BSTAR: 0.0001,
  MEAN_MOTION_DOT: 0.0001,
  MEAN_MOTION_DDOT: 0,
};

describe("propagateOmm", () => {
  it("puts the ISS in low earth orbit and moves it about 460 km a minute", () => {
    const t0 = new Date("2026-09-22T10:30:00Z");
    const a = propagateOmm(ISS, t0);
    const b = propagateOmm(ISS, new Date(t0.getTime() + 60_000));
    expect(a).not.toBeNull();
    expect(b).not.toBeNull();
    if (!a || !b) return;
    expect(a.altKm).toBeGreaterThan(350);
    expect(a.altKm).toBeLessThan(500);
    expect(a.speedKmS).toBeGreaterThan(7);
    expect(a.speedKmS).toBeLessThan(8.2);
    expect(Math.abs(a.latitude)).toBeLessThanOrEqual(52);
    const moved = Math.hypot(b.longitude - a.longitude, b.latitude - a.latitude);
    expect(moved).toBeGreaterThan(2); // degrees in a minute at 7.7 km/s
  });

  it("returns null for a malformed set and reads the set from meta text", () => {
    expect(propagateOmm({ OBJECT_NAME: "junk" }, new Date())).toBeNull();
    expect(propagateOmm(null, new Date())).toBeNull();
    expect(ommFromMeta({ omm: JSON.stringify(ISS) })).toEqual(ISS);
    expect(ommFromMeta({ omm: "{not json" })).toBeNull();
    expect(ommFromMeta(undefined)).toBeNull();
  });
});
