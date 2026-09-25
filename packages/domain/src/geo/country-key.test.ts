// The country key rule (spec 0016 click model child); the engine's geo module is
// cross tested with these same cases.
import { describe, expect, it } from "vitest";
import { isoOfFeature, isoOfName } from "./country-key";

describe("isoOfFeature", () => {
  it("prefers ISO_A2_EH, then ISO_A2, then WB_A2", () => {
    expect(isoOfFeature({ ISO_A2_EH: "FR", ISO_A2: "-99", WB_A2: "FR" })).toBe("FR"); // France
    expect(isoOfFeature({ ISO_A2_EH: "NO", ISO_A2: "-99" })).toBe("NO"); // Norway
    expect(isoOfFeature({ ISO_A2_EH: "XK", ISO_A2: "-99" })).toBe("XK"); // Kosovo
    expect(isoOfFeature({ ISO_A2_EH: "TW", ISO_A2: "CN-TW" })).toBe("TW"); // Taiwan
    expect(isoOfFeature({ ISO_A2: "de" })).toBe("DE");
    expect(isoOfFeature({ WB_A2: "UA" })).toBe("UA");
  });

  it("falls back to the committed overrides for the -99 features and to null otherwise", () => {
    expect(isoOfFeature({ ISO_A2_EH: "-99", ISO_A2: "-99", WB_A2: "-99", ADM0_A3: "CYN" })).toBe(
      "XN",
    ); // Northern Cyprus
    expect(isoOfFeature({ ISO_A2_EH: "-99", ISO_A2: "-99", WB_A2: "-99", ADM0_A3: "SOL" })).toBe(
      "XS",
    ); // Somaliland
    expect(isoOfFeature({ ISO_A2_EH: "-99", ADM0_A3: "ZZZ" })).toBeNull();
    expect(isoOfFeature(null)).toBeNull();
  });
});

describe("isoOfName", () => {
  it("accepts ISO2, common names with aliases, and Natural Earth names", () => {
    expect(isoOfName("ua")).toBe("UA");
    expect(isoOfName("Ukraine")).toBe("UA");
    expect(isoOfName("the United States of America")).toBe("US");
    expect(isoOfName("gaza")).toBe("PS");
    const features = [
      { properties: { NAME: "Niger", ISO_A2_EH: "NE" } },
      { properties: { NAME: "Nigeria", ISO_A2_EH: "NG" } },
    ];
    expect(isoOfName("Niger", features)).toBe("NE");
    expect(isoOfName("Nigeria", features)).toBe("NG");
    expect(isoOfName("Atlantis", features)).toBeNull();
  });
});
