// The day and night line (spec 0019 AC-7): the sub solar point from the sun's
// declination and the Greenwich sidereal time (low precision solar formulas, about
// 0.1 degree), and the night side as a polygon closed over the dark pole. Pure.
import type { Feature, Polygon } from "geojson";

const RAD = Math.PI / 180;

/** The point where the sun stands overhead at `date` (lon, lat in degrees). */
export function subSolarPoint(date: Date): { lon: number; lat: number } {
  const d = date.getTime() / 86_400_000 + 2_440_587.5 - 2_451_545.0;
  const g = (357.529 + 0.98560028 * d) * RAD;
  const q = 280.459 + 0.98564736 * d;
  const L = (q + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * RAD;
  const e = (23.439 - 0.00000036 * d) * RAD;
  const dec = Math.asin(Math.sin(e) * Math.sin(L));
  const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L)) / RAD;
  const gmst = (18.697374558 + 24.06570982441908 * d) * 15;
  let lon = (ra - gmst) % 360;
  if (lon > 180) lon -= 360;
  if (lon < -180) lon += 360;
  return { lon, lat: dec / RAD };
}

/** The night side of the Earth at `date`, one vertex every `step` degrees. */
export function nightPolygon(date: Date, step = 2): Feature<Polygon> {
  const sun = subSolarPoint(date);
  // Keep the declination off zero so the tangent stays finite at the equinox.
  const dec = (Math.abs(sun.lat) < 0.01 ? 0.01 : sun.lat) * RAD;
  const ring: [number, number][] = [];
  for (let lon = -180; lon <= 180; lon += step) {
    const lat = Math.atan(-Math.cos((lon - sun.lon) * RAD) / Math.tan(dec)) / RAD;
    ring.push([lon, lat]);
  }
  // In northern summer the south pole is dark, and the other way round.
  const pole = sun.lat > 0 ? -90 : 90;
  ring.push([180, pole], [-180, pole], ring[0] as [number, number]);
  return { type: "Feature", geometry: { type: "Polygon", coordinates: [ring] }, properties: {} };
}
