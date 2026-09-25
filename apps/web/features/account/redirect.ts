// Privy OAuth (Google) is a full redirect back to the page the login started on,
// carrying these parameters. The code must be redeemed by a mounted Privy
// provider; the page mounts the lazy root for that (lib/privy-service.ts), else
// the login would stay half done (TikTok Battle Bet parity, features/account/redirect.ts).
const OAUTH_PARAMS = ["privy_oauth_code", "privy_oauth_state", "privy_oauth_provider"] as const;

/** Does the current URL carry an OAuth return from Privy? */
export const isOAuthReturn = (search: string): boolean => {
  const params = new URLSearchParams(search);
  return params.has("privy_oauth_code") && params.has("privy_oauth_state");
};

/** The relative URL without the OAuth parameters: a code is single use, a reload must not redeem it again. */
export const withoutOAuthParams = (href: string): string => {
  const url = new URL(href, "http://gev.invalid");
  for (const key of OAUTH_PARAMS) url.searchParams.delete(key);
  return url.pathname + url.search + url.hash;
};
