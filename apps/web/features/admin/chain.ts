// An admin action that changes the chain (spec 0015 AC-3, spec 0017 AC-17, AC-23): the
// engine signs it with the admin key and answers once it is confirmed; only then does
// the route update the mirror and write the audit row (runAdminAction's order).
import type { Database } from "@gev/db";
import { EngineAdminError, engineAdmin } from "@/lib/engine-admin";
import type { MutateOutcome } from "./action";
import { chainMarketId } from "./db";

export async function onChain(
  db: Database,
  dbId: string,
  action: Parameters<typeof engineAdmin>[1],
  body: Record<string, unknown> = {},
): Promise<MutateOutcome<{ sig: string; marketId: string }>> {
  const marketId = await chainMarketId(db, BigInt(dbId));
  if (!marketId) return { ok: false, status: 404, error: "this market is not on chain" };
  try {
    const { sig } = await engineAdmin(marketId, action, body);
    return { ok: true, result: { sig, marketId }, detail: { ...body, sig } };
  } catch (e) {
    if (e instanceof EngineAdminError) return { ok: false, status: e.status, error: e.message };
    throw e;
  }
}
