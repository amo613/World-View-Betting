// The radio host allow-list and playability guard (spec 0014 AC-1, AC-5,
// AC-7). Mirrors `apps/engine/src/radio/mod.rs` (`playable`, `host_of`) —
// reference only, not imported (Rust vs TS) — but inverted from a deny list to
// an allow list for the catalog host: the engine only ever calls Radio
// Browser, so only `*.api.radio-browser.info` hosts may be fetched from here,
// an SSRF guard. Station stream URLs (played client direct in <audio>, never
// fetched by our server) are a different, unrestricted host space by design.
export const RADIO_BROWSER_HOST_SUFFIX = "api.radio-browser.info";

/** The host of a URL (between "://" and the next "/" or ":"), lowercased. */
export function hostOf(url: string): string | null {
  const afterScheme = url.split("://")[1];
  if (!afterScheme) return null;
  const host = afterScheme.split(/[/:]/)[0];
  return host ? host.toLowerCase() : null;
}

/** Only an https `*.api.radio-browser.info` host may be called by our catalog
 * proxy (AC-5's SSRF guard, mirrored from the engine's host guard). */
export function isAllowedCatalogHost(url: string): boolean {
  if (!url.toLowerCase().startsWith("https://")) return false;
  const host = hostOf(url);
  if (!host) return false;
  return host === RADIO_BROWSER_HOST_SUFFIX || host.endsWith(`.${RADIO_BROWSER_HOST_SUFFIX}`);
}

/** Only geolocated, https, non-empty stream stations enter the map catalog
 * (AC-1, AC-7): an http stream is mixed content on an https app and is
 * excluded rather than shown broken. */
export function isPlayableStation(station: {
  https: boolean;
  hasGeo: boolean;
  url: string;
}): boolean {
  return station.https && station.hasGeo && station.url.trim().length > 0;
}
