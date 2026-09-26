// The share card image (spec 0019 AC-17): 1200 by 630, the question, the winning
// outcome, the multiple and the payout, on the dark station look.
import { ImageResponse } from "next/og";
import { fromE6 } from "@gev/domain/program";
import { readWin } from "@/features/share/db";

export const runtime = "nodejs";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";
export const alt = "A winning call on God's Eye View";

export default async function Image({
  params,
}: {
  params: Promise<{ market: string; wallet: string }>;
}) {
  const { market, wallet } = await params;
  const w = await readWin(market, wallet).catch(() => null);
  const money = (e6: bigint) => fromE6(e6).toLocaleString("en-US", { maximumFractionDigits: 2 });
  return new ImageResponse(
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        padding: 64,
        background: "#0b0e14",
        color: "#e6e8ec",
        fontFamily: "sans-serif",
      }}
    >
      <div style={{ display: "flex", fontSize: 28, letterSpacing: 6, color: "#f5a623" }}>
        GOD&apos;S EYE VIEW
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
        <div style={{ display: "flex", fontSize: 52, fontWeight: 600, lineHeight: 1.15 }}>
          {w ? w.question : "A prediction market on a live world map"}
        </div>
        {w && (
          <div style={{ display: "flex", gap: 32, fontSize: 40 }}>
            <span style={{ color: "#3fb27f" }}>Resolved {w.outcome}</span>
            {w.multiple !== null && <span>{w.multiple}x</span>}
            <span style={{ color: "#9aa3b2" }}>
              {money(w.cost)} → {money(w.payout)} tUSDC
            </span>
          </div>
        )}
      </div>
      <div style={{ display: "flex", fontSize: 24, color: "#9aa3b2" }}>
        Bet on real world events, resolved from free public data · Solana devnet
      </div>
    </div>,
    size,
  );
}
