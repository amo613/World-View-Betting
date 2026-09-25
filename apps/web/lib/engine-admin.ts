// The web's link to the engine's admin endpoints (spec 0015 AC-3, spec 0017 AC-17,
// AC-23): the engine holds the admin and oracle keys and signs every admin chain
// action (hold, reopen, takedown, dispute decision, escalation proposal); the web
// route gates the admin, audits, and calls it with the shared secret. Server only.

export class EngineAdminError extends Error {
  constructor(
    message: string,
    /** 409: the market's state refuses it; 502: the engine or the chain failed. */
    readonly status: 409 | 502 | 503,
  ) {
    super(message);
  }
}

function link(): { url: string; secret: string } {
  const secret = process.env.ADMIN_ENGINE_SECRET;
  if (!secret)
    throw new EngineAdminError("ADMIN_ENGINE_SECRET is not set: the engine admin link is off", 503);
  return {
    url: (process.env.ENGINE_HTTP_URL ?? "http://localhost:8080").replace(/\/$/, ""),
    secret,
  };
}

/** POST an admin action to the engine; resolves with the chain signature once the
 * engine saw it confirmed. */
export async function engineAdmin(
  marketId: string,
  action: "suspend" | "unsuspend" | "void" | "decide" | "propose",
  body: Record<string, unknown> = {},
): Promise<{ sig: string }> {
  const { url, secret } = link();
  let res: Response;
  try {
    res = await fetch(`${url}/admin/market/${marketId}/${action}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-admin-secret": secret },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(90_000),
    });
  } catch (e) {
    throw new EngineAdminError(
      `the engine is unreachable: ${e instanceof Error ? e.message : String(e)}`,
      502,
    );
  }
  const json = (await res.json().catch(() => ({}))) as { sig?: string; error?: string };
  if (!res.ok || !json.sig)
    throw new EngineAdminError(
      json.error ?? `the engine answered ${res.status}`,
      res.status === 409 ? 409 : 502,
    );
  return { sig: json.sig };
}
