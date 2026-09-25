// Public camera types (spec 0006 AC-11). The catalog itself is ingested by the
// engine (bundled city CCTV plus the keyless open data lists) into the `cameras`
// layer rows; a clicked camera's fields travel in the point's meta, and the
// image loads client direct from the source URL (never re hosted). Cameras are a
// display layer only and never a resolution input.
export type CameraKind = "snapshot" | "hls" | "mjpeg" | "page";

export interface Camera {
  id: string;
  name: string;
  city: string;
  country: string;
  lat: number;
  lon: number;
  /** The public URL, loaded client direct (an <img> snapshot, an HLS stream, or an embed page). */
  url: string;
  kind: CameraKind;
  provider: string;
  /** Per-source licensing note (AC-11). */
  terms: string;
  /** Whether commercial redistribution is permitted (kept for the panel). */
  commercialOk: boolean;
}

const KINDS: readonly CameraKind[] = ["snapshot", "hls", "mjpeg", "page"];

/** A Camera from a clicked feature's meta (the ingest props), or undefined without a URL. */
export function cameraFromMeta(
  meta: Record<string, string | number | null>,
  name: string,
  lat: number,
  lon: number,
): Camera | undefined {
  const url = typeof meta.url === "string" ? meta.url : undefined;
  if (!url) return undefined;
  const kind = (KINDS as readonly string[]).includes(String(meta.kind))
    ? (meta.kind as CameraKind)
    : "snapshot";
  const provider = typeof meta.provider === "string" ? meta.provider : "Public feed";
  return {
    id: String(meta.id ?? meta._key ?? name),
    name,
    city: typeof meta.city === "string" ? meta.city : "",
    country: typeof meta.country === "string" ? meta.country : "",
    lat,
    lon,
    url,
    kind,
    provider,
    terms: typeof meta.terms === "string" ? meta.terms : `${provider} — public feed, display only`,
    commercialOk: true,
  };
}
