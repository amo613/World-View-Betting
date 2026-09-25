// Server-side session view (TikTok Battle Bet parity): Privy lives in its own
// React root and loads only on action, so the server renders the signed in state
// from Privy's cookies. The identity token carries the wallets; the access token
// (always issued) is the fallback proof of login with the user id only.
import { cookies } from "next/headers";
import { verifyPrivyAccessToken, verifyPrivyIdentityToken, type Viewer } from "./auth";

// Privy cookies: `privy-session` is the SSR hint; `privy-token` the short-lived
// access token; `privy-id-token` the verifiable identity token.
export const PRIVY_SESSION_COOKIES = [
  "privy-session",
  "privy-refresh-token",
  "privy-token",
] as const;

/** Only whether the session cookies exist — nothing is verified. */
export const hasPrivySession = async (): Promise<boolean> => {
  const jar = await cookies();
  return PRIVY_SESSION_COOKIES.some((name) => jar.has(name));
};

/** The verified viewer from the identity token cookie, else from the access token (user id only), else null. */
export const sessionViewer = async (): Promise<Viewer | null> => {
  const jar = await cookies();
  const idToken = jar.get("privy-id-token")?.value;
  if (idToken) {
    const viewer = await verifyPrivyIdentityToken(idToken);
    if (viewer) return viewer;
  }
  const accessToken = jar.get("privy-token")?.value;
  return accessToken ? verifyPrivyAccessToken(accessToken) : null;
};
