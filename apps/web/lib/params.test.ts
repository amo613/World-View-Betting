import { describe, expect, it } from "vitest";
import { numberParam } from "./params";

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
