// The OSINT reads (spec 0021 API surface) behind /api/osint/events, the public API,
// the MCP tool and the ticker: events newest activity first with up to 5 source links,
// and one event with its posts. The engine is the only writer.
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import type { EventFilter } from "./filter";
import type { OsintEvent, OsintPost, OsintSource } from "./types";

/** Sources shown per event (map card, feed, public API). */
export const SOURCES = 5;

interface EventRow {
  id: string | number;
  category: OsintEvent["category"];
  event_type: string;
  title_en: string;
  title_de: string;
  summary_en: string;
  summary_de: string;
  status: OsintEvent["status"];
  disputed: boolean;
  score: number;
  importance: number;
  camps: OsintEvent["camps"];
  channel_count: number;
  place: string | null;
  country: string | null;
  lat: number | null;
  lon: number | null;
  first_post_at: string | number;
  last_post_at: string | number;
  confirmed_at: string | number | null;
  cursor: string;
  sources: (Omit<OsintSource, "postedAt"> & { postedAt: string | number })[];
}

const round = (n: number) => Math.round(n * 100) / 100;

function toEvent(r: EventRow): OsintEvent {
  return {
    id: String(r.id),
    category: r.category,
    eventType: r.event_type,
    title: { en: r.title_en, de: r.title_de },
    summary: { en: r.summary_en, de: r.summary_de },
    status: r.status,
    disputed: r.disputed,
    score: round(r.score),
    importance: round(r.importance),
    camps: r.camps,
    channelCount: r.channel_count,
    place: r.place,
    country: r.country?.trim() || null,
    lat: r.lat,
    lon: r.lon,
    firstPostAt: Number(r.first_post_at),
    lastPostAt: Number(r.last_post_at),
    confirmedAt: r.confirmed_at === null ? null : Number(r.confirmed_at),
    sources: r.sources.map((s) => ({ ...s, postedAt: Number(s.postedAt) })),
  };
}

const EVENT_COLUMNS = sql`
  e.id, e.category::text as category, e.event_type, e.title_en, e.title_de, e.summary_en, e.summary_de,
  e.status::text as status, e.disputed, e.score::float8 as score, e.importance::float8 as importance,
  e.camps::text[] as camps, e.channel_count, e.place, e.country, e.latitude as lat, e.longitude as lon,
  extract(epoch from e.first_post_at)::bigint as first_post_at, extract(epoch from e.last_post_at)::bigint as last_post_at,
  extract(epoch from e.confirmed_at)::bigint as confirmed_at, extract(epoch from e.last_post_at)::text as cursor,
  coalesce((
    select json_agg(s) from (
      select c.handle as channel, c.bloc, c.camp::text as camp, p.stance::text as stance,
             'https://t.me/' || c.handle || '/' || p.tg_post_id as url, extract(epoch from p.posted_at)::bigint as "postedAt"
      from osint_posts p join osint_channels c on c.id = p.channel_id
      where p.event_id = e.id
      order by (p.stance = 'asserts') desc, c.trust desc, p.posted_at
      limit ${SOURCES}
    ) s
  ), '[]'::json) as sources`;

/** Events matching the filter, by (last post, id) newest first; `next` continues. */
export async function listOsintEvents(
  f: EventFilter,
): Promise<{ events: OsintEvent[]; next: string | null }> {
  const rows = (
    await getDb().execute(sql`
      select ${EVENT_COLUMNS}
      from osint_events e
      where (${f.category}::text is null or e.category::text = ${f.category})
        and (${f.camp}::text is null or ${f.camp}::text = any(e.camps::text[]))
        and (${f.status}::text is null or e.status::text = ${f.status})
        and (${f.minScore}::float8 is null or e.score >= ${f.minScore})
        and (${f.minImportance}::float8 is null or e.importance >= ${f.minImportance})
        and (${f.country}::text is null or e.country = ${f.country})
        and (${f.sinceHours}::int is null or e.last_post_at > now() - make_interval(hours => ${f.sinceHours}::int))
        and (${f.before?.at ?? null}::numeric is null
             or (e.last_post_at, e.id) < ('epoch'::timestamptz + ${f.before?.at ?? null}::numeric * interval '1 second', ${f.before?.id ?? null}::bigint))
      order by e.last_post_at desc, e.id desc
      limit ${f.limit + 1}`)
  ).rows as unknown as EventRow[];
  const page = rows.slice(0, f.limit);
  const last = page[page.length - 1];
  return {
    events: page.map(toEvent),
    next: rows.length > f.limit && last ? `${last.cursor}:${String(last.id)}` : null,
  };
}

interface PostRow {
  channel: string;
  bloc: string;
  camp: OsintPost["camp"];
  trust: number;
  stance: OsintPost["stance"];
  url: string;
  posted_at: string | number;
  original: string;
  en: string | null;
  de: string | null;
  views: number | null;
}

/** One event with every post behind it (trust and translations); null when unknown. */
export async function osintEvent(
  id: string,
): Promise<(OsintEvent & { posts: OsintPost[] }) | null> {
  if (!/^\d{1,20}$/.test(id)) return null;
  const db = getDb();
  const [row] = (
    await db.execute(sql`select ${EVENT_COLUMNS} from osint_events e where e.id = ${id}::bigint`)
  ).rows as unknown as EventRow[];
  if (!row) return null;
  const posts = (
    await db.execute(sql`
      select c.handle as channel, c.bloc, c.camp::text as camp, c.trust::float8 as trust, p.stance::text as stance,
             'https://t.me/' || c.handle || '/' || p.tg_post_id as url, extract(epoch from p.posted_at)::bigint as posted_at,
             p.text as original, p.text_en as en, p.text_de as de, p.views
      from osint_posts p join osint_channels c on c.id = p.channel_id
      where p.event_id = ${id}::bigint
      order by p.posted_at`)
  ).rows as unknown as PostRow[];
  return {
    ...toEvent(row),
    posts: posts.map((p) => ({
      channel: p.channel,
      bloc: p.bloc,
      camp: p.camp,
      trust: round(p.trust),
      stance: p.stance,
      url: p.url,
      postedAt: Number(p.posted_at),
      text: { original: p.original, en: p.en, de: p.de },
      views: p.views,
    })),
  };
}
