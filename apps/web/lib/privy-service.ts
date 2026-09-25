// Privy as a service in its own React root (TikTok Battle Bet parity, lib/privy-service.ts
// there, originally from Solana-Stock-Comparison): the page never imports Privy.
// The first sign in click (or a session refresh, or a signature) loads the root
// on demand, about 660 kB gzip once, cached after. Because the root is not an
// ancestor of the page, nothing remounts; Privy's modal opens over the globe. A
// successful login ends in a hard reload so the server renders the signed in
// state from the cookies.
//
// Signing (session start, claims, vault) is a method on the service too: the
// server builds, the root signs, the server sends. Trades sign with the local
// session key and never touch Privy.
export type SignInResult = "signed-in" | "cancelled";

export interface SignTransactionInput {
  address: string;
  /** unsigned transaction, base64 (from /api/tx/build) */
  transaction: string;
}

export interface PrivyUser {
  authenticated: boolean;
  /** The first Solana wallet (embedded first), null while none exists. */
  address: string | null;
}

export interface PrivyRootApi {
  /** Opens the login modal; resolves when the user is signed in or cancelled. */
  signIn(): Promise<SignInResult>;
  /** Completes an OAuth return that sits in the URL (no modal). */
  completeSignIn(): Promise<SignInResult>;
  /** Lets Privy restore an existing session silently; the user it sees. */
  refreshSession(): Promise<PrivyUser>;
  signOut(): Promise<void>;
  /** Signs with the given wallet on devnet; the signed transaction, base64. */
  signTransaction(input: SignTransactionInput): Promise<string>;
  /** The current identity token for API calls (header `privy-id-token`), null without a login. */
  identityToken(): Promise<string | null>;
}

export type RootLoader = () => Promise<PrivyRootApi>;

/** One root per page: parallel calls share the load; a failed load may be retried. */
export const createPrivyService = (load: RootLoader) => {
  let root: Promise<PrivyRootApi> | null = null;
  const api = (): Promise<PrivyRootApi> =>
    (root ??= load().catch((err: unknown) => {
      root = null;
      throw err;
    }));
  return {
    signIn: async (): Promise<SignInResult> => (await api()).signIn(),
    completeSignIn: async (): Promise<SignInResult> => (await api()).completeSignIn(),
    refreshSession: async (): Promise<PrivyUser> => (await api()).refreshSession(),
    signOut: async (): Promise<void> => (await api()).signOut(),
    signTransaction: async (input: SignTransactionInput): Promise<string> =>
      (await api()).signTransaction(input),
    identityToken: async (): Promise<string | null> => (await api()).identityToken(),
  };
};

export const privyService = createPrivyService(() =>
  import("./privy-root").then((m) => m.mountPrivyRoot()),
);
