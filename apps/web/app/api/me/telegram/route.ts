// GET/POST /api/me/telegram: Telegram alerts (spec 0019 AC-23), available when the
// bot is set up (TELEGRAM_BOT_USERNAME here, TELEGRAM_BOT_TOKEN in the engine). POST
// hands out a one time code, valid 15 minutes, as a t.me link that starts the bot.
import { NextResponse } from "next/server";
import { randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db";
import { signedUser } from "@/features/alerts/db";
import { protect } from "@/features/protection/protect";

export const dynamic = "force-dynamic";

const BOT = () => process.env.TELEGRAM_BOT_USERNAME?.replace(/^@/, "") || null;

export const GET = protect("public_read", async (req: Request) => {
  const u = await signedUser(req);
  if ("error" in u) return u.error;
  const row = (
    await getDb().execute(
      sql`select chat_id is not null as linked from telegram_links where user_id = ${u.userId}`,
    )
  ).rows[0] as { linked: boolean } | undefined;
  return NextResponse.json({ available: BOT() !== null, linked: row?.linked ?? false });
});

export const POST = protect("social", async (req: Request) => {
  const u = await signedUser(req);
  if ("error" in u) return u.error;
  const bot = BOT();
  if (!bot) return NextResponse.json({ error: "Telegram alerts are not set up" }, { status: 503 });
  const code = randomBytes(6).toString("hex").toUpperCase();
  await getDb().execute(sql`
    insert into telegram_links (user_id, code, code_expires_at) values (${u.userId}, ${code}, now() + interval '15 minutes')
    on conflict (user_id) do update set code = excluded.code, code_expires_at = excluded.code_expires_at`);
  return NextResponse.json({ link: `https://t.me/${bot}?start=${code}`, code });
});
