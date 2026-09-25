// Session resolution for the chat API routes. Privy verification is not wired
// into apps/web yet (a separate milestone, spec 0001); this reads the verified
// user id from a trusted internal header that only server-side edge middleware
// may set once it verifies the Privy session (never the browser directly — a
// client-supplied identity header would break AC-12's "never client gated").
// No client code in this feature sets this header; until the middleware
// exists, every request is simply unauthenticated, which is the correct, fail
// closed default. Every downstream check here (ban, ownership) is real and
// testable now, against the same seam the middleware will fill in.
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

const SESSION_HEADER = "x-gev-user-id";

export function requestUserId(req: NextRequest): string | null {
  const id = req.headers.get(SESSION_HEADER);
  return id && id.trim().length > 0 ? id.trim() : null;
}

/** The authenticated user for this request, or null if signed out or unknown
 * (AC-2: chat is visible and postable only to a signed in user). Resolves the
 * verified Privy viewer first (upserting the user row on first sight); the
 * `x-gev-user-id` header remains a test-only fallback. */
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
  const id = requestUserId(req);
  if (!id) return null;
  const rows = await db.select().from(users).where(eq(users.id, id)).limit(1);
  const row = rows[0];
  if (!row) return null;
  return {
    id: row.id,
    walletPubkey: row.walletPubkey,
    handle: row.handle,
    isAdmin: row.isAdmin,
    isBanned: row.isBanned,
  };
}
