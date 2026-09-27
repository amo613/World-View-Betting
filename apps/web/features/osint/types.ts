// The OSINT feature's shared values (spec 0021): the fixed database enums as types
// (a test keeps them equal to packages/db), and the event and post shapes the routes,
// the public API, the News panel, the ticker and the map card read. Pure.

export const OSINT_CATEGORIES = [
  "finance",
  "crypto",
  "politics",
  "disaster",
  "tech",
  "news",
  "conflict",
] as const;
export const OSINT_CAMPS = [
  "russia",
  "russia_opposition",
  "ukraine",
  "israel",
  "palestine",
  "iran_axis",
  "iran_opposition",
  "gulf",
  "turkey",
  "sudan_rsf",
  "us_government",
  "western_media",
  "neutral",
  "other",
] as const;
export const OSINT_STATUSES = ["claim", "confirmed", "contradicted"] as const;
export const OSINT_STANCES = ["asserts", "attributes", "refutes"] as const;
export const CHANNEL_STATUSES = ["active", "paused", "removed"] as const;
export const CANDIDATE_STATUSES = ["pending", "approved", "rejected"] as const;

export type OsintCategory = (typeof OSINT_CATEGORIES)[number];
export type OsintCamp = (typeof OSINT_CAMPS)[number];
export type OsintStatus = (typeof OSINT_STATUSES)[number];
export type OsintStance = (typeof OSINT_STANCES)[number];
export type ChannelStatus = (typeof CHANNEL_STATUSES)[number];
export type CandidateStatus = (typeof CANDIDATE_STATUSES)[number];

/** One of up to 5 posts behind an event, as a link (never its text). */
export interface OsintSource {
  channel: string;
  bloc: string;
  camp: OsintCamp;
  stance: OsintStance;
  url: string;
  postedAt: number;
}

export interface OsintEvent {
  id: string;
  category: OsintCategory;
  eventType: string;
  title: { en: string; de: string };
  summary: { en: string; de: string };
  status: OsintStatus;
  disputed: boolean;
  score: number;
  importance: number;
  camps: OsintCamp[];
  channelCount: number;
  place: string | null;
  country: string | null;
  lat: number | null;
  lon: number | null;
  firstPostAt: number;
  lastPostAt: number;
  confirmedAt: number | null;
  sources: OsintSource[];
}

/** A post in the event detail, with its text as posted and translated. */
export interface OsintPost {
  channel: string;
  bloc: string;
  camp: OsintCamp;
  trust: number;
  stance: OsintStance;
  url: string;
  postedAt: number;
  text: { original: string; en: string | null; de: string | null };
  views: number | null;
}

export const isOneOf = <T extends string>(list: readonly T[], v: unknown): v is T =>
  typeof v === "string" && (list as readonly string[]).includes(v);
