// A clicked map point to an event market template (spec 0019 AC-18): each
// resolvable layer opens its template prefilled with the point's subject, one step
// past where it stands now (the next category, the next Kp). Pure, no I/O.
import type { ClickedFeature } from "../map/fusion";
import { OFAC_PROGRAMS, type EventTemplateId } from "./events";

export interface EventPreset {
  template: EventTemplateId;
  values: Record<string, string>;
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** The template and values a clicked point opens, or null when its layer has none. */
export function eventPreset(f: ClickedFeature): EventPreset | null {
  const m = f.meta ?? {};
  const at = { lat: f.latitude.toFixed(4), lon: f.longitude.toFixed(4) };
  switch (f.layerId) {
    case "cyclones": {
      const storm = str(m.storm);
      if (!storm) return null;
      const next = clamp(Math.floor(num(m.category) ?? 0) + 1, 1, 5);
      return { template: "hazard_storm", values: { storm, category: String(next) } };
    }
    case "aurora": {
      const next = clamp(Math.floor(num(m.kp) ?? 3) + 1, 4, 9);
      return { template: "hazard_kp", values: { kp: String(next) } };
    }
    case "power_prices": {
      const zone = str(m.zone);
      return zone ? { template: "energy_negative", values: { zone, ahead: "1" } } : null;
    }
    case "launches": {
      const launch = str(m.launch_id);
      const net = str(m.net);
      const netS = net ? Math.floor(Date.parse(net) / 1000) : NaN;
      if (!launch || !Number.isFinite(netS)) return null;
      return {
        template: "launch_liftoff",
        values: { launch, name: f.name, net: String(netS), ...at },
      };
    }
    case "outbreaks": {
      const keyword = (str(m.place) ?? str(m.disease) ?? "").slice(0, 40);
      return keyword ? { template: "who_outbreak", values: { keyword, ...at } } : null;
    }
    case "sanctions": {
      const action = (str(m.action) ?? "").toLowerCase();
      const program =
        OFAC_PROGRAMS.find((p) => action.includes(p.value.toLowerCase()))?.value ??
        OFAC_PROGRAMS[0]!.value;
      return { template: "ofac_designations", values: { program } };
    }
    case "gps_jam": {
      const cell = str(m.cell)?.split(",");
      const share = num(m.share_pct) ?? 0;
      if (!cell || cell.length !== 2) return null;
      const next = clamp(Math.ceil((share + 1) / 5) * 5, 10, 90);
      return {
        template: "gps_jam",
        values: { cell_lat: cell[0]!, cell_lon: cell[1]!, share: String(next) },
      };
    }
    case "ground_stops": {
      const airport = str(m.airport);
      return airport ? { template: "ground_stop", values: { airport } } : null;
    }
    default:
      return null;
  }
}
