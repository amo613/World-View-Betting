// /embed/market/{id}: an embeddable market card (spec 0019 AC-30): the question,
// each outcome's chance, the pool and the close, linking to the market. The only
// page other sites may frame (middleware.ts).
import { headers } from "next/headers";
import { publicMarket } from "@/features/public-api/reads";

export const dynamic = "force-dynamic";

export default async function EmbedMarket({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3003";
  const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https");
  const m = await publicMarket(id, `${proto}://${host}`).catch(() => null);
  if (!m)
    return (
      <main className="bg-ground p-4 font-sans text-[13px] text-content-muted">
        This market does not exist.
      </main>
    );
  return (
    <main className="flex min-h-screen flex-col gap-2 bg-ground p-4 font-sans text-content">
      <span className="font-data text-[10px] uppercase tracking-[0.12em] text-primary">
        God&apos;s Eye View · {m.resolution === "data" ? "data market" : "optimistic market"}
      </span>
      <h1 className="text-[16px] font-semibold leading-snug">{m.question}</h1>
      <ul className="flex flex-col gap-1">
        {m.outcomes.map((o) => (
          <li key={o.label} className="flex items-center gap-2 font-data text-[12px]">
            <span className="w-28 truncate text-content-muted">{o.label}</span>
            <span className="h-2 flex-1 overflow-hidden rounded-full bg-surface-raised">
              <span className="block h-full bg-primary" style={{ width: `${o.chance}%` }} />
            </span>
            <span className="w-12 text-right tabular-nums">{o.chance}%</span>
          </li>
        ))}
      </ul>
      <p className="font-data text-[11px] text-content-faint">
        pool {m.pool.toLocaleString("en-US", { maximumFractionDigits: 2 })} tUSDC ·{" "}
        {m.status === "open"
          ? `closes ${new Date(m.tradingClosesAt * 1000).toUTCString().slice(5, 22)} UTC`
          : m.status}
        {m.winner ? ` · ${m.winner}` : ""}
      </p>
      <a
        href={m.url}
        target="_blank"
        rel="noreferrer"
        className="self-start rounded-control bg-primary px-3 py-1.5 text-[13px] font-semibold text-primary-fg"
      >
        Trade on God&apos;s Eye View
      </a>
    </main>
  );
}
