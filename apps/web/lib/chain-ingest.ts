// The one web write (spec 0016 data flow child, "whoever sends, writes"): after a
// user's transaction confirms, fetch it once, decode the program events with the
// Anchor event coder and write the mirror rows keyed by that tx_sig. The events
// carry every field a row needs (post trade prices, fee parts, the position after
// the trade), so nothing here reads an account. On any failure one row goes to
// mirror_backlog and the engine drains it; the user's response is unaffected
// because the transaction already succeeded. `planMirror` is pure (unit tested);
// `applyPlan` is the SQL. The engine indexer writes the same rows from the same
// events, so both writers are idempotent on tx_sig and later slots win snapshots.
import { PublicKey, type Connection } from "@solana/web3.js";
import { marketPda, parseMarketEvents, proposalPda, type MarketEvent } from "@gev/domain/client";
import { getProgram } from "./solana";
import { SESSION_FUND_LAMPORTS } from "@/features/account/session-key";
import { sql } from "drizzle-orm";
import type { Database } from "@gev/db";
import { getDb } from "./db";

export interface TxContext {
  txSig: string;
  slot: number;
  /** Unix seconds; null when the RPC did not return a block time. */
  blockTime: number | null;
}

export interface TradeRow {
  marketPubkey: string;
  walletPubkey: string;
  outcomeIndex: number;
  side: "buy" | "sell";
  shares: string;
  cost: string;
  /** The fee parts (spec 0018 AC-4): the pool's bonus, the creator, and the platform (reserve + treasury). */
  poolFee: string;
  creatorFee: string;
  protocolFee: string;
  costBasisRemoved: string;
  /** Chance per outcome in bps after the trade, length = outcome count. */
  pricesAfter: number[];
  /** The pool after the trade: every q_i and the pot's two parts. */
  qAfter: string[];
  poolAmountAfter: string;
  bonusAmountAfter: string;
  sharesAfter: string;
  costBasisAfter: string;
}
export interface ClaimRow {
  marketPubkey: string;
  walletPubkey: string;
  outcomeIndex: number;
  sharesRedeemed: string;
  payout: string;
  costBasis: string;
}
export interface RefundRow {
  marketPubkey: string;
  walletPubkey: string;
  amount: string;
  costBasis: string;
}
export interface SessionCreatedRow {
  sessionPubkey: string;
  walletPubkey: string;
  expiresTs: number;
  maxSpendE6: string;
}
export interface SessionRevokedRow {
  sessionPubkey: string;
  walletPubkey: string;
  spentE6: string;
}
/** A finalized pool and its fixed settlement (spec 0018 "Claims"). */
export interface MarketFinalRow {
  marketPubkey: string;
  status: "resolved" | "voided";
  winningOutcome?: number;
  payoutMode: number;
  winPot: string;
  winDivisor: string;
  refundPot: string;
  refundDivisor: string;
  seedDue: string;
}
/** A halt or a reopening (spec 0018 AC-6). */
export interface MarketHoldRow {
  marketPubkey: string;
  status: number;
  holdKind: number;
}
/** A dispute the owner's wallet signed through the web (spec 0017 AC-14). */
export interface DisputeRow {
  marketPubkey: string;
  round: number;
  disputer: string;
  bond: string;
  reasonSha256: string;
  disputedAt: number;
  /** The disputed proposal as the chain holds it, for when its mirror row is not
   * written yet (a dispute right after the proposal appeared). */
  proposal?: ProposalSnapshot;
}

export interface ProposalSnapshot {
  pubkey: string;
  proposer: string;
  outcome: number;
  observedValue: string;
  evidenceSha256: string;
  bond: string;
  proposedAt: number;
  challengeEndsAt: number;
  isEarly: boolean;
}
/** An admin decision on a dispute (spec 0017 AC-17), signed through the admin console. */
export interface DecisionRow {
  marketPubkey: string;
  round: number;
  decision: number;
  /** The final outcome (upheld, overturned), else null. */
  outcome: number | null;
  toDisputer: string;
  toReserve: string;
  timestamp: number;
}
/** An exit order placed, cancelled or executed (spec 0019 AC-32). */
export interface ExitOrderRow {
  marketPubkey: string;
  walletPubkey: string;
  outcomeIndex: number;
  direction: number;
  status: "open" | "cancelled" | "executed";
  triggerBps?: number;
  shares?: string;
  minPayout?: string;
  payout?: string;
}
export interface MirrorPlan {
  trades: TradeRow[];
  claims: ClaimRow[];
  refunds: RefundRow[];
  sessionsCreated: SessionCreatedRow[];
  sessionsRevoked: SessionRevokedRow[];
  marketFinal: MarketFinalRow[];
  marketHold: MarketHoldRow[];
  disputes: DisputeRow[];
  decisions: DecisionRow[];
  exitOrders: ExitOrderRow[];
}

const str = (v: unknown): string => {
  if (
    v &&
    typeof v === "object" &&
    "toBase58" in v &&
    typeof (v as { toBase58: unknown }).toBase58 === "function"
  ) {
    return (v as { toBase58(): string }).toBase58();
  }
  return String(v);
};
const num = (v: unknown): number => Number(str(v));
const hex = (v: unknown): string => Buffer.from(v as number[]).toString("hex");

/** The live outcome count of a trade: its q vector has zero past it. */
export function outcomeCountFromQ(q: string[]): number {
  let n = 0;
  for (let i = 0; i < q.length; i++) if (q[i] !== "0") n = i + 1;
  return Math.max(2, n);
}

const STATUS_LABEL = ["open", "suspended", "closed", "resolved", "voided"] as const;
const HOLD_LABEL: Record<number, string | null> = { 0: null, 1: "early_halt", 2: "admin" };

/** Pure: the rows a transaction's events produce. */
export function planMirror(events: MarketEvent[]): MirrorPlan {
  const plan: MirrorPlan = {
    trades: [],
    claims: [],
    refunds: [],
    sessionsCreated: [],
    sessionsRevoked: [],
    marketFinal: [],
    marketHold: [],
    disputes: [],
    decisions: [],
    exitOrders: [],
  };
  for (const e of events) {
    const d = e.data;
    switch (e.name.toLowerCase()) {
      case "traded": {
        const qAll = ((d.qAfter as unknown[]) ?? []).map(str);
        const n = outcomeCountFromQ(qAll);
        plan.trades.push({
          marketPubkey: str(d.market),
          walletPubkey: str(d.owner),
          outcomeIndex: num(d.outcome),
          side: num(d.kind) === 0 ? "buy" : "sell",
          shares: str(d.shares),
          cost: str(d.amount),
          poolFee: str(d.poolFee),
          creatorFee: str(d.creatorFee),
          protocolFee: (BigInt(str(d.reserveFee)) + BigInt(str(d.treasuryFee))).toString(),
          costBasisRemoved: str(d.costBasisRemoved),
          pricesAfter: ((d.pricesBpsAfter as number[]) ?? []).slice(0, n),
          qAfter: qAll.slice(0, n),
          poolAmountAfter: str(d.poolAmountAfter),
          bonusAmountAfter: str(d.bonusAmountAfter),
          sharesAfter: str(d.sharesAfter),
          costBasisAfter: str(d.costBasisAfter),
        });
        break;
      }
      case "claimed": {
        const outcome = num(d.outcome);
        const row = {
          marketPubkey: str(d.market),
          walletPubkey: str(d.owner),
          costBasis: str(d.costBasis),
        };
        if (outcome === 255) plan.refunds.push({ ...row, amount: str(d.payout) });
        else
          plan.claims.push({
            ...row,
            outcomeIndex: outcome,
            sharesRedeemed: str(d.sharesRedeemed),
            payout: str(d.payout),
          });
        break;
      }
      case "exitorderplaced":
        plan.exitOrders.push({
          marketPubkey: str(d.market),
          walletPubkey: str(d.owner),
          outcomeIndex: num(d.outcome),
          direction: num(d.direction),
          status: "open",
          triggerBps: num(d.triggerBps),
          shares: str(d.shares),
          minPayout: str(d.minPayout),
        });
        break;
      case "exitordercancelled":
      case "exitorderexecuted":
        plan.exitOrders.push({
          marketPubkey: str(d.market),
          walletPubkey: str(d.owner),
          outcomeIndex: num(d.outcome),
          direction: num(d.direction),
          status: e.name.toLowerCase() === "exitorderexecuted" ? "executed" : "cancelled",
          payout: d.payout === undefined ? undefined : str(d.payout),
        });
        break;
      case "sessioncreated":
        plan.sessionsCreated.push({
          sessionPubkey: str(d.sessionKey),
          walletPubkey: str(d.owner),
          expiresTs: num(d.expiresTs),
          maxSpendE6: str(d.maxSpendUsd),
        });
        break;
      case "sessionrevoked":
        plan.sessionsRevoked.push({
          sessionPubkey: str(d.sessionKey),
          walletPubkey: str(d.owner),
          spentE6: str(d.spentUsd),
        });
        break;
      case "marketresolved":
        plan.marketFinal.push({
          marketPubkey: str(d.market),
          status: "resolved",
          winningOutcome: num(d.winningOutcome),
          payoutMode: num(d.payoutMode),
          winPot: str(d.winPot),
          winDivisor: str(d.winDivisor),
          refundPot: str(d.refundPot),
          refundDivisor: str(d.refundDivisor),
          seedDue: str(d.seedDue),
        });
        break;
      case "marketvoided":
        plan.marketFinal.push({
          marketPubkey: str(d.market),
          status: "voided",
          payoutMode: 2,
          winPot: "0",
          winDivisor: "0",
          refundPot: str(d.refundPot),
          refundDivisor: str(d.refundDivisor),
          seedDue: str(d.seedDue),
        });
        break;
      case "marketstatuschanged":
        plan.marketHold.push({
          marketPubkey: str(d.market),
          status: num(d.status),
          holdKind: num(d.holdKind),
        });
        break;
      case "proposaldisputed":
        plan.disputes.push({
          marketPubkey: str(d.market),
          round: num(d.round),
          disputer: str(d.disputer),
          bond: str(d.bond),
          reasonSha256: hex(d.reasonHash),
          disputedAt: num(d.disputedAt),
        });
        break;
      case "disputedecided":
        plan.decisions.push({
          marketPubkey: str(d.market),
          round: num(d.round),
          decision: num(d.decision),
          outcome: num(d.outcome) === 255 ? null : num(d.outcome),
          toDisputer: str(d.toDisputer),
          toReserve: str(d.toReserve),
          timestamp: num(d.timestamp),
        });
        break;
      default:
        break; // MarketOpened, proposals and cranks: the engine writes those
    }
  }
  return plan;
}

export interface MirrorHint {
  /** The numeric market id the client traded, so a missing markets row can be created minimally. */
  marketId?: string;
  /** The session key that signed the trade: its `sessions.spent_e6` grows by each buy (spec 0016 AC-13). */
  sessionPubkey?: string;
}

const toTs = (ctx: TxContext) =>
  sql`to_timestamp(${ctx.blockTime ?? Math.floor(Date.now() / 1000)})`;

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];

/** The markets.id for a market pubkey, creating the minimal row when the hint
 * names the market id (question empty, status open, pricing dpm); the indexer
 * fills the rest from the account. Throws when the row cannot be resolved. */
async function marketDbId(
  tx: Tx,
  marketPubkey: string,
  outcomeCount: number | undefined,
  hint: MirrorHint,
): Promise<number> {
  const found = (
    await tx.execute(sql`select id from markets where market_pubkey = ${marketPubkey}`)
  ).rows as { id: string | number }[];
  if (found[0]) return Number(found[0].id);
  if (!hint.marketId || !outcomeCount)
    throw new Error(`no markets row for ${marketPubkey} and no market id hint`);
  // The hint comes from the client: it names this market only if its PDA is this account.
  if (marketPda(BigInt(hint.marketId)).toBase58() !== marketPubkey) {
    throw new Error(`market id ${hint.marketId} is not the market ${marketPubkey}`);
  }
  const made = (
    await tx.execute(sql`
      insert into markets (market_pubkey, market_id, question, status, outcome_count, pricing_kind)
      values (${marketPubkey}, ${hint.marketId}::numeric, '', 'open', ${outcomeCount}, 'dpm')
      on conflict (market_pubkey) do update set market_pubkey = excluded.market_pubkey
      returning id`)
  ).rows as { id: string | number }[];
  if (!made[0]) throw new Error(`could not create the markets row for ${marketPubkey}`);
  return Number(made[0].id);
}

/** Write the plan in one transaction; idempotent on tx_sig, later slot wins on snapshots. */
export async function applyPlan(
  db: Database,
  plan: MirrorPlan,
  ctx: TxContext,
  hint: MirrorHint = {},
): Promise<void> {
  const slot = String(ctx.slot);
  await db.transaction(async (tx) => {
    for (const t of plan.trades) {
      const id = await marketDbId(tx, t.marketPubkey, t.qAfter.length, hint);
      const price = ((t.pricesAfter[t.outcomeIndex] ?? 0) / 10_000).toFixed(4);
      const insertedTrade = (
        await tx.execute(sql`
          insert into trades (market_id, wallet_pubkey, outcome_index, side, shares, cost, protocol_fee, creator_fee, pool_fee, cost_basis_removed, price, prices_after, tx_sig, slot, created_at)
          values (${id}, ${t.walletPubkey}, ${t.outcomeIndex}, ${t.side}::trade_side, ${t.shares}::numeric, ${t.cost}::numeric, ${t.protocolFee}::numeric, ${t.creatorFee}::numeric, ${t.poolFee}::numeric,
                  ${t.costBasisRemoved}::numeric, ${price}::numeric, ${JSON.stringify(t.pricesAfter)}::jsonb, ${ctx.txSig}, ${slot}::bigint, ${toTs(ctx)})
          on conflict (tx_sig) do nothing returning id`)
      ).rows;
      // A session buy counts against the session's spend once per tx (sells spend nothing, as on chain).
      if (insertedTrade.length > 0 && hint.sessionPubkey && t.side === "buy") {
        await tx.execute(sql`
          update sessions set spent_e6 = coalesce(spent_e6, 0) + ${t.cost}::numeric, updated_at = now()
          where session_pubkey = ${hint.sessionPubkey} and wallet_pubkey = ${t.walletPubkey}`);
      }
      await tx.execute(sql`
        insert into positions (market_id, wallet_pubkey, outcome_index, shares, cost_basis, slot, updated_at)
        values (${id}, ${t.walletPubkey}, ${t.outcomeIndex}, ${t.sharesAfter}::numeric, ${t.costBasisAfter}::numeric, ${slot}::bigint, now())
        on conflict (market_id, wallet_pubkey, outcome_index) do update
          set shares = excluded.shares, cost_basis = excluded.cost_basis, slot = excluded.slot, updated_at = now()
          where coalesce(positions.slot, 0) <= excluded.slot`);
      // The pool after the trade (spec 0018 AC-5): every outcome's chance and q, and the pot.
      for (let i = 0; i < t.qAfter.length; i++) {
        await tx.execute(sql`
          insert into market_outcomes (market_id, outcome_index, label, current_price, shares_out, slot)
          values (${id}, ${i}, ${`Outcome ${i + 1}`}, ${((t.pricesAfter[i] ?? 0) / 10_000).toFixed(4)}::numeric, ${t.qAfter[i]!}::numeric, ${slot}::bigint)
          on conflict (market_id, outcome_index) do update
            set current_price = excluded.current_price, shares_out = excluded.shares_out, slot = excluded.slot
            where coalesce(market_outcomes.slot, 0) <= excluded.slot`);
      }
      await tx.execute(sql`
        update markets set pool_amount = ${t.poolAmountAfter}::numeric, bonus_amount = ${t.bonusAmountAfter}::numeric, slot = ${slot}::bigint
        where id = ${id} and coalesce(slot, 0) <= ${slot}::bigint`);
    }
    for (const c of plan.claims) {
      const id = await marketDbId(tx, c.marketPubkey, undefined, hint);
      await tx.execute(sql`
        insert into claims (market_id, wallet_pubkey, outcome_index, shares_redeemed, payout_amount, cost_basis, tx_sig, slot, created_at)
        values (${id}, ${c.walletPubkey}, ${c.outcomeIndex}, ${c.sharesRedeemed}::numeric, ${c.payout}::numeric, ${c.costBasis}::numeric,
                ${ctx.txSig}, ${slot}::bigint, ${toTs(ctx)})
        on conflict (tx_sig) do nothing`);
      await zeroPositions(tx, id, c.walletPubkey, slot);
    }
    for (const r of plan.refunds) {
      const id = await marketDbId(tx, r.marketPubkey, undefined, hint);
      await tx.execute(sql`
        insert into refunds (market_id, wallet_pubkey, amount, reason, cost_basis, tx_sig, slot, created_at)
        values (${id}, ${r.walletPubkey}, ${r.amount}::numeric, (select void_reason::refund_reason from resolutions where market_id = ${id}),
                ${r.costBasis}::numeric, ${ctx.txSig}, ${slot}::bigint, ${toTs(ctx)})
        on conflict (tx_sig) do nothing`);
      await zeroPositions(tx, id, r.walletPubkey, slot);
    }
    for (const s of plan.sessionsCreated) {
      // The create transaction funds the key with SESSION_FUND_LAMPORTS; the engine sweep refreshes it.
      await tx.execute(sql`
        insert into sessions (session_pubkey, wallet_pubkey, expires_ts, max_spend_e6, spent_e6, sol_lamports, created_tx_sig, slot, updated_at)
        values (${s.sessionPubkey}, ${s.walletPubkey}, ${String(s.expiresTs)}::bigint, ${s.maxSpendE6}::numeric, 0, ${SESSION_FUND_LAMPORTS}, ${ctx.txSig}, ${slot}::bigint, now())
        on conflict (session_pubkey) do update
          set expires_ts = excluded.expires_ts, max_spend_e6 = excluded.max_spend_e6, wallet_pubkey = excluded.wallet_pubkey,
              sol_lamports = coalesce(sessions.sol_lamports, excluded.sol_lamports),
              created_tx_sig = coalesce(sessions.created_tx_sig, excluded.created_tx_sig), revoked_at = null, slot = excluded.slot, updated_at = now()
          where coalesce(sessions.slot, 0) <= excluded.slot`);
    }
    for (const s of plan.sessionsRevoked) {
      // Revoke sweeps the key's SOL back to the owner, so the row shows zero until the sweep confirms otherwise.
      await tx.execute(sql`
        insert into sessions (session_pubkey, wallet_pubkey, expires_ts, max_spend_e6, spent_e6, sol_lamports, revoked_at, slot, updated_at)
        values (${s.sessionPubkey}, ${s.walletPubkey}, 0, 0, ${s.spentE6}::numeric, 0, ${toTs(ctx)}, ${slot}::bigint, now())
        on conflict (session_pubkey) do update
          set revoked_at = excluded.revoked_at, spent_e6 = excluded.spent_e6, sol_lamports = 0, slot = greatest(coalesce(sessions.slot, 0), excluded.slot), updated_at = now()`);
    }
    for (const o of plan.exitOrders) {
      const id = await marketDbId(tx, o.marketPubkey, undefined, hint);
      if (o.status === "open")
        await tx.execute(sql`
          insert into exit_orders (market_id, wallet_pubkey, outcome_index, direction, trigger_bps, shares, min_payout, status, payout, tx_sig, slot, updated_at)
          values (${id}, ${o.walletPubkey}, ${o.outcomeIndex}, ${o.direction}, ${o.triggerBps ?? 0}, ${o.shares ?? "0"}::numeric, ${o.minPayout ?? "0"}::numeric,
                  'open', null, ${ctx.txSig}, ${slot}::bigint, now())
          on conflict (market_id, wallet_pubkey, outcome_index, direction) do update
            set trigger_bps = excluded.trigger_bps, shares = excluded.shares, min_payout = excluded.min_payout, status = 'open',
                payout = null, tx_sig = excluded.tx_sig, slot = excluded.slot, updated_at = now()
            where coalesce(exit_orders.slot, 0) <= excluded.slot`);
      else
        await tx.execute(sql`
          update exit_orders set status = ${o.status}, payout = ${o.payout ?? null}::numeric, tx_sig = ${ctx.txSig}, slot = ${slot}::bigint, updated_at = now()
          where market_id = ${id} and wallet_pubkey = ${o.walletPubkey} and outcome_index = ${o.outcomeIndex}
            and direction = ${o.direction} and coalesce(slot, 0) <= ${slot}::bigint`);
    }
    for (const h of plan.marketHold) {
      const id = await marketDbId(tx, h.marketPubkey, undefined, hint);
      await tx.execute(sql`
        update markets set status = ${STATUS_LABEL[h.status] ?? "open"}::market_status, hold_kind = ${HOLD_LABEL[h.holdKind] ?? null}::market_hold_kind, slot = ${slot}::bigint
        where id = ${id} and coalesce(slot, 0) <= ${slot}::bigint and status not in ('resolved', 'voided')`);
    }
    for (const m of plan.marketFinal) {
      const id = await marketDbId(tx, m.marketPubkey, undefined, hint);
      const settle = sql`payout_mode = ${m.payoutMode}, win_pot = ${m.winPot}::numeric, win_divisor = ${m.winDivisor}::numeric,
        refund_pot = ${m.refundPot}::numeric, refund_divisor = ${m.refundDivisor}::numeric, seed_due = ${m.seedDue}::numeric, hold_kind = null`;
      if (m.status === "resolved") {
        await tx.execute(
          sql`update markets set status = 'resolved', winning_outcome_index = ${m.winningOutcome ?? null}, resolved_at = coalesce(resolved_at, ${toTs(ctx)}), ${settle} where id = ${id}`,
        );
      } else {
        await tx.execute(
          sql`update markets set status = 'voided', voided_at = coalesce(voided_at, ${toTs(ctx)}), ${settle} where id = ${id}`,
        );
      }
    }
    for (const d of plan.disputes) {
      const id = await marketDbId(tx, d.marketPubkey, undefined, hint);
      const p = d.proposal;
      if (p)
        await tx.execute(sql`
          insert into market_proposals (market_id, round, proposal_pubkey, proposer_pubkey, outcome_index, observed_value, evidence_bundle_sha256,
                                        bond_amount, proposed_at, challenge_ends_at, is_early, status, slot)
          values (${id}, ${d.round}, ${p.pubkey}, ${p.proposer}, ${p.outcome}, ${p.observedValue}::numeric, ${p.evidenceSha256}, ${p.bond}::numeric,
                  to_timestamp(${p.proposedAt}), to_timestamp(${p.challengeEndsAt}), ${p.isEarly}, 'disputed', ${slot}::bigint)
          on conflict (market_id, round) do nothing`);
      await tx.execute(sql`
        update market_proposals set status = 'disputed' where market_id = ${id} and round = ${d.round} and status = 'in_challenge'`);
      await tx.execute(sql`
        insert into market_disputes (proposal_id, disputer_pubkey, bond_amount, reason_sha256, disputed_at, tx_sig, slot)
        select p.id, ${d.disputer}, ${d.bond}::numeric, ${d.reasonSha256}, to_timestamp(${d.disputedAt}), ${ctx.txSig}, ${slot}::bigint
        from market_proposals p where p.market_id = ${id} and p.round = ${d.round}
        on conflict (proposal_id) do update set disputer_pubkey = excluded.disputer_pubkey, bond_amount = excluded.bond_amount,
          reason_sha256 = excluded.reason_sha256, disputed_at = excluded.disputed_at,
          tx_sig = coalesce(market_disputes.tx_sig, excluded.tx_sig), slot = excluded.slot`);
    }
    for (const d of plan.decisions) {
      const id = await marketDbId(tx, d.marketPubkey, undefined, hint);
      const [status, label] = DECIDED[d.decision] ?? DECIDED[4]!;
      await tx.execute(sql`
        update market_proposals set status = ${status}::proposal_status, finalized_at = to_timestamp(${d.timestamp})
        where market_id = ${id} and round = ${d.round}`);
      // The loser's half goes to the reserve (both bonds are equal, floor to the winner); none on a void.
      await tx.execute(sql`
        update market_disputes set decision = ${label}::dispute_decision, decided_outcome_index = ${d.outcome},
          decided_at = to_timestamp(${d.timestamp}), payout_disputer = ${d.toDisputer}::numeric,
          protocol_cut = case when ${d.decision} = 4 then 0 else bond_amount - floor(bond_amount / 2) end,
          payout_proposer = ${d.toReserve}::numeric - case when ${d.decision} = 4 then 0 else bond_amount - floor(bond_amount / 2) end
        where proposal_id = (select id from market_proposals where market_id = ${id} and round = ${d.round})`);
    }
  });
}

/** decide_dispute codes to the proposal status and the dispute decision (the engine's store.rs). */
const DECIDED: Record<number, [string, string]> = {
  1: ["finalized", "upheld"],
  2: ["overturned", "overturned"],
  3: ["rejected", "rejected"],
  4: ["voided", "voided"],
};

/** A claim closes the position account: the snapshot becomes zero at this slot. */
async function zeroPositions(
  tx: Tx,
  marketId: number,
  wallet: string,
  slot: string,
): Promise<void> {
  await tx.execute(sql`
    update positions set shares = 0, cost_basis = 0, slot = ${slot}::bigint, updated_at = now()
    where market_id = ${marketId} and wallet_pubkey = ${wallet} and coalesce(slot, 0) <= ${slot}::bigint`);
}

/** Record a failed mirror so the engine drains it (spec 0016 AC-3). Best effort. */
export async function enqueueBacklog(
  db: Database,
  txSig: string,
  kind: string,
  error: string,
): Promise<void> {
  await db.execute(sql`
    insert into mirror_backlog (tx_sig, kind, attempts, last_error) values (${txSig}, ${kind}, 1, ${error.slice(0, 500)})
    on conflict (tx_sig) do update set attempts = mirror_backlog.attempts + 1, last_error = excluded.last_error`);
}

export interface MirrorResult {
  mirrored: boolean;
  /** Event names that were written (empty when the tx emitted none). */
  events: string[];
  error?: string;
}

/** A proposal account as its mirror row needs it; null once it closed. */
async function proposalSnapshot(
  connection: Connection,
  marketPubkey: string,
  round: number,
): Promise<ProposalSnapshot | null> {
  const address = proposalPda(new PublicKey(marketPubkey), round);
  const info = await connection.getAccountInfo(address, "confirmed");
  if (!info) return null;
  const p = getProgram().coder.accounts.decode("proposal", info.data) as Record<string, unknown>;
  const b = (k: string) => (p[k] as { toString(): string }).toString();
  return {
    pubkey: address.toBase58(),
    proposer: (p.proposer as PublicKey).toBase58(),
    outcome: Number(p.outcome),
    observedValue: b("observedValue"),
    evidenceSha256: Buffer.from(p.evidenceHash as number[]).toString("hex"),
    bond: b("bond"),
    proposedAt: Number(b("proposedAt")),
    challengeEndsAt: Number(b("challengeEndsAt")),
    isEarly: Boolean(p.isEarly),
  };
}

/** Fetch the confirmed transaction, decode its events, write the rows. Never throws. */
export async function recordFromChain(
  connection: Connection,
  signature: string,
  hint: MirrorHint = {},
  db: Database = getDb(),
): Promise<MirrorResult> {
  let events: MarketEvent[] = [];
  try {
    const tx = await connection.getTransaction(signature, {
      commitment: "confirmed",
      maxSupportedTransactionVersion: 0,
    });
    if (!tx?.meta?.logMessages) throw new Error("transaction not found or has no logs");
    events = parseMarketEvents(tx.meta.logMessages);
    const plan = planMirror(events);
    for (const d of plan.disputes)
      d.proposal = (await proposalSnapshot(connection, d.marketPubkey, d.round)) ?? undefined;
    await applyPlan(
      db,
      plan,
      { txSig: signature, slot: tx.slot, blockTime: tx.blockTime ?? null },
      hint,
    );
    return { mirrored: true, events: events.map((e) => e.name) };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.warn("[chain-ingest] mirror failed, queued to backlog:", signature, message);
    try {
      await enqueueBacklog(db, signature, hint.marketId ? "trade" : "tx", message);
    } catch (e) {
      console.error("[chain-ingest] backlog insert failed:", e instanceof Error ? e.message : e);
    }
    return { mirrored: false, events: events.map((e) => e.name), error: message };
  }
}
