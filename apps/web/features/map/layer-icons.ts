// One glyph per layer (Phosphor, design.md: no emoji) and the layer presets
// (spec 0019 AC-7), shared by the layer list and the legend.
import {
  AirplaneTilt,
  Anchor,
  ArrowsInLineHorizontal,
  Boat,
  ChartLineUp,
  CloudLightning,
  Crosshair,
  Eye,
  Fire,
  Hurricane,
  Mountains,
  Newspaper,
  Path,
  Pipe,
  Planet,
  PlugsConnected,
  Radioactive,
  ShieldStar,
  Siren,
  Sparkle,
  VideoCamera,
  WarningDiamond,
  Waveform,
  Wind,
  type Icon,
} from "@phosphor-icons/react";
import type { LayerId } from "./registry";

export const LAYER_ICONS: Record<LayerId, Icon> = {
  conflict: Crosshair,
  quakes: Waveform,
  fires: Fire,
  flights: AirplaneTilt,
  ships: Boat,
  news: Newspaper,
  instability: WarningDiamond,
  cables: PlugsConnected,
  pipelines: Pipe,
  trade_routes: Path,
  chokepoints: ArrowsInLineHorizontal,
  ports: Anchor,
  bases: ShieldStar,
  nuclear: Radioactive,
  intel: Eye,
  cameras: VideoCamera,
  volcanoes: Mountains,
  storms: CloudLightning,
  cyclones: Hurricane,
  disasters: Siren,
  aurora: Sparkle,
  airquality: Wind,
  satellites: Planet,
  quotes: ChartLineUp,
};

/** The CSS color of a layer's RGBA base color. */
export const layerRgb = (c: readonly number[]): string => `rgb(${c.slice(0, 3).join(",")})`;

export const PRESETS: { label: string; layers: LayerId[] }[] = [
  { label: "Conflict", layers: ["conflict", "instability", "news", "bases", "intel"] },
  {
    label: "Hazards",
    layers: ["disasters", "quakes", "fires", "volcanoes", "cyclones", "storms", "aurora"],
  },
  { label: "Traffic", layers: ["flights", "ships", "chokepoints", "ports", "trade_routes"] },
  { label: "Economy", layers: ["cables", "pipelines", "chokepoints", "ports", "trade_routes"] },
  { label: "Markets", layers: ["news"] },
];
