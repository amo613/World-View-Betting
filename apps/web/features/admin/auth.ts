// Session resolution and the admin gate for /api/admin/* (spec 0015 AC-1,
// AC-11): the verified Privy session is the only identity. Every route still
// calls `requireAdmin` itself; the gate is enforced per request, never assumed
// from a prior check.
import { eq } from "drizzle-orm";
import { users, type Database } from "@gev/db";
import type { NextRequest } from "next/server";
import { getViewer, viewerWallet } from "@/lib/auth";
import { isAdmin } from "./authz";
import type { AdminUser } from "./types";

/** Resolve the verified Privy viewer (upserting the user, and marking the admin
 * wallet as is_admin so the console is reachable); null without one. */
export async function getSessionUser(db: Database, req: NextRequest): Promise<AdminUser | null> {
  const viewer = await getViewer(req);
  if (viewer) {
    const wallet = viewerWallet(viewer);
    if (!wallet) return null;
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

export type AdminGate = { ok: true; user: AdminUser } | { ok: false; status: 401 | 403 };

/** Every /api/admin/* route calls this first (AC-1, AC-11): 401 signed out,
 * 403 signed in but not `is_admin`, never client gated. */
export async function requireAdmin(db: Database, req: NextRequest): Promise<AdminGate> {
  const user = await getSessionUser(db, req);
  if (!user) return { ok: false, status: 401 };
  if (!isAdmin(user)) return { ok: false, status: 403 };
  return { ok: true, user };
}
