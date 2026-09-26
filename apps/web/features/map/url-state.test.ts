import { describe, expect, it } from "vitest";
import { readUrlState, writeUrlState } from "./url-state";

describe("url state", () => {
  it("round trips the market, country, section, layers and view", () => {
    const q = writeUrlState({
      market: "4503599627370795",
      country: "DE",
      nav: "portfolio",
      left: "layers",
      layers: ["conflict", "quakes"],
      view: { lon: 13.4049, lat: 52.52, zoom: 4.25 },
    });
    expect(q).toBe(
      "?market=4503599627370795&country=DE&nav=portfolio&left=layers&layers=conflict,quakes&view=13.40,52.52,4.3",
    );
    expect(readUrlState(q)).toEqual({
      market: "4503599627370795",
      country: "DE",
      nav: "portfolio",
      left: "layers",
      layers: ["conflict", "quakes"],
      view: { lon: 13.4, lat: 52.52, zoom: 4.3 },
    });
  });

  it("drops what it does not know and keeps an empty layer list", () => {
    expect(
      readUrlState("?market=abc&country=Germany&nav=admin&layers=conflict,nope,&view=200,0,3"),
    ).toEqual({ layers: ["conflict"] });
    expect(readUrlState("?layers=")).toEqual({ layers: [] });
    expect(writeUrlState({})).toBe("");
  });
});
