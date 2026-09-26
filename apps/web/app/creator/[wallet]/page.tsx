// /creator/[wallet]: a creator's public profile (spec 0019 AC-15), rendered on the
// server from features/creator/db.ts; a private or unknown wallet shows a notice.
import type { Metadata } from "next";
import { fromE6 } from "@gev/domain/program";
import { FollowButton } from "@/features/alerts/FollowButton";
import { disputeRate, readCreator } from "@/features/creator/db";

export const dynamic = "force-dynamic";

const usd = (e6: string) =>
  fromE6(BigInt(e6)).toLocaleString("en-US", { maximumFractionDigits: 2 });
const short = (w: string) => `${w.slice(0, 4)}…${w.slice(-4)}`;
const day = (ts: number) =>
  new Date(ts * 1000).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });

export async function generateMetadata({
  params,
}: {
  params: Promise<{ wallet: string }>;
}): Promise<Metadata> {
  const { wallet } = await params;
  return { title: `Creator ${short(wallet)} · God's Eye View` };
}

export default async function CreatorPage({ params }: { params: Promise<{ wallet: string }> }) {
  const { wallet } = await params;
  const valid = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(wallet);
  const p = valid ? await readCreator(wallet).catch(() => null) : null;
  return (
    <main className="min-h-screen bg-ground px-4 py-8 font-sans text-content">
      <div className="mx-auto flex max-w-2xl flex-col gap-5">
        <a href="/" className="font-data text-[12px] text-content-muted hover:text-content">
          ← Back to the map
        </a>
        {!p ? (
          <p className="rounded-panel border border-hairline bg-surface p-4 text-[14px] text-content-muted">
            This creator has no public profile.
          </p>
        ) : (
          <>
            <header className="flex flex-col gap-1">
              <span className="font-data text-[11px] uppercase tracking-[0.08em] text-content-faint">
                Creator since {day(p.since)}
              </span>
              <h1 className="text-[22px] font-semibold">{p.handle ?? short(p.wallet)}</h1>
              <span className="break-all font-data text-[12px] text-content-muted">{p.wallet}</span>
              <div className="mt-2">
                <FollowButton wallet={p.wallet} />
              </div>
            </header>
            <section className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {[
                ["Markets", `${p.markets}`, `${p.open} open`],
                ["Volume", `${usd(p.volumeE6)}`, "tUSDC traded"],
                ["Fees earned", `${usd(p.feesE6)}`, "tUSDC creator share"],
                [
                  "Dispute rate",
                  disputeRate(p) === null ? "–" : `${Math.round(disputeRate(p)! * 100)}%`,
                  `${p.disputed} of ${p.proposed} proposals`,
                ],
              ].map(([label, value, sub]) => (
                <div key={label} className="rounded-panel border border-hairline bg-surface p-3">
                  <div className="font-data text-[10px] uppercase tracking-[0.08em] text-content-faint">
                    {label}
                  </div>
                  <div className="mt-1 font-data text-[18px] font-semibold tabular-nums">
                    {value}
                  </div>
                  <div className="text-[11px] text-content-muted">{sub}</div>
                </div>
              ))}
            </section>
            <section className="flex flex-col gap-2">
              <h2 className="font-data text-[11px] uppercase tracking-[0.08em] text-content-muted">
                Latest markets
              </h2>
              {p.recent.length === 0 ? (
                <p className="text-[13px] text-content-faint">No markets yet.</p>
              ) : (
                <ul className="flex flex-col gap-1.5">
                  {p.recent.map((m) => (
                    <li key={m.marketId}>
                      <a
                        href={`/?market=${m.marketId}`}
                        className="flex items-center justify-between gap-3 rounded-control border border-hairline bg-surface px-3 py-2 hover:border-content-faint"
                      >
                        <span className="min-w-0 truncate text-[13px]">{m.question}</span>
                        <span className="shrink-0 font-data text-[11px] tabular-nums text-content-muted">
                          {m.status} · {usd(m.volumeE6)}
                        </span>
                      </a>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </>
        )}
      </div>
    </main>
  );
}
