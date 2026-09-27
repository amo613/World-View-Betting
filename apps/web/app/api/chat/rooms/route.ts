// List chat rooms (spec 0013 AC-1): the global room plus every market room
// created so far. Public read (room existence is not sensitive); posting and
// history need a login (AC-2), enforced on the messages route.
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db";
import { listRooms } from "@/features/chat/db";
import { sampleRooms } from "@/features/chat/sample";
import { protect } from "@/features/protection/protect";

export const GET = protect("public_read", async () => {
  try {
    const rooms = await listRooms(getDb());
    return NextResponse.json({ rooms, source: "db" });
  } catch (err) {
    console.error("chat/rooms: falling back to sample data", err);
    return NextResponse.json({ rooms: sampleRooms(), source: "sample" });
  }
});
