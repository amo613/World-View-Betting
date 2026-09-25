// Scheduled events (spec 0017 AC-3): what a scheduled_event market rides on. Their
// start drives trading close (5 minutes before) and their status the cancel rule.
export const EVENT_KINDS = [
  "speech",
  "press_conference",
  "match",
  "race",
  "data_release",
  "legislative_session",
  "poll_publication",
  "other",
] as const;
export type EventKind = (typeof EVENT_KINDS)[number];
export const EVENT_STATUSES = ["scheduled", "live", "finished", "cancelled", "postponed"] as const;
export type EventStatus = (typeof EVENT_STATUSES)[number];

export interface EventInfo {
  id: string;
  kind: EventKind;
  title: string;
  /** Who speaks or plays ("Donald Trump"); the speaker a mention market counts. */
  subject: string | null;
  startsAt: number;
  endsAt: number | null;
  latitude: number | null;
  longitude: number | null;
  country: string | null;
  status: EventStatus;
  /** Where the event row comes from (openligadb, espn, mlb, nhl, fred, admin) and its id there. */
  source: string;
  externalRef: string;
}

/** Trading on an event market closes this long before the event starts (AC-3). */
export const EVENT_CLOSE_BUFFER_SECS = 300;
/** A speech without a known end is taken to last two hours. */
export const DEFAULT_EVENT_SECS = 2 * 3_600;
export const eventEnd = (e: Pick<EventInfo, "startsAt" | "endsAt">): number =>
  e.endsAt ?? e.startsAt + DEFAULT_EVENT_SECS;
