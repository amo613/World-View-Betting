"use client";
import { Drop } from "@phosphor-icons/react";
import { Button } from "@/components/ui/Button";

/** Devnet faucet: 1,000 TestUSDC per click (spec 0004 AC-1). The mint is server side. */
export function Faucet({ connected, onFaucet }: { connected: boolean; onFaucet: () => void }) {
  return (
    <Button
      onClick={onFaucet}
      disabled={!connected}
      title={connected ? "" : "Connect a wallet first"}
    >
      <Drop size={14} weight="fill" />
      Faucet 1,000 tUSDC
    </Button>
  );
}
