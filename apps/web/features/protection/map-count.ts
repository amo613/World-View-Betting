// The map class's endpoint count (spec 0020, the map budget): every dynamic, non
// choropleth layer the map can fetch, plus the track and instability endpoints.
import { LAYERS } from "@/features/map/registry";

export const MAP_LAYER_COUNT =
  LAYERS.filter((l) => l.source.kind === "dynamic" && l.archetype !== "choropleth").length + 2;
