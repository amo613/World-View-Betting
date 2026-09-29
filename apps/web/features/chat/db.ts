// Postgres access for chat (spec 0013): rooms, history, posting, reporting,
// and the read models behind the global ticker and the "for you" candidates.
// Kept apart from the route handlers so the HTTP layer stays thin (Clean
// Architecture: this is the adapter, `ranking.ts`/`guard.ts`/`tombstone.ts`
// are the pure domain). Every function takes a `Database` rather than
// importing the singleton, so the wiring stays inverted (lib/db.ts decides
// which pool, this module just uses one).
import { and, desc, eq, isNotNull, lt } from "drizzle-orm";
import { fromE6 } from "@gev/domain/program";
import {
  chatMessages,
  chatReports,
  chatRooms,
  markets,
  positions,
  trades,
  users,
  type Database,
} from "@gev/db";
import type { FeedCandidate } from "./ranking";
import { TICKER_LARGE_TRADE_MIN_USD } from "./ranking";
import { displayName, type ChatMessageView, type ChatRoom, type TickerItem } from "./types";

/** A market opened by a script or the keeper before its factory row lands has an
 * empty question; the feed and ticker then name it by id (lib/markets.ts does the same). */
const marketTitle = (question: string | null | undefined, id: string): string =>
  question && question.trim() ? question : `Market #${id}`;

export async function listRooms(db: Database): Promise<ChatRoom[]> {
  const rows = await db
    .select({
      id: chatRooms.id,
      type: chatRooms.type,
      marketId: chatRooms.marketId,
      question: markets.question,
    })
    .from(chatRooms)
    .leftJoin(markets, eq(chatRooms.marketId, markets.id))
    .orderBy(chatRooms.id);

  return rows.map((r) => ({
    id: r.id.toString(),
    type: r.type,
    marketId: r.marketId ? r.marketId.toString() : null,
    label: r.type === "global" ? "Global" : marketTitle(r.question, r.marketId?.toString() ?? ""),
  }));
}

/** Room key is "global" or a market id. Gets the room or creates it on first
 * open (AC-1); the unique index on (type, market_id) makes a concurrent
 * create safe (insert conflicts, then re-select). Returns null for a
 * malformed key or an unknown market. Split into two branches (rather than a
 * single `marketId: bigint | null`) so Drizzle's `eq()` — which, correctly,
 * never accepts a literal `null` (SQL `=` cannot match NULL) — only ever sees
 * a real `bigint` on the market side. */
export async function getOrCreateRoom(db: Database, roomKey: string): Promise<ChatRoom | null> {
  if (roomKey === "global") {
    const where = eq(chatRooms.type, "global");
    const existing = await db.select().from(chatRooms).where(where).limit(1);
    if (existing[0]) return toRoom(existing[0], roomKey);

    await db.insert(chatRooms).values({ type: "global" }).onConflictDoNothing();
    const after = await db.select().from(chatRooms).where(where).limit(1);
    return after[0] ? toRoom(after[0], roomKey) : null;
  }

  if (!/^\d+$/.test(roomKey)) return null; // not "global" and not a numeric market id
  // The room key is the on chain market id (`markets.market_id`, what the UI knows);
  // a room row points at the markets row (`markets.id`).
  const market = await db
    .select({ id: markets.id })
    .from(markets)
    .where(eq(markets.marketId, roomKey))
    .limit(1);
  if (!market[0]) return null; // no such market, refuse to create a room for it
  const marketId = market[0].id;
  const where = and(eq(chatRooms.type, "market"), eq(chatRooms.marketId, marketId));

  const existing = await db.select().from(chatRooms).where(where).limit(1);
  if (existing[0]) return toRoom(existing[0], roomKey);

  await db.insert(chatRooms).values({ type: "market", marketId }).onConflictDoNothing();
  const after = await db.select().from(chatRooms).where(where).limit(1);
  return after[0] ? toRoom(after[0], roomKey) : null;
}

function toRoom(
  row: { id: bigint; type: "global" | "market"; marketId: bigint | null },
  fallbackKey: string,
): ChatRoom {
  return {
    id: row.id.toString(),
    type: row.type,
    marketId: row.type === "market" ? fallbackKey : null,
    label: row.type === "global" ? "Global" : `Market ${fallbackKey}`,
  };
}

export async function listMessages(
  db: Database,
  roomId: bigint,
  cursor: bigint | null,
  limit: number,
): Promise<ChatMessageView[]> {
  const rows = await db
    .select({
      id: chatMessages.id,
      roomId: chatMessages.roomId,
      body: chatMessages.body,
      createdAt: chatMessages.createdAt,
      isDeleted: chatMessages.isDeleted,
      userId: users.id,
      walletPubkey: users.walletPubkey,
      handle: users.handle,
    })
    .from(chatMessages)
    .innerJoin(users, eq(chatMessages.userId, users.id))
    .where(
      and(
        eq(chatMessages.roomId, roomId),
        eq(chatMessages.isDeleted, false),
        cursor ? lt(chatMessages.id, cursor) : undefined,
      ),
    )
    .orderBy(desc(chatMessages.id))
    .limit(limit);

  return rows.map((r) => ({
    id: r.id.toString(),
    roomId: r.roomId.toString(),
    author: {
      userId: r.userId,
      displayName: displayName({ walletPubkey: r.walletPubkey, handle: r.handle }),
    },
    body: r.body,
    createdAt: r.createdAt.toISOString(),
    isDeleted: r.isDeleted,
  }));
}

export async function insertMessage(
  db: Database,
  roomId: bigint,
  userId: string,
  body: string,
): Promise<{ id: string; createdAt: string }> {
  const inserted = await db
    .insert(chatMessages)
    .values({ roomId, userId, body })
    .returning({ id: chatMessages.id, createdAt: chatMessages.createdAt });
  const row = inserted[0];
  if (!row) throw new Error("chat message insert returned no row");
  return { id: row.id.toString(), createdAt: row.createdAt.toISOString() };
}

export type ReportOutcome = { ok: true; id: string } | { ok: false; reason: "duplicate" };

/** Persists a report (AC-10). `chat_reports` has a unique (message_id,
 * reporter_user_id) index; a second report from the same user is a 409, not a
 * crash. */
export async function reportMessage(
  db: Database,
  messageId: bigint,
  reporterUserId: string,
  reason: string | null,
): Promise<ReportOutcome> {
  try {
    const inserted = await db
      .insert(chatReports)
      .values({ messageId, reporterUserId, reason })
      .returning({ id: chatReports.id });
    const row = inserted[0];
    if (!row) throw new Error("chat report insert returned no row");
    return { ok: true, id: row.id.toString() };
  } catch (err) {
    if (isUniqueViolation(err)) return { ok: false, reason: "duplicate" };
    throw err;
  }
}

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: unknown }).code === "23505"
  );
}

/** A ranking candidate plus the display title the pure ranker does not need
 * (title is a view concern, kept out of `FeedCandidate` so it mirrors the
 * engine reference's plain `Candidate`). */
export type FeedCandidateView = FeedCandidate & { title: string };

/** One open market as the "for you" query reads it. */
export interface TrendingRow {
  /** The mirror's own row id (`markets.id`), what positions and trades point at. */
  id: bigint;
  /** The on chain market id (`markets.market_id`), what the UI opens a market by. */
  chainId: string | null;
  question: string | null;
  category: string | null;
  createdAt: Date;
  volume: string | null;
}

/** The ranker's candidates from the rows: every trending market, full affinity for
 * the ones the viewer holds or traded (matched on the mirror's row id), each keyed
 * and linked by its on chain id, since that is the id the market list, the map pins
 * and the popup select by. A row without a chain id (not opened yet) is left out. */
export function toFeedCandidates(
  trending: readonly TrendingRow[],
  ownedRowIds: ReadonlySet<string>,
): FeedCandidateView[] {
  return trending.flatMap((m) => {
    if (!m.chainId) return [];
    const owned = ownedRowIds.has(m.id.toString());
    return [
      {
        id: `market:${m.chainId}`,
        marketId: m.chainId,
        title: marketTitle(m.question, m.chainId),
        source: owned ? "held" : "trending",
        category: m.category,
        createdAt: Math.floor(m.createdAt.getTime() / 1_000),
        affinity: owned ? 1 : 0,
        impact: Number(m.volume ?? "0"),
        velocity: 0,
      },
    ];
  });
}

/** Candidate markets for the "for you" ranker (AC-8): the user's held/traded
 * markets score full affinity, everything else is a trending candidate scored
 * by volume. Held and traded match the wallet, the identity of every mirror row
 * (spec 0016: the engine never sees a Privy id, so `user_id` stays empty there).
 * Tracer Bullet scope: category/region-match candidates and a real velocity
 * signal are the next thickening pass (spec 0013 build plan step 7). */
export async function feedCandidatesForUser(
  db: Database,
  wallet: string,
  limit = 50,
): Promise<FeedCandidateView[]> {
  const [held, traded, trending] = await Promise.all([
    db
      .selectDistinct({ marketId: positions.marketId })
      .from(positions)
      .where(eq(positions.walletPubkey, wallet)),
    db
      .selectDistinct({ marketId: trades.marketId })
      .from(trades)
      .where(eq(trades.walletPubkey, wallet)),
    db
      .select({
        id: markets.id,
        chainId: markets.marketId,
        question: markets.question,
        category: markets.category,
        createdAt: markets.createdAt,
        volume: markets.totalVolume,
      })
      .from(markets)
      .where(eq(markets.status, "open"))
      .orderBy(desc(markets.totalVolume))
      .limit(limit),
  ]);
  const ownedRowIds = new Set<string>([...held, ...traded].map((r) => r.marketId.toString()));
  return toFeedCandidates(trending, ownedRowIds);
}

/** The global activity ticker (AC-7): new markets and large trades, newest
 * first, capped. Resolutions join in once a market resolves. */
export async function globalTickerItems(
  db: Database,
  minLargeTradeUsd = TICKER_LARGE_TRADE_MIN_USD,
  limit = 20,
): Promise<TickerItem[]> {
  const [recentMarkets, recentTrades] = await Promise.all([
    db
      .select({
        chainId: markets.marketId,
        question: markets.question,
        createdAt: markets.createdAt,
      })
      .from(markets)
      .where(isNotNull(markets.marketId))
      .orderBy(desc(markets.createdAt))
      .limit(limit),
    db
      .select({
        id: trades.id,
        chainId: markets.marketId,
        cost: trades.cost,
        createdAt: trades.createdAt,
        question: markets.question,
      })
      .from(trades)
      .innerJoin(markets, eq(trades.marketId, markets.id))
      .orderBy(desc(trades.createdAt))
      .limit(limit * 3),
  ]);

  const items: TickerItem[] = [
    ...recentMarkets.flatMap((m) =>
      m.chainId
        ? [
            {
              id: `market:${m.chainId}`,
              kind: "new_market" as const,
              marketId: m.chainId,
              title: `New market: ${marketTitle(m.question, m.chainId)}`,
              at: m.createdAt.toISOString(),
            },
          ]
        : [],
    ),
    ...recentTrades
      .map((t) => ({ ...t, usd: fromE6(t.cost ?? "0") }))
      .flatMap((t) =>
        t.chainId && t.usd >= minLargeTradeUsd
          ? [
              {
                id: `trade:${t.id.toString()}`,
                kind: "large_trade" as const,
                marketId: t.chainId,
                title: `Large trade on ${marketTitle(t.question, t.chainId)}`,
                at: t.createdAt.toISOString(),
                amountUsd: t.usd,
              },
            ]
          : [],
      ),
  ];

  return items.sort((a, b) => b.at.localeCompare(a.at)).slice(0, limit);
}
