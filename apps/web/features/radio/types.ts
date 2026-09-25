// Radio stations module view types (spec 0014). No new Postgres table: the
// catalog is a cache the engine (or, until that is wired, this feature's own
// small fetch-and-cache) keeps in front of the Radio Browser API.

export interface Station {
  uuid: string;
  name: string;
  country: string;
  /** The resolved stream url; always re-checked for https before play (AC-7). */
  url: string;
  favicon: string | null;
  lat: number;
  lon: number;
  hasGeo: boolean;
  https: boolean;
  codec?: string;
  bitrate?: number;
}

export interface StationCluster {
  lat: number;
  lon: number;
  count: number;
}

export interface NearStation {
  station: Station;
  distanceKm: number;
}

export type PlayerState = "idle" | "loading" | "playing" | "paused" | "error";
