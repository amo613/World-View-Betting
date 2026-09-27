// Chat history and posting for one room (spec 0013 AC-1, AC-3, AC-4, AC-9,
// AC-12). Both verbs require a signed in user — the whole app is viewable
// logged out, but chat (read and post) is not (AC-2). `room` is "global" or a
// market id; the room is created get-or-create on first open.
import { NextResponse, type NextRequest } from "next/server";
import { getDb } from "@/lib/db";
import { busPublish } from "@/lib/redis";
import { getSessionUser } from "@/features/chat/auth";
import { getOrCreateRoom, insertMessage, listMessages } from "@/features/chat/db";
import { canPostMessage, POST_REJECT_MESSAGES } from "@/features/chat/guard";
import { chatUpdate } from "@/features/chat/live";
import { sampleMessages } from "@/features/chat/sample";
import { displayName, type ChatMessageView } from "@/features/chat/types";
import { protect } from "@/features/protection/protect";

const HISTORY_PAGE_SIZE = 50; // CHAT_HISTORY_PAGE_SIZE

export const GET = protect(
  "public_read",
  async (req: NextRequest, { params }: { params: Promise<{ room: string }> }) => {
    const { room } = await params;
    const db = getDb();
    const user = await getSessionUser(db, req).catch((err: unknown) => {
      console.error("chat/rooms/[room]/messages GET: session lookup failed", err);
      return null;
    });
    if (!user) return NextResponse.json({ error: "sign in to read chat" }, { status: 401 });

    const cursorParam = req.nextUrl.searchParams.get("cursor");
    const cursor = cursorParam && /^\d+$/.test(cursorParam) ? BigInt(cursorParam) : null;

    try {
      const roomRow = await getOrCreateRoom(db, room);
      if (!roomRow) return NextResponse.json({ error: "unknown room" }, { status: 404 });
      const messages = await listMessages(db, BigInt(roomRow.id), cursor, HISTORY_PAGE_SIZE);
      const nextCursor =
        messages.length === HISTORY_PAGE_SIZE ? messages[messages.length - 1]?.id : null;
      return NextResponse.json({ room: roomRow, messages, nextCursor, source: "db" });
    } catch (err) {
      console.error(`chat/rooms/${room}/messages GET: falling back to sample data`, err);
      return NextResponse.json({
        room: {
          id: room,
          type: room === "global" ? "global" : "market",
          marketId: room === "global" ? null : room,
          label: room,
        },
        messages: sampleMessages(room),
        nextCursor: null,
        source: "sample",
      });
    }
  },
);

export const POST = protect(
  "social",
  async (req: NextRequest, { params }: { params: Promise<{ room: string }> }) => {
    const { room } = await params;
    const db = getDb();
    const user = await getSessionUser(db, req).catch((err: unknown) => {
      console.error("chat/rooms/[room]/messages POST: session lookup failed", err);
      return null;
    });
    if (!user) return NextResponse.json({ error: "sign in to post" }, { status: 401 });

    const payload = (await req.json().catch(() => null)) as { body?: unknown } | null;
    const body = typeof payload?.body === "string" ? payload.body : "";

    const check = canPostMessage({ isBanned: user.isBanned, body });
    if (!check.ok) {
      const status = check.reason === "banned" ? 403 : 400;
      return NextResponse.json(
        { error: POST_REJECT_MESSAGES[check.reason], reason: check.reason },
        { status },
      );
    }

    try {
      const roomRow = await getOrCreateRoom(db, room);
      if (!roomRow) return NextResponse.json({ error: "unknown room" }, { status: 404 });
      const message = await insertMessage(db, BigInt(roomRow.id), user.id, body.trim());
      // Live fan out: the same message every viewer of the room receives over the socket.
      const view: ChatMessageView = {
        id: message.id,
        roomId: roomRow.id,
        author: {
          userId: user.id,
          displayName: displayName({ walletPubkey: user.walletPubkey, handle: user.handle }),
        },
        body: body.trim(),
        createdAt: message.createdAt,
        isDeleted: false,
      };
      const live = await busPublish(`room:${room}:chat`, chatUpdate(room, view));
      return NextResponse.json({ ...view, live }, { status: 201 });
    } catch (err) {
      console.error(`chat/rooms/${room}/messages POST failed`, err);
      return NextResponse.json({ error: "could not post message" }, { status: 502 });
    }
  },
  { extra: ["chat_post"] },
);
