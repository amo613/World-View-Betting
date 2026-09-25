// Signature element: a live mono readout of latitude, longitude, and the nearest
// item. A real instrument, not decoration. The parent positions it in the HUD.
export function Reticle({
  lat,
  lon,
  nearest,
}: {
  lat: number | null;
  lon: number | null;
  nearest?: string | null;
}) {
  const fmt = (n: number | null) => (n === null ? "--.----" : n.toFixed(4));
  return (
    <div className="hud-surface pointer-events-none rounded-control px-2 py-1 font-data text-[11px] tabular-nums text-content-muted">
      <span className="text-signal">◎</span> {fmt(lat)}, {fmt(lon)}
      {nearest ? <span className="ml-2 text-content">· {nearest}</span> : null}
    </div>
  );
}
