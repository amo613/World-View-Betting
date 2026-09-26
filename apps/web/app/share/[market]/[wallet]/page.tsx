// /share/[market]/[wallet]: a winning call to share (spec 0019 AC-17): the card
// (its 1200 by 630 image is the page's Open Graph and X image), the numbers, and a
// post to X link. A position that did not win shows a notice.
import type { Metadata } from "next";
import { headers } from "next/headers";
import { fromE6 } from "@gev/domain/program";
import { readWin } from "@/features/share/db";
import { postText, xIntent } from "@/features/share/share";

export const dynamic = "force-dynamic";

type Params = Promise<{ market: string; wallet: string }>;

async function origin(): Promise<string> {
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3003";
  const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https");
  return `${proto}://${host}`;
}

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { market, wallet } = await params;
  const w = await readWin(market, wallet).catch(() => null);
  const title = w ? `Called it: ${w.question}` : "God's Eye View";
  const description = w ? postText(w) : "Bet on the real world, resolved from free public data.";
  const base = await origin();
  return {
    title,
    description,
    metadataBase: new URL(base),
    openGraph: { title, description, url: `${base}/share/${market}/${wallet}` },
    twitter: { card: "summary_large_image", title, description },
  };
}

export default async function SharePage({ params }: { params: Params }) {
  const { market, wallet } = await params;
  const w = await readWin(market, wallet).catch(() => null);
  const base = await origin();
  const url = `${base}/share/${market}/${wallet}`;
  const money = (e6: bigint) => fromE6(e6).toLocaleString("en-US", { maximumFractionDigits: 2 });
  return (
    <main className="min-h-screen bg-ground px-4 py-8 font-sans text-content">
      <div className="mx-auto flex max-w-2xl flex-col gap-5">
        <a href="/" className="font-data text-[12px] text-content-muted hover:text-content">
          ← Open the map
        </a>
        {!w ? (
          <p className="rounded-panel border border-hairline bg-surface p-4 text-[14px] text-content-muted">
            There is no winning position to share here.
          </p>
        ) : (
          <>
            {/* The Open Graph image, the same card X shows. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={`/share/${market}/${wallet}/opengraph-image`}
              alt={`Resolved ${w.outcome}: ${w.question}`}
              width={1200}
              height={630}
              className="h-auto w-full rounded-panel border border-hairline"
            />
            <dl className="grid grid-cols-3 gap-2 font-data text-[13px]">
              {[
                ["Resolved", w.outcome],
                ["Staked", `${money(w.cost)} tUSDC`],
                [w.claimed ? "Paid" : "Pays", `${money(w.payout)} tUSDC`],
              ].map(([k, v]) => (
                <div key={k} className="rounded-panel border border-hairline bg-surface p-3">
                  <dt className="text-[10px] uppercase tracking-[0.08em] text-content-faint">
                    {k}
                  </dt>
                  <dd className="mt-1 text-content">{v}</dd>
                </div>
              ))}
            </dl>
            <div className="flex flex-wrap gap-2">
              <a
                href={xIntent(w, url)}
                target="_blank"
                rel="noreferrer"
                className="rounded-control bg-primary px-4 py-2 text-[14px] font-semibold text-primary-fg hover:brightness-110"
              >
                Post to X
              </a>
              <a
                href={`/?market=${market}`}
                className="rounded-control border border-hairline px-4 py-2 text-[14px] text-content-muted hover:text-content"
              >
                Open the market
              </a>
            </div>
          </>
        )}
      </div>
    </main>
  );
}
