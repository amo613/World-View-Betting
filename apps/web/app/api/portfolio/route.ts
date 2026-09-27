// GET /api/portfolio?wallet=…: a wallet's whole book from the mirror rows (spec
// 0016 AC-1, spec 0010 AC-10/AC-11), one database round trip with CTEs: positions
// with their market's pool and settlement (spec 0018: a live position is worth its
// sale value, a final one its claim), the trade history with the on chain
// cost_basis_removed for exact realized P&L, and the settlements (claims and void
// refunds). Amounts cross the wire as strings.
import { NextResponse, type NextRequest } from "next/server";
import { jsonResponse } from "@/lib/json";
import { sql } from "drizzle-orm";
import { MARKET_STATUS } from "@gev/domain/program";
import { getDb } from "@/lib/db";
import type { PortfolioDto } from "@/features/portfolio/dto";
import { protect } from "@/features/protection/protect";

export const dynamic = "force-dynamic";

const STATUS: Record<string, number> = { open: 0, suspended: 1, closed: 2, resolved: 3, voided: 4 };

interface PosRow {
  market_id: string;
  question: string;
  outcome_index: number;
  label: string | null;
  shares: string | null;
  cost_basis: string | null;
  current_price: string | null;
  status: string;
  winning_outcome_index: number | null;
  q: string[] | null;
  pool_amount: string;
  bonus_amount: string;
  payout_mode: number | null;
  win_pot: string | null;
  win_divisor: string | null;
  refund_pot: string | null;
  refund_divisor: string | null;
  seed_due: string | null;
}
interface TradeRow {
  market_id: string;
  question: string;
  outcome_index: number;
  label: string | null;
  side: "buy" | "sell";
  shares: string | null;
  cost: string | null;
  price: string | null;
  cost_basis_removed: string | null;
  ts: string | number;
}
interface SettlementRow {
  market_id: string;
  payout: string | null;
  cost_basis: string | null;
  won: boolean;
}
interface Row {
  positions: PosRow[];
  trades: TradeRow[];
  settlements: SettlementRow[];
}

const bps = (price: string | null): number => Math.round(Number(price ?? "0") * 10_000);

export const GET = protect("public_read", async (req: NextRequest) => {
  const wallet = req.nextUrl.searchParams.get("wallet");
  if (!wallet || wallet.length < 32)
    return NextResponse.json({ error: "wallet required" }, { status: 400 });

  let row: Row | undefined;
  try {
    row = (
      (
        await getDb().execute(sql`
          with pos as (
            select m.market_id::text as market_id, m.question, p.outcome_index, o.label, p.shares::text as shares, p.cost_basis::text as cost_basis,
                   o.current_price::text as current_price, m.status::text as status, m.winning_outcome_index,
                   (select json_agg(q.shares_out::text order by q.outcome_index) from market_outcomes q where q.market_id = m.id) as q,
                   m.pool_amount::text as pool_amount, m.bonus_amount::text as bonus_amount, m.payout_mode,
                   m.win_pot::text as win_pot, m.win_divisor::text as win_divisor, m.refund_pot::text as refund_pot,
                   m.refund_divisor::text as refund_divisor, m.seed_due::text as seed_due
            from positions p
            join markets m on m.id = p.market_id
            left join market_outcomes o on o.market_id = p.market_id and o.outcome_index = p.outcome_index
            where p.wallet_pubkey = ${wallet} and (p.shares > 0 or p.cost_basis > 0)
            order by m.market_id desc, p.outcome_index
          ),
          tr as (
            select m.market_id::text as market_id, m.question, t.outcome_index, o.label, t.side::text as side, t.shares::text as shares, t.cost::text as cost,
                   t.price::text as price, t.cost_basis_removed::text as cost_basis_removed, extract(epoch from t.created_at)::bigint as ts
            from trades t
            join markets m on m.id = t.market_id
            left join market_outcomes o on o.market_id = t.market_id and o.outcome_index = t.outcome_index
            where t.wallet_pubkey = ${wallet}
            order by t.created_at desc limit 200
          ),
          st as (
            select m.market_id::text as market_id, c.payout_amount::text as payout, c.cost_basis::text as cost_basis, true as won
            from claims c join markets m on m.id = c.market_id where c.wallet_pubkey = ${wallet}
            union all
            select m.market_id::text, r.amount::text, r.cost_basis::text, false
            from refunds r join markets m on m.id = r.market_id where r.wallet_pubkey = ${wallet}
          )
          select (select coalesce(json_agg(pos), '[]'::json) from pos) as positions,
                 (select coalesce(json_agg(tr), '[]'::json) from tr) as trades,
                 (select coalesce(json_agg(st), '[]'::json) from st) as settlements`)
      ).rows as unknown as Row[]
    )[0];
  } catch {
    return NextResponse.json({ error: "database unavailable" }, { status: 503 });
  }
  if (!row) return NextResponse.json({ error: "database unavailable" }, { status: 503 });

  const title = (q: string, id: string) => q || `Market #${id}`;
  const label = (l: string | null, i: number) => l ?? `Outcome ${i + 1}`;
  const dto: PortfolioDto = {
    positions: row.positions.map((p) => {
      const status = STATUS[p.status] ?? MARKET_STATUS.OPEN;
      const resolved = status === MARKET_STATUS.RESOLVED;
      const s = (v: string | null) => v ?? "0";
      return {
        marketId: p.market_id,
        marketTitle: title(p.question, p.market_id),
        outcome: p.outcome_index,
        outcomeLabel: label(p.label, p.outcome_index),
        shares: p.shares ?? "0",
        costBasis: p.cost_basis ?? "0",
        priceBps: resolved
          ? p.outcome_index === p.winning_outcome_index
            ? 10_000
            : 0
          : bps(p.current_price),
        status,
        winningOutcome: p.winning_outcome_index ?? undefined,
        pool: { q: p.q ?? [], poolAmount: p.pool_amount, bonusAmount: p.bonus_amount },
        settlement:
          p.payout_mode === null
            ? undefined
            : {
                payoutMode: p.payout_mode,
                winPot: s(p.win_pot),
                winDivisor: s(p.win_divisor),
                refundPot: s(p.refund_pot),
                refundDivisor: s(p.refund_divisor),
                seedDue: s(p.seed_due),
              },
      };
    }),
    trades: row.trades.map((t) => ({
      marketId: t.market_id,
      marketTitle: title(t.question, t.market_id),
      outcome: t.outcome_index,
      outcomeLabel: label(t.label, t.outcome_index),
      kind: t.side,
      shares: t.shares ?? "0",
      amount: t.cost ?? "0",
      priceBps: bps(t.price),
      costBasisRemoved: t.side === "sell" ? (t.cost_basis_removed ?? "0") : undefined,
      timestamp: Number(t.ts),
    })),
    settlements: row.settlements.map((s) => ({
      marketId: s.market_id,
      payout: s.payout ?? "0",
      costBasis: s.cost_basis ?? "0",
      won: s.won,
    })),
  };
  return jsonResponse(req, dto);
});
