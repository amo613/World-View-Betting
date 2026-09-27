import { describe, expect, it } from "vitest";
import { interleave, osintLine } from "./ticker";
import type { OsintEvent } from "./types";

describe("the ticker's OSINT share (spec 0021 AC-12)", () => {
  it("puts one event after every 3 headlines, at most 5", () => {
    const h = Array.from({ length: 20 }, (_, i) => `h${i}`);
    const o = Array.from({ length: 8 }, (_, i) => `o${i}`);
    const out = interleave(h, o);
    expect(out.slice(0, 8)).toEqual(["h0", "h1", "h2", "o0", "h3", "h4", "h5", "o1"]);
    expect(out.filter((l) => l.startsWith("o"))).toHaveLength(5);
    expect(interleave(["a", "b"], ["o"])).toEqual(["a", "b"]);
  });

  it("labels an event OSINT with its camps in the viewer's language", () => {
    const e = {
      title: { en: "Fed cuts rates", de: "Fed senkt die Zinsen" },
      camps: ["us_government", "neutral"],
    } as unknown as OsintEvent;
    expect(osintLine(e, "de")).toBe("OSINT (us government, neutral) · Fed senkt die Zinsen");
    expect(osintLine({ ...e, camps: [] }, "en")).toBe("OSINT · Fed cuts rates");
  });
});
