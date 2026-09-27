import { describe, expect, it, vi } from "vitest";
import type { StyleImage } from "maplibre-gl";
import { BASEMAP_IMAGE_ALIASES, BASEMAP_IMAGES_ABSENT, resolveBasemapImage } from "./basemap";

/** A map whose sprite holds `circle_11` (15 x 15, pixel ratio 1), as OpenFreeMap's does. */
function spriteMap() {
  const circle = {
    data: { width: 15, height: 15, data: new Uint8Array(15 * 15 * 4).fill(7) },
    pixelRatio: 1,
    sdf: false,
  } as unknown as StyleImage;
  const addImage = vi.fn();
  const getImage = vi.fn((id: string) => (id === "circle_11" ? circle : undefined));
  return { map: { getImage, addImage } as never, addImage, circle };
}

describe("the dark style's misnamed and absent sprite images", () => {
  it("copies the sprite's circle_11 for the style's circle-11, pixels and metadata", () => {
    const { map, addImage, circle } = spriteMap();
    resolveBasemapImage(map, "circle-11");
    expect(addImage).toHaveBeenCalledWith(
      "circle-11",
      { width: 15, height: 15, data: circle.data.data },
      { pixelRatio: 1, sdf: false },
    );
  });

  it("an absent pattern becomes one transparent pixel", () => {
    const { map, addImage } = spriteMap();
    resolveBasemapImage(map, "wood-pattern");
    expect(addImage).toHaveBeenCalledWith("wood-pattern", {
      width: 1,
      height: 1,
      data: new Uint8Array(4),
    });
  });

  it("leaves every other missing image missing, so MapLibre still warns about it", () => {
    const { map, addImage } = spriteMap();
    resolveBasemapImage(map, "gev-icon-quakes");
    expect(addImage).not.toHaveBeenCalled();
    expect(Object.keys(BASEMAP_IMAGE_ALIASES)).toEqual(["circle-11"]);
    expect([...BASEMAP_IMAGES_ABSENT]).toEqual(["wood-pattern"]);
  });
});
