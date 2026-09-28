import { describe, expect, it } from "vitest";
import { numberParam, parseCursor } from "./params";

describe("numberParam", () => {
  it("is NaN for a missing or blank value, never 0", () => {
    const sp = new URLSearchParams("lat=&lon=10.5&zero=0&bad=abc");
    expect(numberParam(sp, "missing")).toBeNaN();
    expect(numberParam(sp, "lat")).toBeNaN();
    expect(numberParam(sp, "lon")).toBe(10.5);
    expect(numberParam(sp, "zero")).toBe(0);
    expect(numberParam(sp, "bad")).toBeNaN();
  });
});

describe("parseCursor", () => {
  it("reads <epoch>:<id> with or without microseconds", () => {
    expect(parseCursor("1790541416.000123:33")).toEqual({ at: "1790541416.000123", id: "33" });
    expect(parseCursor("1790541416:5")).toEqual({ at: "1790541416", id: "5" });
    for (const bad of ["", "yesterday", "17:ab", "1.2.3:4", "1790541416.1234567:1"])
      expect(parseCursor(bad), bad).toBeNull();
  });
});
