"use client";
// The heavy half of the Privy service (lib/privy-service.ts): a second, tiny React
// root with the PrivyProvider and a bridge component. Loaded only by dynamic
// import. Privy's modal portals into <body>; the page itself is untouched (no
// remount, no flicker). TikTok Battle Bet parity (lib/privy-root.tsx there).
import { useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import {
  useConnectWallet,
  useIdentityToken,
  useLogin,
  useLogout,
  useModalStatus,
  usePrivy,
} from "@privy-io/react-auth";
import {
  useSignTransaction,
  useWallets,
  type ConnectedStandardSolanaWallet,
} from "@privy-io/react-auth/solana";
import { PrivyProviders } from "../app/privy-providers";
import type { PrivyRootApi, PrivyUser, SignInResult, SignTransactionInput } from "./privy-service";

interface Bridge {
  login(): void;
  logout(): Promise<void>;
  authenticated: boolean;
  /** The user's first Solana wallet (embedded wallets are created right after login). */
  address: string | null;
  identityToken: string | null;
  sign(input: SignTransactionInput): Promise<string>;
}

// Phantom binds the page connection per tab to the first connected account; every
// further connect() returns it until disconnect(). Privy does not disconnect on
// modal close, so a wallet login that ends without success disconnects the
// external wallets; the next click connects the account then active in Phantom.
let externalWallets: ConnectedStandardSolanaWallet[] = [];
const disconnectExternalWallets = () => {
  const external = externalWallets.filter((w) => w.standardWallet.name !== "Privy");
  externalWallets = [];
  void Promise.allSettled(external.map((w) => w.disconnect()));
};

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
};

let mounted = false;
let bridge: Bridge | null = null;
const readyGate = deferred<void>();
let pendingSignIn: { resolve: (r: SignInResult) => void } | null = null;

// Privy never "ready" (network blocked, wrong app id): no caller may hang forever.
const READY_TIMEOUT_MS = 15_000;
// An OAuth completion is a code exchange on Privy's side; then waiting ends.
const COMPLETE_TIMEOUT_MS = 30_000;
// Privy sometimes closes the modal a tick BEFORE the login reports complete
// (wallet signature, OAuth "verifying"); a close counts as a cancel only after a
// grace period, and never when signed in meanwhile.
const CLOSE_GRACE_MS = 1_500;
// The embedded wallet is created right after login; give it a moment before
// reporting the login as done, so the page reloads with an address.
const WALLET_WAIT_MS = 4_000;

const toBytes = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
const toBase64 = (bytes: Uint8Array) => {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
};

const withTimeout = <T,>(promise: Promise<T>, ms: number, what: string): Promise<T> =>
  Promise.race([
    promise,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(`${what} within ${ms / 1000} s`)), ms),
    ),
  ]);

const whenReady = (): Promise<void> =>
  withTimeout(readyGate.promise, READY_TIMEOUT_MS, "Privy did not become ready");

const settle = (result: SignInResult) => {
  const pending = pendingSignIn;
  pendingSignIn = null;
  if (pending && result === "cancelled") disconnectExternalWallets();
  pending?.resolve(result);
};

const solanaAddressOf = (user: { linkedAccounts?: unknown[] } | null): string | null => {
  if (!user?.linkedAccounts) return null;
  const wallets = (
    user.linkedAccounts as {
      type?: string;
      chainType?: string;
      address?: string;
      connectorType?: string;
      walletClientType?: string;
    }[]
  ).filter((a) => a.type === "wallet" && a.chainType === "solana" && !!a.address);
  const embedded = wallets.find(
    (w) => w.connectorType === "embedded" || w.walletClientType === "privy",
  );
  return embedded?.address ?? wallets[0]?.address ?? null;
};

function BridgeComponent() {
  const { ready, authenticated, user } = usePrivy();
  const { isOpen } = useModalStatus();
  const { wallets } = useWallets();
  const { signTransaction } = useSignTransaction();
  const { connectWallet } = useConnectWallet();
  const { identityToken } = useIdentityToken();
  const { logout } = useLogout();
  const { login } = useLogin({
    onComplete: () => settle("signed-in"),
    onError: () => settle("cancelled"),
  });
  const address = solanaAddressOf(user);

  useEffect(() => {
    externalWallets = wallets;
  }, [wallets]);

  useEffect(() => {
    bridge = {
      login: () => login(),
      logout: () => logout(),
      authenticated,
      address,
      identityToken,
      sign: async ({ address: signer, transaction }) => {
        if (!authenticated) throw new Error("Not signed in");
        const wallet = wallets.find((w) => w.address === signer);
        if (!wallet) {
          // External wallets are not auto connected (privy-providers.tsx): open the dialog.
          connectWallet({ suggestedAddress: signer });
          throw new Error("Connect the wallet in the dialog, then try again");
        }
        // Pin the signing cluster to devnet: Privy otherwise defaults to mainnet
        // and the wallet rejects our devnet blockhash transaction.
        const { signedTransaction } = await signTransaction({
          transaction: toBytes(transaction),
          wallet,
          chain: "solana:devnet",
        });
        return toBase64(signedTransaction);
      },
    };
    if (ready) readyGate.resolve();
    // Signed in (OAuth return, wallet, email) AND a Solana wallet exists: report success.
    if (authenticated && address) settle("signed-in");
  }, [
    login,
    logout,
    ready,
    authenticated,
    address,
    identityToken,
    wallets,
    signTransaction,
    connectWallet,
  ]);

  // Modal closed without a login (onError does not fire on every close).
  const wasOpen = useRef(false);
  useEffect(() => {
    if (wasOpen.current && !isOpen) {
      const t = setTimeout(() => {
        if (!bridge?.authenticated) settle("cancelled");
      }, CLOSE_GRACE_MS);
      wasOpen.current = isOpen;
      return () => clearTimeout(t);
    }
    wasOpen.current = isOpen;
    return undefined;
  }, [isOpen]);

  return null;
}

/** Mount the root once (idempotent) and return the service API on it. */
export const mountPrivyRoot = (): PrivyRootApi => {
  if (!mounted) {
    mounted = true;
    const container = document.createElement("div");
    container.id = "privy-root";
    document.body.appendChild(container);
    createRoot(container).render(
      <PrivyProviders>
        <BridgeComponent />
      </PrivyProviders>,
    );
  }
  const waitForResult = () => {
    const wait = deferred<SignInResult>();
    pendingSignIn = wait;
    return wait.promise;
  };
  const currentUser = (): PrivyUser => ({
    authenticated: bridge?.authenticated ?? false,
    address: bridge?.address ?? null,
  });
  return {
    signIn: async () => {
      await whenReady();
      if (!bridge) throw new Error("Privy root not ready");
      if (bridge.authenticated && bridge.address) return "signed-in";
      const result = waitForResult();
      bridge.login();
      return result;
    },
    completeSignIn: async () => {
      await whenReady();
      if (!bridge) throw new Error("Privy root not ready");
      if (bridge.authenticated && bridge.address) return "signed-in";
      // No login(): Privy picked the code from the URL when it mounted.
      try {
        return await withTimeout(
          waitForResult(),
          COMPLETE_TIMEOUT_MS,
          "OAuth sign-in did not complete",
        );
      } finally {
        pendingSignIn = null;
      }
    },
    refreshSession: async () => {
      await whenReady();
      // The embedded wallet may still be in creation right after a login.
      const started = Date.now();
      while (bridge?.authenticated && !bridge.address && Date.now() - started < WALLET_WAIT_MS)
        await new Promise((r) => setTimeout(r, 250));
      return currentUser();
    },
    signOut: async () => {
      await whenReady();
      await bridge?.logout();
    },
    signTransaction: async (input) => {
      await whenReady();
      if (!bridge) throw new Error("Privy root not ready");
      return bridge.sign(input);
    },
    identityToken: async () => {
      await whenReady();
      return bridge?.identityToken ?? null;
    },
  };
};
