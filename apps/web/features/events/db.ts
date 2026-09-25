// The scheduled_events rows (spec 0017 AC-3): upcoming events for the create
// dialog, and the admin's create and correct (the engine reacts to a moved start or
// a cancellation within a minute).
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import type { EventInfo, EventKind, EventStatus } from "./types";

type Row = {
  id: string;
  kind: EventKind;
  title: string;
  subject: string | null;
  starts_at: string | number;
  ends_at: string | number | null;
  latitude: number | null;
  longitude: number | null;
  country: string | null;
  status: EventStatus;
  source: string;
  external_ref: string;
};

const toInfo = (r: Row): EventInfo => ({
  id: r.id,
  kind: r.kind,
  title: r.title,
  subject: r.subject,
  startsAt: Number(r.starts_at),
  endsAt: r.ends_at === null ? null : Number(r.ends_at),
  latitude: r.latitude,
  longitude: r.longitude,
  country: r.country,
  status: r.status,
  source: r.source,
  externalRef: r.external_ref,
});

const COLUMNS = sql`id::text as id, kind::text as kind, title, subject, extract(epoch from starts_at)::bigint as starts_at,
  extract(epoch from ends_at)::bigint as ends_at, latitude, longitude, country, status::text as status, source, external_ref`;

/** Events still ahead (not cancelled), soonest first. */
export async function upcomingEvents(kind: EventKind | null, limit = 50): Promise<EventInfo[]> {
  const rows = (
    await getDb().execute(sql`
      select ${COLUMNS} from scheduled_events
      where starts_at > now() and status in ('scheduled', 'postponed') and (${kind}::text is null or kind::text = ${kind})
      order by starts_at limit ${limit}`)
  ).rows as Row[];
  return rows.map(toInfo);
}

export async function eventById(id: string): Promise<EventInfo | null> {
  const rows = (
    await getDb().execute(sql`select ${COLUMNS} from scheduled_events where id = ${id}::bigint`)
  ).rows as Row[];
  return rows[0] ? toInfo(rows[0]) : null;
}

export interface NewEvent {
  kind: EventKind;
  title: string;
  subject: string | null;
  startsAt: number;
  endsAt: number | null;
  latitude: number | null;
  longitude: number | null;
  country: string | null;
  source: string;
  externalRef: string;
}

export async function createEvent(e: NewEvent): Promise<EventInfo> {
  const rows = (
    await getDb().execute(sql`
      insert into scheduled_events (kind, title, subject, starts_at, ends_at, latitude, longitude, country, source, external_ref, status_checked_at)
      values (${e.kind}::scheduled_event_kind, ${e.title}, ${e.subject}, to_timestamp(${e.startsAt}),
              ${e.endsAt === null ? null : sql`to_timestamp(${e.endsAt})`}, ${e.latitude}, ${e.longitude}, ${e.country}, ${e.source}, ${e.externalRef}, now())
      returning ${COLUMNS}`)
  ).rows as Row[];
  return toInfo(rows[0]!);
}

/** Correct an event: a moved start, a new end or a new status. */
export async function updateEvent(
  id: string,
  patch: { startsAt?: number; endsAt?: number | null; status?: EventStatus },
): Promise<EventInfo | null> {
  const rows = (
    await getDb().execute(sql`
      update scheduled_events set
        starts_at = coalesce(${patch.startsAt === undefined ? null : sql`to_timestamp(${patch.startsAt})`}, starts_at),
        ends_at = ${patch.endsAt === undefined ? sql`ends_at` : patch.endsAt === null ? null : sql`to_timestamp(${patch.endsAt})`},
        status = coalesce(${patch.status ?? null}::scheduled_event_status, status),
        status_checked_at = now()
      where id = ${id}::bigint
      returning ${COLUMNS}`)
  ).rows as Row[];
  return rows[0] ? toInfo(rows[0]) : null;
}
