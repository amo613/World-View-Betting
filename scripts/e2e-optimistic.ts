// Devnet acceptance for optimistic resolution (spec 0017 acceptance Part 3, steps 5 to
// 9 and 13): six markets at once on the deterministic `mock` source (its query is the
// value: 42 against "at least 10" proposes Yes), resolved by the running engine's agent
// and decided by the admin through the engine, exactly as the admin console does:
//   A  undisputed: the agent proposes with the oracle's co signature, the window
//      passes, the agent finalizes; claims pay claimAmount of the settlement
//   B  disputed, overturned to No: the disputer gets the bond back plus half of the
//      proposer's, the reserve the other half
//   C  disputed, upheld: both bonds land in the reserve (the keeper proposed from it)
//   D  disputed, no decision: the dispute expires, the market voids with reason 7,
//      both bonds return in full
//   E  an early admin proposal halts trading; a dispute and the admin's rejection
//      reopen it before close; the agent's later round finalizes
//   F  the takedown of a live proposal: void with reason 3, the bond back to the reserve
//   G  a live truth_posts market at a count today's posts already reached: through the
//      create dialog's own function the AI approval refuses it as already decided
//      (AC-29); as a system draft it runs live: the poller stores the posts as
//      evidence, halts trading, proposes early with the posts' bundle hash, and the
//      agent finalizes after the window (AC-8, AC-13, AC-15)
// plus the refusals of AC-14: a wallet with less than 1 tUSDC at stake and a session
// key cannot dispute. Short windows are set with update_config and restored after:
// challenge 120 s, dispute timeout 300 s. Every step checks the chain, the mirror rows
// and the resolution route the market panel reads. About 25 minutes; needs the engine
// running with ADMIN_ENGINE_SECRET set.
//   npx tsx --tsconfig apps/web/tsconfig.json scripts/e2e-optimistic.ts
import { Keypair, PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { sql } from "drizzle-orm";
import { admin, sendTx, sleep } from "./lib";
import {
  MARKET_STATUS,
  POOL_CONFIG,
  PROPOSAL_STATUS,
} from "../packages/domain/src/program/constants";
import {
  bondEscrowPda,
  disputeProposalIx,
  marketPda,
  positionPda,
  seedReservePda,
} from "../packages/domain/src/program/client";
import {
  bondForPot,
  settleVoid,
  settleWinner,
  splitBonds,
} from "../packages/domain/src/pricing/pool";
import { getDb } from "../apps/web/lib/db";
import { getProgram } from "../apps/web/lib/solana";
import { TradeRefused, buildDispute, disputeReasonHash } from "../apps/web/lib/tx";
import { engineAdmin } from "../apps/web/lib/engine-admin";
import { createDraft, draftStatus } from "../apps/web/features/market-create/db";
import { marketIdForDraft } from "../apps/web/features/market-create/oracle";
import {
  Stop,
  USD,
  buy,
  must,
  chainMarket,
  check,
  claim,
  conn,
  expectedClaim,
  failureCount,
  fundedWallet,
  mint,
  nowSecs,
  patiently,
  run,
  sameSettlement,
  solvency,
  tokenAt,
  txTokenDelta,
  usd,
  usdc,
} from "./e2e-lib";
import {
  awaitMarket,
  awaitProposal,
  awaitPublished,
  checkProposalRecord,
  configArgs,
  finalSig,
  openSystemMarket,
  panel,
  proposal,
  setWindows,
  type ProposalRead,
} from "./e2e-optimistic-lib";

const CHALLENGE_SECS = 120;
const DISPUTE_TIMEOUT_SECS = 300;
const program = getProgram();

const escrow = (marketId: bigint) =>
  conn
    .getTokenAccountBalance(bondEscrowPda(marketPda(marketId)), "confirmed")
    .then((r) => BigInt(r.value.amount))
    .catch(() => 0n);

const openMarket = (label: string, closeAt: number, resolveAt: number) =>
  openSystemMarket({ label, closeAt, resolveAt });

async function dispute(label: string, id: bigint, who: Keypair, reason: string): Promise<boolean> {
  const built = await buildDispute(who.publicKey, id, reason);
  check(
    built.signer === "owner",
    `${label}: the dispute is signed by the main wallet, never a session key`,
  );
  const sig = await run(
    `${label}: dispute`,
    built,
    { owner: who },
    { marketId: id.toString(), disputeReason: reason },
  );
  if (!sig) return false;
  const rows = (
    await getDb().execute(sql`
      select d.reason, d.reason_sha256 from market_disputes d join market_proposals p on p.id = d.proposal_id
      join markets m on m.id = p.market_id where m.market_id = ${id.toString()}::numeric order by p.round desc limit 1`)
  ).rows as { reason: string | null; reason_sha256: string }[];
  check(
    rows[0]?.reason === reason.trim() &&
      rows[0]?.reason_sha256 === disputeReasonHash(reason).toString("hex"),
    `${label}: the reason text is stored and its sha256 is the one on chain (AC-14)`,
  );
  return true;
}

async function main(): Promise<void> {
  const a = admin();
  const t0 = nowSecs();
  const before = await configArgs();
  const oracle = before.args.oraclePubkey;
  console.log(
    `program ${program.programId.toBase58()}, reserve ${usd(await tokenAt(seedReservePda()))}`,
  );
  await setWindows(CHALLENGE_SECS, DISPUTE_TIMEOUT_SECS);
  check(
    true,
    `short windows for the run: challenge ${CHALLENGE_SECS} s, dispute timeout ${DISPUTE_TIMEOUT_SECS} s`,
  );
  // Restored to the deployed values (spec 0017: 2 hours and 72 hours), also after a run
  // that ended early and left the short ones behind.
  const restore = {
    challenge: POOL_CONFIG.challengeWindowSecs,
    dispute: POOL_CONFIG.disputeTimeoutSecs,
  };
  try {
    await flow(a, t0, oracle);
  } finally {
    await setWindows(restore.challenge, restore.dispute);
    const after = await configArgs();
    check(
      after.args.challengeWindowSecs === restore.challenge &&
        after.args.disputeTimeoutSecs === restore.dispute,
      "the windows are restored",
      `challenge ${after.args.challengeWindowSecs} s, dispute ${after.args.disputeTimeoutSecs} s`,
    );
  }
  console.log(`done in ${Math.round((nowSecs() - t0) / 60)} min, ${failureCount()} failure(s)`);
}

/** G: the live tracer kind, end to end on the real mirror feed. */
async function liveTruth(a: Keypair, oracle: PublicKey): Promise<void> {
  const creator = await fundedWallet(a, 0.05, 0n);
  // The smallest count today's earlier runs did not use (the same market for the same
  // day returns the first one); today's posts already reached it.
  const used = (
    await getDb().execute(sql`
      select distinct (coalesce(resolved_binding, proposed_binding)->'params'->>'threshold')::int as t from market_drafts
      where kind = 'truth_posts' and created_at > now() - interval '30 hours'`)
  ).rows as { t: number }[];
  const threshold = [1, 2, 3, 4, 5, 6, 7, 8].find((t) => !used.some((u) => u.t === t)) ?? 9;
  // Through the create dialog's own function, a market today's posts already decide is
  // refused by the AI approval (AC-29 "not already decided").
  const user = {
    userId: `e2e:${creator.publicKey.toBase58()}`,
    wallet: creator.publicKey.toBase58(),
  };
  const created = await createDraft(
    user,
    {
      template: "truth_posts",
      name: "Donald J. Trump",
      latitude: 38.8977,
      longitude: -77.0365,
      threshold,
      horizonSecs: 0,
    },
    nowSecs(),
  );
  must(
    created.ok && !created.reused,
    "G: the server validates and writes a new draft for the AI review",
    created.ok ? created.question : created.error,
  );
  if (!created.ok) return;
  let st = await draftStatus(created.draftId);
  for (let i = 0; i < 60 && st?.status !== "rejected" && st?.status !== "published"; i++) {
    await sleep(2_000);
    st = await draftStatus(created.draftId);
  }
  check(
    st?.status === "rejected" && (st.error ?? "").includes("already decided"),
    "G: the AI approval refuses a user market today's posts already decide (AC-29)",
    st?.error ?? st?.status ?? "",
  );
  // The live path itself runs on the same market as a system draft (the factory path).
  const copied = (
    await getDb().execute(sql`
      insert into market_drafts (question, category, proposed_binding, resolved_binding, proposed_outcomes, proposed_location, proposed_resolve_at, status,
                                 validation_status, dedup_hash, published_by, filled_params, kind, resolution_mode, rules_text, deadline_kind, cancel_rule)
      select question, category, proposed_binding, resolved_binding, proposed_outcomes, proposed_location, proposed_resolve_at, 'pending',
             'valid', ${`${created.draftId}:live`}, 'system', filled_params, kind, resolution_mode, rules_text, deadline_kind, cancel_rule
      from market_drafts where id = ${created.draftId}::bigint
      returning id::text as id`)
  ).rows as { id: string }[];
  const id = marketIdForDraft(BigInt(copied[0]!.id));
  await awaitPublished([id]);
  const rules = (
    await getDb().execute(
      sql`select kind::text as kind, resolution_mode::text as mode, rules_text from markets where market_id = ${id.toString()}::numeric`,
    )
  ).rows as { kind: string; mode: string; rules_text: string | null }[];
  check(
    rules[0]?.kind === "truth_posts" &&
      rules[0].mode === "optimistic" &&
      (rules[0].rules_text ?? "").includes("replies"),
    "G: the market carries its kind, the optimistic mode and the rules text (AC-2)",
  );
  // The poller runs every 10 minutes (every minute near a threshold): allow one full period.
  const p = await awaitProposal(id, 0, nowSecs() + 12 * 60);
  const m = (await chainMarket(id.toString()))!;
  check(
    p.isEarly && p.outcome === 0 && m.status === MARKET_STATUS.SUSPENDED,
    `G: the count reached ${threshold}: trading halted and Yes proposed early (AC-8, AC-15)`,
    `observed ${p.observedValue} posts`,
  );
  const posts = (
    await getDb().execute(sql`
    select count(*)::int as n, count(*) filter (where e.review_status = 'used')::int as used from evidence e join markets m on m.id = e.market_id
    where m.market_id = ${id.toString()}::numeric and e.origin = 'feed'`)
  ).rows as { n: number; used: number }[];
  check(
    BigInt(posts[0]?.used ?? 0) === p.observedValue,
    "G: every counted post is stored as used evidence, one row per post",
    `${posts[0]?.n} stored, ${posts[0]?.used} used`,
  );
  await checkProposalRecord("G", id, p, oracle);
  const done = await awaitMarket(
    id,
    (x) => x?.status === MARKET_STATUS.RESOLVED,
    nowSecs() + CHALLENGE_SECS + 180,
    "G: the agent finalizes after the window",
  );
  check(done?.winningOutcome === 0, "G: the live truth_posts market resolved Yes (AC-16)");
}

async function flow(a: Keypair, t0: number, oracle: PublicKey): Promise<void> {
  const t1 = await fundedWallet(a, 0.3, 500n * USD);
  const t2 = await fundedWallet(a, 0.3, 500n * USD);
  const t3 = await fundedWallet(a, 0.1, 10n * USD);
  // The engine opens a market only with at least 10 minutes of trading left: room for a slow publish.
  const closeAt = t0 + 15 * 60;
  const resolveAt = t0 + 16 * 60;
  const labels = [
    "A undisputed",
    "B overturned",
    "C upheld",
    "D expired",
    "E early rejected",
    "F takedown",
  ] as const;
  const ids = await Promise.all(labels.map((l) => openMarket(l, closeAt, resolveAt)));
  const [A, B, C, D, E, F] = ids as [bigint, bigint, bigint, bigint, bigint, bigint];
  console.log(labels.map((l, i) => `${l}: ${ids[i]}`).join(", "));
  await awaitPublished(ids);
  const nobody = PublicKey.default;
  // G runs beside the rest; its checks print as they happen.
  const g = liveTruth(a, oracle).catch((e: unknown) => {
    if (!(e instanceof Stop))
      check(
        false,
        "G: the live truth_posts run completes",
        e instanceof Error ? e.message : String(e),
      );
  });

  // Trades: Yes by trader 1 everywhere, No by trader 2 where it disputes, a dust stake by trader 3.
  for (const [i, id] of ids.entries())
    await buy(`${labels[i]}: trader 1 buys 20 Yes`, id.toString(), 0, 20n * USD, t1, null, nobody);
  for (const id of [B, C, D, E])
    await buy(`market ${id}: trader 2 buys 5 No`, id.toString(), 1, 5n * USD, t2, null, nobody);
  await buy(
    "A: trader 3 buys 0.5 No (under the dispute floor)",
    A.toString(),
    1,
    500_000n,
    t3,
    null,
    nobody,
  );

  // E: an early admin proposal halts trading at once (AC-15); disputed and rejected, trading reopens.
  const eSig = await engineAdmin(E.toString(), "propose", {
    outcome: 0,
    value: 42,
    note: "E2E: the mock value is 42, known early",
  });
  const eP = await awaitProposal(E, 0, nowSecs() + 60);
  const eM = await chainMarket(E.toString());
  check(
    eP.isEarly && eM?.status === MARKET_STATUS.SUSPENDED,
    "E: the early admin proposal suspends trading in the same instruction",
    eSig.sig,
  );
  await checkProposalRecord("E", E, eP, oracle);
  await dispute("E", E, t2, "E2E: premature, the window is still open and nothing is final yet");
  await engineAdmin(E.toString(), "decide", { decision: 3, outcome: 0 });
  const eReopened = await awaitMarket(
    E,
    (x) => x?.status === MARKET_STATUS.OPEN,
    nowSecs() + 60,
    "E: the market reads open again",
  );
  check(
    eReopened?.status === MARKET_STATUS.OPEN,
    "E: rejected before close, trading reopens (AC-15, AC-17)",
  );
  await buy(
    "E: trader 1 trades again after the reopening",
    E.toString(),
    0,
    5n * USD,
    t1,
    null,
    nobody,
  );

  // The agent proposes at resolve_at (no hold for this kind). The challenge window is 120 s, so
  // B, C and D are disputed and F taken down the moment each proposal shows up; the
  // records are checked after. Trading closed long before, so every pot is final now.
  console.log(
    `waiting for the agent's proposals after ${new Date(resolveAt * 1000).toISOString()} ...`,
  );
  const cfg = await configArgs();
  // The agent passes every 30 s; ten minutes of patience ride out a short network outage.
  const byS = resolveAt + 10 * 60;
  // The pots the bonds are sized on: no trade happens after the last one above.
  const pots = new Map<bigint, bigint>();
  for (const id of ids) {
    const m = (await chainMarket(id.toString()))!;
    pots.set(id, m.poolAmount + m.bonusAmount);
  }
  const proposals = new Map<bigint, ProposalRead>();
  for (const [label, id] of [
    ["B", B],
    ["C", C],
    ["D", D],
  ] as const) {
    const p = await awaitProposal(id, 0, byS);
    proposals.set(id, p);
    const before = await usdc(t2.publicKey);
    await dispute(
      label,
      id,
      t2,
      `E2E: dispute ${label}, the proposed Yes is contested for the test`,
    );
    const d = (await proposal(id, 0))!;
    check(
      d.status === PROPOSAL_STATUS.disputed && d.disputeBond === d.bond,
      `${label}: disputed with a bond equal to the proposal's`,
    );
    check(
      before - (await usdc(t2.publicKey)) === d.bond,
      `${label}: the disputer paid exactly the bond`,
    );
    check((await escrow(id)) === 2n * d.bond, `${label}: the escrow holds both bonds`);
  }

  // F: the takedown of a live proposal returns its bond in the same instruction.
  proposals.set(F, await awaitProposal(F, 0, byS));
  const fSig = (await engineAdmin(F.toString(), "void")).sig;
  const fM = await awaitMarket(
    F,
    (x) => x?.status === MARKET_STATUS.VOID,
    nowSecs() + 60,
    "F: the market reads void",
  );
  check(
    fM?.status === MARKET_STATUS.VOID,
    "F: the admin takedown voids a market with a live proposal (AC-19)",
  );
  const fBack = await txTokenDelta(fSig, seedReservePda());
  check(
    fM !== null && fBack === proposals.get(F)!.bond + fM.settlement.seedDue,
    "F: in the same transaction the proposer's bond and the seed's due went back to the reserve",
    `reserve ${usd(fBack)} = bond ${usd(proposals.get(F)!.bond)} + seed due ${usd(fM?.settlement.seedDue ?? 0n)}`,
  );

  // A (in its window): under 1 tUSDC at stake, and a session key, cannot dispute (AC-14).
  proposals.set(A, await awaitProposal(A, 0, byS));
  let refused = false;
  try {
    await buildDispute(t3.publicKey, A, "E2E: a dust stake must not be able to dispute");
  } catch (e) {
    refused = e instanceof TradeRefused;
  }
  check(refused, "A: a wallet with less than 1 tUSDC at stake cannot dispute (AC-14)");
  const sessionKey = Keypair.generate();
  const raw = await disputeProposalIx(
    program,
    sessionKey.publicKey,
    getAssociatedTokenAddressSync(mint, sessionKey.publicKey, true),
    A,
    0,
    disputeReasonHash("session"),
  );
  let sessionRefused = false;
  try {
    await sendTx(conn, [raw], [a, sessionKey]);
  } catch {
    sessionRefused = true;
  }
  check(sessionRefused, "A: a session key (no position of its own) cannot dispute (AC-14)");
  proposals.set(E, await awaitProposal(E, 1, byS));

  // Every proposal: Yes on 42, the bond max(10 tUSDC, 1 % of the pot), the co signature, the evidence hash.
  for (const [label, id] of [
    ["A", A],
    ["B", B],
    ["C", C],
    ["D", D],
    ["E", E],
    ["F", F],
  ] as const) {
    const p = proposals.get(id)!;
    const pot = pots.get(id)!;
    check(
      p.outcome === 0 &&
        p.observedValue === 42n &&
        !p.isEarly &&
        p.bond === bondForPot(cfg.args.proposalBond, cfg.args.bondPotBps, pot),
      `${label}: the agent proposed Yes on the value 42 with the bond max(10 tUSDC, 1 % of the pot)`,
      `bond ${usd(p.bond)}, pot ${usd(pot)}`,
    );
    await checkProposalRecord(label, id, p, oracle);
  }
  const view = await panel(A);
  check(
    view.proposal?.status === "in_challenge" && view.evidence.length > 0,
    "A: the market panel shows the proposal, its countdown and the evidence (AC-22)",
  );

  // B overturned to No; C upheld (the admin console's decide route calls the same engine action).
  for (const [label, id, decision] of [
    ["B", B, 2],
    ["C", C, 1],
  ] as const) {
    const p = (await proposal(id, 0))!;
    const pre = (await chainMarket(id.toString()))!;
    const dSig = (
      await engineAdmin(id.toString(), "decide", { decision, outcome: decision === 2 ? 1 : 0 })
    ).sig;
    const m = (await awaitMarket(
      id,
      (x) => x?.status === MARKET_STATUS.RESOLVED,
      nowSecs() + 60,
      `${label}: the market reads resolved`,
    ))!;
    // Measured inside the decision's own transaction; the seed's due returns to the reserve with it.
    const t2Got = await txTokenDelta(dSig, getAssociatedTokenAddressSync(mint, t2.publicKey, true));
    const reserveGot = (await txTokenDelta(dSig, seedReservePda())) - m.settlement.seedDue;
    if (decision === 2) {
      const s = splitBonds(p.disputeBond, p.bond);
      check(
        m.status === MARKET_STATUS.RESOLVED && m.winningOutcome === 1,
        "B: overturned, the market resolves No (AC-17)",
      );
      check(
        t2Got === s.toRight && reserveGot === s.toReserve,
        "B: the disputer got the bond back plus half the proposer's, the reserve the rest",
        `disputer ${usd(t2Got)}, reserve ${usd(reserveGot)} besides the seed's due`,
      );
    } else {
      check(
        m.status === MARKET_STATUS.RESOLVED && m.winningOutcome === 0,
        "C: upheld, the proposal stands (AC-17)",
      );
      check(
        t2Got === 0n && reserveGot === p.bond + p.disputeBond,
        "C: both bonds landed in the reserve",
        `reserve ${usd(reserveGot)} besides the seed's due`,
      );
    }
    const winner = decision === 2 ? 1 : 0;
    const expect = settleWinner(
      pre.poolAmount + pre.bonusAmount,
      pre.q[winner]!,
      pre.seedShares,
      pre.seedCost,
      pre.costBasisTotal,
    );
    check(
      sameSettlement(m.settlement, expect),
      `${label}: the settlement is settleWinner of the pool (spec 0018 AC-7)`,
    );
    check((await escrow(id)) === 0n, `${label}: the escrow is empty`);
  }

  // A and E finalize after the window; D's dispute expires after the timeout.
  for (const [label, id] of [
    ["A", A],
    ["E", E],
  ] as const) {
    const pre = (await chainMarket(id.toString()))!;
    const m = await awaitMarket(
      id,
      (x) => x?.status === MARKET_STATUS.RESOLVED,
      nowSecs() + CHALLENGE_SECS + 180,
      `${label}: the agent finalizes after the window`,
    );
    check(
      m?.winningOutcome === 0,
      `${label}: undisputed, the market resolves to the proposed Yes (AC-16)`,
    );
    const finSig = await finalSig(id);
    const back = finSig ? await txTokenDelta(finSig, seedReservePda()) : -1n;
    check(
      m !== null && back === proposals.get(id)!.bond + m.settlement.seedDue,
      `${label}: in the finalize transaction the proposer's bond and the seed's due returned to the reserve`,
      `reserve ${usd(back)}`,
    );
    const expect = settleWinner(
      pre.poolAmount + pre.bonusAmount,
      pre.q[0]!,
      pre.seedShares,
      pre.seedCost,
      pre.costBasisTotal,
    );
    check(
      m !== null && sameSettlement(m.settlement, expect),
      `${label}: the settlement is settleWinner of the pool`,
    );
  }
  const dPre = (await chainMarket(D.toString()))!;
  const dM = await awaitMarket(
    D,
    (x) => x?.status === MARKET_STATUS.VOID,
    nowSecs() + DISPUTE_TIMEOUT_SECS + 180,
    "D: the dispute expires without a decision",
  );
  const dBond = proposals.get(D)!.bond;
  const expSig = await finalSig(D);
  const dDisputer = expSig
    ? await txTokenDelta(expSig, getAssociatedTokenAddressSync(mint, t2.publicKey, true))
    : -1n;
  const dReserve = expSig ? await txTokenDelta(expSig, seedReservePda()) : -1n;
  check(
    dM !== null && dDisputer === dBond && dReserve === dBond + dM.settlement.seedDue,
    "D: in the expiry transaction both bonds returned in full (AC-18)",
    `disputer ${usd(dDisputer)}, reserve ${usd(dReserve)}`,
  );
  check(
    dM !== null &&
      sameSettlement(
        dM.settlement,
        settleVoid(
          dPre.poolAmount + dPre.bonusAmount,
          dPre.seedShares,
          dPre.seedCost,
          dPre.costBasisTotal,
        ),
      ),
    "D: voided, refunds follow settleVoid (spec 0018 AC-8)",
  );
  const vReason = (
    await getDb().execute(
      sql`select r.void_reason::text as r from resolutions r join markets m on m.id = r.market_id where m.market_id = ${D.toString()}::numeric`,
    )
  ).rows as { r: string }[];
  check(
    vReason[0]?.r === "dispute_timeout",
    "D: the mirror records the void reason dispute_timeout",
    vReason[0]?.r ?? "no row",
  );

  // Claims on every market, each exactly claimAmount of its settlement.
  for (const id of ids) {
    const m = (await chainMarket(id.toString()))!;
    for (const [who, k] of [
      ["trader 1", t1],
      ["trader 2", t2],
      ["trader 3", t3],
    ] as const) {
      const amount = await expectedClaim(id.toString(), k.publicKey, m);
      const has =
        (await patiently(
          () =>
            program.account.position.fetchNullable(
              positionPda(marketPda(id), k.publicKey),
              "confirmed",
            ),
          null,
        )) !== null;
      if (has) await claim(`market ${id}: ${who} claims`, id.toString(), k, amount);
    }
  }
  const panelB = await panel(B);
  check(
    panelB.dispute?.decision === "overturned" &&
      panelB.dispute.reason !== null &&
      panelB.dispute.payoutDisputer ===
        splitBonds(proposals.get(B)!.bond, proposals.get(B)!.bond).toRight,
    "B: the market panel shows the decision, the reason and the disputer's payout (AC-22)",
  );
  await g;
  await solvency("end");
}

main()
  .catch((e) => {
    if (!(e instanceof Stop)) {
      console.error(e);
      check(
        false,
        "the run ended without an unexpected error",
        e instanceof Error ? e.message : String(e),
      );
    }
  })
  .finally(() => process.exit(failureCount()));
