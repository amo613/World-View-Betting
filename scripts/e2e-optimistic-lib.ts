// Shared steps of the optimistic devnet runs (scripts/e2e-optimistic.ts,
// scripts/e2e-events.ts): the program config and its short windows, proposal reads,
// system markets on the mock source, waits, and the checks of a proposal's record.
import { createHash, randomBytes } from "node:crypto";
import { PublicKey } from "@solana/web3.js";
import { sql } from "drizzle-orm";
import { admin, sendTx, sleep } from "./lib";
import {
  configPda,
  marketPda,
  proposalPda,
  updateConfigIx,
  type ConfigArgs,
} from "../packages/domain/src/program/client";
import { getDb } from "../apps/web/lib/db";
import { getProgram } from "../apps/web/lib/solana";
import { marketIdForDraft } from "../apps/web/features/market-create/oracle";
import { GET as resolutionRoute } from "../apps/web/app/api/markets/[id]/resolution/route";
import { fromDto, type ResolutionDto } from "../apps/web/features/resolution/dto";
import {
  Stop,
  chainMarket,
  check,
  conn,
  link,
  must,
  nowSecs,
  patiently,
  type ChainMarket,
} from "./e2e-lib";

const program = getProgram();
const big = (v: { toString(): string }) => BigInt(v.toString());

export type ConfigAccount = Record<string, { toString(): string } | number | boolean | PublicKey>;

export async function configArgs(): Promise<{
  args: ConfigArgs;
  treasury: PublicKey;
  raw: ConfigAccount;
}> {
  const c = (await program.account.config.fetch(
    configPda(),
    "confirmed",
  )) as unknown as ConfigAccount;
  const n = (k: string) => Number(big(c[k] as { toString(): string }));
  const b = (k: string) => big(c[k] as { toString(): string });
  return {
    raw: c,
    treasury: c.treasuryUsdc as PublicKey,
    args: {
      keeperAuthority: c.keeperAuthority as PublicKey,
      oraclePubkey: c.oraclePubkey as PublicKey,
      tradingFeeBps: n("tradingFeeBps"),
      feePlatformBps: n("feePlatformBps"),
      feePoolBps: n("feePoolBps"),
      feeCreatorBps: n("feeCreatorBps"),
      seedSharesPerOutcome: b("seedSharesPerOutcome"),
      seedMin: b("seedMin"),
      seedMax: b("seedMax"),
      reserveTarget: b("reserveTarget"),
      proposalBond: b("proposalBond"),
      bondPotBps: n("bondPotBps"),
      maxStalenessSecs: n("maxStalenessSecs"),
      forceVoidTimeoutSecs: n("forceVoidTimeoutSecs"),
      challengeWindowSecs: n("challengeWindowSecs"),
      disputeTimeoutSecs: n("disputeTimeoutSecs"),
      paused: Boolean(c.paused),
    },
  };
}

export async function setWindows(challenge: number, dispute: number): Promise<void> {
  const { args, treasury } = await configArgs();
  const a = admin();
  await sendTx(
    conn,
    [
      await updateConfigIx(program, a.publicKey, treasury, {
        ...args,
        challengeWindowSecs: challenge,
        disputeTimeoutSecs: dispute,
      }),
    ],
    [a],
  );
}

export interface ProposalRead {
  round: number;
  outcome: number;
  status: number;
  isEarly: boolean;
  bond: bigint;
  observedValue: bigint;
  evidenceHash: Buffer;
  challengeEndsAt: number;
  disputer: PublicKey;
  disputeBond: bigint;
}

export async function proposal(marketId: bigint, round: number): Promise<ProposalRead | null> {
  const p = (await program.account.proposal.fetchNullable(
    proposalPda(marketPda(marketId), round),
    "confirmed",
  )) as Record<string, unknown> | null;
  if (!p) return null;
  const b = (k: string) => big(p[k] as { toString(): string });
  return {
    round: Number(p.round),
    outcome: Number(p.outcome),
    status: Number(p.status),
    isEarly: Boolean(p.isEarly),
    bond: b("bond"),
    observedValue: b("observedValue"),
    evidenceHash: Buffer.from(p.evidenceHash as number[]),
    challengeEndsAt: Number(b("challengeEndsAt")),
    disputer: p.disputer as PublicKey,
    disputeBond: b("disputeBond"),
  };
}

/** Open an optimistic market the way the AI factory drafts do (a system draft the
 * engine publishes); returns its chain id. By default on the mock source (its query is
 * the value: 42 against "at least 10" proposes Yes) with the kind `sports_result`: no
 * hold and no early watch, so the agent proposes exactly at resolve. */
export async function openSystemMarket(o: {
  label: string;
  closeAt: number;
  resolveAt: number;
  kind?: string;
  query?: string;
  outcomes?: string[];
  buckets?: { lo?: number; hi?: number }[];
  deadlineKind?: "by_date" | "scheduled_event";
  cancelRule?: "resolve_no" | "void";
  scheduledEventId?: string;
  params?: Record<string, unknown>;
}): Promise<bigint> {
  const query = o.query ?? "42";
  const params = o.buckets
    ? { query, buckets: o.buckets, tolerance: 0, ...o.params }
    : { query, comparator: "gte", threshold: 10, tolerance: 0, ...o.params };
  const binding = { feed_source: "mock", metric: "value", params };
  const outcomes = o.outcomes ?? ["Yes", "No"];
  const question = `E2E ${o.label}: will the mock value be at least 10? (${randomBytes(3).toString("hex")})`;
  const rules = `${question}\n\nSource: the engine's deterministic mock feed (value ${query}). Proposed by the agent, 2 minute challenge window on devnet.`;
  const rows = (
    await getDb().execute(sql`
      insert into market_drafts (question, category, proposed_binding, resolved_binding, proposed_outcomes, proposed_resolve_at, status,
                                 validation_status, dedup_hash, published_by, filled_params, kind, resolution_mode, rules_text,
                                 deadline_kind, cancel_rule, scheduled_event_id)
      values (${question}, 'Test', ${JSON.stringify(binding)}::jsonb, ${JSON.stringify(binding)}::jsonb, ${JSON.stringify(outcomes)}::jsonb,
              to_timestamp(${o.resolveAt}), 'pending', 'valid', ${randomBytes(16).toString("hex")}, 'system',
              ${JSON.stringify({ tradingClosesAt: o.closeAt, ...(o.params ?? {}) })}::jsonb, ${o.kind ?? "sports_result"}::market_kind, 'optimistic', ${rules},
              ${o.deadlineKind ?? "by_date"}::deadline_kind, ${o.cancelRule ?? "resolve_no"}::cancel_rule, ${o.scheduledEventId ?? null}::bigint)
      returning id::text as id`)
  ).rows as { id: string }[];
  return marketIdForDraft(BigInt(rows[0]!.id));
}

export async function awaitPublished(ids: bigint[]): Promise<void> {
  const until = Date.now() + 15 * 60_000;
  const open = new Set(ids);
  while (open.size > 0 && Date.now() < until) {
    for (const id of [...open])
      if ((await patiently(() => chainMarket(id.toString()), null)) !== null) open.delete(id);
    if (open.size > 0) await sleep(5_000);
  }
  must(
    open.size === 0,
    `the engine opened all ${ids.length} optimistic pools`,
    open.size ? `missing ${[...open].join(", ")}` : "",
  );
}

export async function awaitProposal(id: bigint, round: number, byS: number): Promise<ProposalRead> {
  while (nowSecs() < byS) {
    const p = await patiently(() => proposal(id, round), null);
    if (p) return p;
    await sleep(5_000);
  }
  must(false, `market ${id}: a proposal of round ${round} appears in time`);
  throw new Stop("unreachable");
}

export async function awaitMarket(
  id: bigint,
  done: (m: ChainMarket | null) => boolean,
  byS: number,
  what: string,
): Promise<ChainMarket | null> {
  while (nowSecs() < byS) {
    const m = await patiently(() => chainMarket(id.toString()), null);
    if (done(m)) return m;
    await sleep(5_000);
  }
  must(false, what);
  return null;
}

/** The proposal's on chain evidence hash is the bundle hash of the rows the mirror
 * marked used (AC-10), and the transaction carries the oracle's Ed25519 attestation. */
export async function checkProposalRecord(
  label: string,
  id: bigint,
  p: ProposalRead,
  oracle: PublicKey,
): Promise<void> {
  // The proposer writes the mirror row and links its evidence right after the chain
  // confirms: allow it a minute.
  for (let i = 0; i < 12; i++) {
    const n = (
      await getDb().execute(sql`
      select count(*)::int as n from market_proposals p join markets m on m.id = p.market_id
      join evidence e on e.proposal_id = p.id
      where m.market_id = ${id.toString()}::numeric and p.round = ${p.round} and p.agent_run_id is not null`)
    ).rows as { n: number }[];
    if ((n[0]?.n ?? 0) > 0) break;
    await sleep(5_000);
  }
  const rows = (
    await getDb().execute(sql`
      select p.tx_sig, p.agent_run_id::text as run, p.status::text as status,
             (select coalesce(json_agg(e.content_sha256), '[]'::json) from evidence e where e.proposal_id = p.id and e.review_status = 'used') as digests
      from market_proposals p join markets m on m.id = p.market_id
      where m.market_id = ${id.toString()}::numeric and p.round = ${p.round}`)
  ).rows as { tx_sig: string | null; run: string | null; status: string; digests: string[] }[];
  const r = rows[0];
  if (!check(r !== undefined, `${label}: the proposal is mirrored`)) return;
  check(r!.run !== null, `${label}: the mirror links the agent run behind it`);
  const sorted = [...new Set(r!.digests)].sort();
  const bundle = createHash("sha256")
    .update(Buffer.concat(sorted.map((h) => Buffer.from(h, "hex"))))
    .digest();
  check(
    r!.digests.length > 0 && bundle.equals(p.evidenceHash),
    `${label}: the evidence hash on chain is the bundle of the used rows (AC-10)`,
    `${r!.digests.length} row(s)`,
  );
  if (!r!.tx_sig) return void check(false, `${label}: the proposal's transaction is recorded`);
  const tx = await conn.getTransaction(r!.tx_sig, {
    commitment: "confirmed",
    maxSupportedTransactionVersion: 0,
  });
  const keys = tx?.transaction.message.staticAccountKeys ?? [];
  const ixs = tx?.transaction.message.compiledInstructions ?? [];
  const ed = ixs.find(
    (ix) => keys[ix.programIdIndex]?.toBase58() === "Ed25519SigVerify111111111111111111111111111",
  );
  const signer = ed ? new PublicKey(Buffer.from(ed.data).subarray(16, 48)) : null;
  check(
    signer?.equals(oracle) ?? false,
    `${label}: the proposal carries the oracle's GEVPROP1 co signature (AC-13)`,
    link(r!.tx_sig),
  );
}

/** The final transaction the indexer mirrored for a market (the finalize, the decision
 * or the expiry), once it is there (the indexer reads at finalized commitment). */
export async function finalSig(id: bigint): Promise<string | null> {
  for (let i = 0; i < 24; i++) {
    const r = (
      await getDb().execute(sql`
      select r.tx_sig from resolutions r join markets m on m.id = r.market_id where m.market_id = ${id.toString()}::numeric`)
    ).rows as { tx_sig: string | null }[];
    if (r[0]?.tx_sig) return r[0].tx_sig;
    await sleep(5_000);
  }
  return null;
}

/** What the market panel shows: the resolution route's own answer. */
export async function panel(id: bigint) {
  const res = await resolutionRoute(new Request(`http://local/api/markets/${id}/resolution`), {
    params: Promise.resolve({ id: id.toString() }),
  });
  return fromDto((await res.json()) as ResolutionDto);
}
