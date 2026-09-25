import { describe, expect, it } from "vitest";
import { parseTrack, trackKey } from "./track";

describe("parseTrack", () => {
  it("keeps the points inside the window, oldest first, and skips junk", () => {
    const raw = ["100,1.5,2.5", "300,1.7,2.7", "bad", "200,1.6,2.6", "50,1.0,2.0", "400,x,2"];
    expect(parseTrack(raw, 60)).toEqual([
      { t: 100, longitude: 1.5, latitude: 2.5 },
      { t: 200, longitude: 1.6, latitude: 2.6 },
      { t: 300, longitude: 1.7, latitude: 2.7 },
    ]);
  });

  it("returns nothing when every point is older than the window", () => {
    expect(parseTrack(["10,1,2"], 10)).toEqual([]);
  });

  it("keys a track like the engine", () => {
    expect(trackKey("ships", "636012345")).toBe("track:ships:636012345");
  });
});
