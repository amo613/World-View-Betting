// The one route: a server component that reads the signed in state from Privy's
// cookies (TikTok Battle Bet parity: the page renders without loading Privy; the
// root loads on demand for a sign in or a signature) and hands it to the client
// shell.
import { FEE_POOL_BPS, TRADING_FEE_BPS } from "@gev/domain/program";
import { viewerWallet } from "@/lib/auth";
import { feeRates } from "@/lib/chain-reads";
import { hasPrivySession, sessionViewer } from "@/lib/session";
import { Home } from "./Home";

export const dynamic = "force-dynamic";

export default async function Page() {
  const [sessionHint, viewer] = await Promise.all([
    hasPrivySession(),
    sessionViewer().catch(() => null),
  ]);
  // The fee rates the program charges, from memory (refreshed in the background);
  // the devnet values stand in until the first chain read lands.
  const fees = feeRates({ tradingFeeBps: TRADING_FEE_BPS, feePoolBps: FEE_POOL_BPS });
  const wallet = viewer ? viewerWallet(viewer) : null;
  return (
    <Home
      server={{ sessionHint, address: wallet?.address ?? null, userId: viewer?.userId ?? null }}
      fees={fees}
    />
  );
}
