// Server auth (adapted from TikTok-Battle-Bet): verify Privy's identity token
// (header `privy-id-token` or the same-named cookie) against Privy's JWKS with jose.
// No middleware layer — every page stays public; only routes that need a user call
// getViewer. Plain JWT verification (no @privy-io/node, which peer-conflicts with
// @solana/kit). The wallet address is the on-chain identity; the Privy DID is the
// stable off-chain user key.
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import { z } from "zod";
import { privyConfig } from "./privy";

const PRIVY_ISSUER = "privy.io";

export const privyJwksUrl = (appId: string) =>
  `https://auth.privy.io/api/v1/apps/${appId}/jwks.json`;

const linkedAccount = z
  .object({
    type: z.string(),
    address: z.string().optional(),
    chain_type: z.string().optional(),
    wallet_client_type: z.string().optional(),
    connector_type: z.string().optional(),
  })
  .loose();

// Privy delivers linked_accounts in the identity token as a JSON string.
const parseJsonIfString = (v: unknown): unknown => {
  if (typeof v !== "string") return v;
  try {
    return JSON.parse(v);
  } catch {
    return v;
  }
};

const claims = z.object({
  sub: z.string().min(1),
  linked_accounts: z.preprocess(parseJsonIfString, z.array(linkedAccount)),
});

// The Privy ACCESS token (cookie `privy-token`) is always issued on login and
// signed by the same JWKS, but carries no linked_accounts. We accept it as a
// fallback proof-of-login when the identity token is absent (e.g. identity
// tokens not enabled on the app): it yields the user id, with wallets empty.
const accessClaims = z.object({ sub: z.string().min(1) });

export interface ViewerWallet {
  address: string;
  chainType: string;
  embedded: boolean;
}

export interface Viewer {
  /** Privy DID (did:privy:…) — the stable key for anything user-scoped. */
  userId: string;
  wallets: ViewerWallet[];
}

/** Verify the token (signature, iss, aud, exp) and validate the claims at the trust boundary. */
export const verifyIdentityToken = async (
  token: string,
  appId: string,
  keys: JWTVerifyGetKey,
): Promise<Viewer | null> => {
  let payload: unknown;
  try {
    ({ payload } = await jwtVerify(token, keys, { issuer: PRIVY_ISSUER, audience: appId }));
  } catch {
    return null;
  }
  const parsed = claims.safeParse(payload);
  if (!parsed.success) {
    console.warn("[auth] identity token missing expected claims:", z.prettifyError(parsed.error));
    return null;
  }
  const wallets: ViewerWallet[] = [];
  for (const a of parsed.data.linked_accounts) {
    if (a.type !== "wallet" || !a.address) continue;
    wallets.push({
      address: a.address,
      chainType: a.chain_type ?? "unknown",
      embedded: a.connector_type === "embedded" || a.wallet_client_type === "privy",
    });
  }
  return { userId: parsed.data.sub, wallets };
};

const cookieValue = (request: Request, name: string): string | null => {
  const cookie = request.headers.get("cookie") ?? "";
  const match = new RegExp(`(?:^|;\\s*)${name}=([^;]+)`).exec(cookie);
  return match?.[1] ? decodeURIComponent(match[1]) : null;
};

const tokenFromRequest = (request: Request): string | null =>
  request.headers.get("privy-id-token") ?? cookieValue(request, "privy-id-token");

/** Access token (fallback): the `authorization: Bearer` header or the auto-sent
 * `privy-token` cookie. */
const accessTokenFromRequest = (request: Request): string | null => {
  const auth = request.headers.get("authorization");
  if (auth?.startsWith("Bearer ")) return auth.slice(7);
  return cookieValue(request, "privy-token");
};

let remoteKeys: JWTVerifyGetKey | undefined;
const keys = (): JWTVerifyGetKey =>
  (remoteKeys ??= createRemoteJWKSet(new URL(privyJwksUrl(privyConfig.appId))));

/** Verify the identity token against our app's Privy JWKS (JWKS cached per process). */
export const verifyPrivyIdentityToken = (token: string): Promise<Viewer | null> =>
  verifyIdentityToken(token, privyConfig.appId, keys());

/** Verify a Privy access token; yields the user id only (no wallets). */
export const verifyPrivyAccessToken = async (token: string): Promise<Viewer | null> => {
  try {
    const { payload } = await jwtVerify(token, keys(), {
      issuer: PRIVY_ISSUER,
      audience: privyConfig.appId,
    });
    const parsed = accessClaims.safeParse(payload);
    return parsed.success ? { userId: parsed.data.sub, wallets: [] } : null;
  } catch {
    return null;
  }
};

/** The signed-in user of the request, or null. Prefers the identity token (which
 * carries wallets); falls back to the always-issued access token (user id only)
 * so login works even when identity tokens are not enabled on the Privy app. */
export const getViewer = (request: Request): Promise<Viewer | null> => {
  // Memoized per request (spec 0020): the protection wrapper and the handler both
  // ask, and the token is verified once.
  const known = viewers.get(request);
  if (known) return known;
  const pending = resolveViewer(request);
  viewers.set(request, pending);
  return pending;
};

const viewers = new WeakMap<Request, Promise<Viewer | null>>();

const resolveViewer = async (request: Request): Promise<Viewer | null> => {
  const idToken = tokenFromRequest(request);
  if (idToken) {
    const viewer = await verifyPrivyIdentityToken(idToken);
    if (viewer) return viewer;
  }
  const accessToken = accessTokenFromRequest(request);
  return accessToken ? verifyPrivyAccessToken(accessToken) : null;
};

/** The Solana wallet the request should act as (first Solana wallet, else the first). */
export const viewerWallet = (viewer: Viewer): ViewerWallet | null =>
  viewer.wallets.find((w) => w.chainType === "solana") ?? viewer.wallets[0] ?? null;

/** Does `address` belong to the signed-in user? Checked before every tx build. */
export const ownsAddress = (viewer: Viewer, address: string): boolean =>
  viewer.wallets.some((w) => w.address === address);
