"use client";
// Privy = login + wallet (spec 0004 session keys build on this): email, Google or an
// external Solana wallet via the Privy modal; users without a wallet get an embedded
// Solana one. shouldAutoConnect:false (gotcha from Solana-Stock-Comparison): the
// connector would otherwise silently reconnect the last-trusted account on mount and
// sign the message for it, and Privy answers 400 if a different account is active.
import type { ReactNode } from "react";
import { PrivyProvider } from "@privy-io/react-auth";
import { toSolanaWalletConnectors } from "@privy-io/react-auth/solana";
import { createSolanaRpc, createSolanaRpcSubscriptions } from "@solana/kit";
import { privyConfig } from "../lib/privy";

const solanaConnectors = toSolanaWalletConnectors({ shouldAutoConnect: false });
const devnetRpc = createSolanaRpc(privyConfig.devnetRpcUrl);
const devnetRpcSubscriptions = createSolanaRpcSubscriptions(privyConfig.devnetWsUrl);

export function PrivyProviders({ children }: { children: ReactNode }) {
  return (
    <PrivyProvider
      appId={privyConfig.appId}
      clientId={privyConfig.clientId}
      config={{
        loginMethods: ["email", "google", "wallet"],
        appearance: {
          theme: "#0b0b0d",
          accentColor: "#38bdf8",
          walletChainType: "solana-only",
          walletList: ["phantom", "backpack", "solflare", "detected_solana_wallets"],
          showWalletLoginFirst: false,
          landingHeader: "Sign in",
          loginMessage: "Email, Google or a Solana wallet. Without a wallet we create one for you.",
        },
        embeddedWallets: {
          solana: { createOnLogin: "users-without-wallets" },
          ethereum: { createOnLogin: "off" },
        },
        externalWallets: { solana: { connectors: solanaConnectors } },
        solana: {
          rpcs: {
            "solana:devnet": {
              rpc: devnetRpc,
              rpcSubscriptions: devnetRpcSubscriptions,
              blockExplorerUrl: "https://solscan.io/?cluster=devnet",
            },
          },
        },
      }}
    >
      {children}
    </PrivyProvider>
  );
}
