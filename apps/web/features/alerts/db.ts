// The signed in user behind an alerts request (spec 0019 AC-23 to AC-25): the
// viewer from the Privy token and their users row (created on first use, since the
// alert tables reference it).
import { NextResponse } from "next/server";
import { sql } from "drizzle-orm";
import { getViewer, viewerWallet } from "@/lib/auth";
import { getDb } from "@/lib/db";

export type Signed = { userId: string; wallet: string } | { error: NextResponse };

export async function signedUser(req: Request): Promise<Signed> {
  const viewer = await getViewer(req);
  if (!viewer) return { error: NextResponse.json({ error: "Not signed in" }, { status: 401 }) };
  const wallet = viewerWallet(viewer)?.address;
  if (!wallet)
    return {
      error: NextResponse.json({ error: "No wallet on this account yet" }, { status: 400 }),
    };
  await getDb().execute(sql`
    insert into users (id, wallet_pubkey) values (${viewer.userId}, ${wallet})
    on conflict (id) do update set wallet_pubkey = excluded.wallet_pubkey`);
  return { userId: viewer.userId, wallet };
}
