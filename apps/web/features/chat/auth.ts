// Session resolution for the chat API routes: the verified Privy session is the
// only identity (a client supplied identity header would break AC-12's "never
// client gated"). Every downstream check (ban, ownership) runs on that user.
import { eq } from "drizzle-orm";
import { users, type Database } from "@gev/db";
import type { NextRequest } from "next/server";
import { getViewer, viewerWallet } from "@/lib/auth";

export interface SessionUser {
  id: string;
  walletPubkey: string;
  handle: string | null;
  isAdmin: boolean;
  isBanned: boolean;
}

/** The authenticated user for this request, or null if signed out or unknown
 * (AC-2: chat is visible and postable only to a signed in user). Resolves the
 * verified Privy viewer (upserting the user row on first sight). */
export async function getSessionUser(db: Database, req: NextRequest): Promise<SessionUser | null> {
  const viewer = await getViewer(req);
  if (viewer) {
    const wallet = viewerWallet(viewer);
    if (!wallet) return null; // signed in but no Solana wallet yet
    const isAdminWallet =
      !!process.env.SOLANA_ADMIN_PUBKEY && wallet.address === process.env.SOLANA_ADMIN_PUBKEY;
    await db
      .insert(users)
      .values({ id: viewer.userId, walletPubkey: wallet.address, isAdmin: isAdminWallet })
      .onConflictDoUpdate({ target: users.id, set: { walletPubkey: wallet.address } });
    const rows = await db.select().from(users).where(eq(users.id, viewer.userId)).limit(1);
    const row = rows[0];
    if (!row) return null;
    return {
      id: row.id,
      walletPubkey: row.walletPubkey,
      handle: row.handle,
      isAdmin: row.isAdmin || isAdminWallet,
      isBanned: row.isBanned,
    };
  }
  // Only a verified Privy session identifies a user; no header can stand in for one.
  return null;
}
