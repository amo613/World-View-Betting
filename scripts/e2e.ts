// Devnet acceptance for the parimutuel pools (spec 0018 AC-14): the user's whole path
// through the SAME functions the app runs, never a shortcut.
//
//   create    features/market-create/db.ts createDraft (a yes/no market and a four
//             outcome range market, spec 0018 AC-9)
//   publish   the running engine (apps/engine/src/publish.rs): the seed comes from
//             the program's reserve (AC-3), polled with draftStatus as the dialog does
//   the page  lib/markets.ts listMarkets -> toDto -> JSON -> fromDto (/api/markets and
//             Home.tsx): every quote below starts from what the page shows
//   session   lib/tx.ts buildCreateSession, signed by the owner (the Privy wallet's part)
//   trades    features/trade/quote.ts quoteBuy / quoteSell with minOutOf as the minimum
//             (the ticket's submit, never 0), lib/tx.ts buildBuy / buildSell, the
//             session key signing locally, lib/execute.ts executeSigned
//   fees      every trade splits its 1.5 % fee: 25 % into the pool's bonus, 25 % to the
//             creator, the rest to the reserve until its target, then the treasury (AC-4)
//   void      the admin voids the range market; the refund is claimAmount of the fixed
//             settlement (AC-8)
//   resolve   the keeper resolves the yes/no market from the flight median (adsb.lol,
//             adsb.fi and OpenSky, spec 0017) at its resolve time;
//             every claim is claimAmount of the fixed settlement (AC-7)
//   close     the engine's close crank closes the claimed out markets (dust to the reserve)
//   solvency  the collateral vault holds Config.total_booked after every step (AC-2)
//
// Every step prints PASS or FAIL (with its Solscan link); the exit code is the number
// of failures. About 70 minutes, most of it waiting for the resolve time:
//   npx tsx --tsconfig apps/web/tsconfig.json scripts/e2e.ts
import { admin, sendTx, sleep } from "./lib";
import { MARKET_STATUS, VOID_REASON } from "../packages/domain/src/program/constants";
import { seedReservePda, voidMarketIx } from "../packages/domain/src/program/client";
import { ceilC, settleVoid, settleWinner } from "../packages/domain/src/pricing/pool";
import { createSessionKey } from "../apps/web/features/account/session-key";
import { getProgram } from "../apps/web/lib/solana";
import { buildCreateSession } from "../apps/web/lib/tx";
import {
  Stop,
  USD,
  buy,
  chainConfig,
  chainMarket,
  chainPosition,
  check,
  claim,
  conn,
  createAndPublish,
  expectedClaim,
  failureCount,
  fundedWallet,
  link,
  must,
  nowSecs,
  pageMarket,
  patiently,
  run,
  sameSettlement,
  sell,
  solvency,
  tokenAt,
  usd,
  type ChainMarket,
} from "./e2e-lib";

async function main(): Promise<void> {
  const a = admin();
  const t0 = nowSecs();
  const cfg = await chainConfig();
  console.log(
    `program ${getProgram().programId.toBase58()}, reserve ${usd(await tokenAt(seedReservePda()))}, target ${usd(cfg.reserveTarget)}`,
  );
  await solvency("start");

  // Three fresh wallets: the creator (never trades) and two traders.
  const creator = await fundedWallet(a, 0.05, 0n);
  const t1 = await fundedWallet(a, 0.3, 500n * USD);
  const t2 = await fundedWallet(a, 0.3, 500n * USD);
  const creatorUser = { userId: `e2e:${creator.publicKey.toBase58()}`, wallet: creator.publicKey };
  console.log(
    `creator ${creator.publicKey.toBase58()}, traders ${t1.publicKey.toBase58()} ${t2.publicKey.toBase58()}`,
  );

  // 1. A yes/no pool through the create dialog's path: flights over Frankfurt in an hour.
  // A threshold of its own per run: an equal open market would be reused (the dedup).
  const place = { name: "Frankfurt Airport", latitude: 50.0379, longitude: 8.5622 };
  const threshold = 10 * (5 + (t0 % 30));
  const reserveBefore = await tokenAt(seedReservePda());
  const yesNo = await createAndPublish("yes/no market", creatorUser, {
    template: "flights",
    ...place,
    threshold,
    horizonSecs: 3_600,
  });
  const s = cfg.seedSharesPerOutcome;
  const m0 = await chainMarket(yesNo);
  must(m0 !== null, "the pool account exists");
  check(
    m0!.q.every((v) => v === s) &&
      m0!.seedCost === ceilC([s, s]) &&
      m0!.poolAmount === m0!.seedCost,
    "the pool opens with s shares per outcome, paid C0 from the reserve (AC-3)",
    `q ${m0!.q.map(usd).join("/")}, C0 ${usd(m0!.seedCost)}`,
  );
  check(
    reserveBefore - (await tokenAt(seedReservePda())) === m0!.seedCost,
    "the reserve paid exactly C0",
  );
  const page0 = await pageMarket(yesNo, t1.publicKey);
  check(
    page0.q.every((v) => v === s) && page0.poolAmount === m0!.poolAmount,
    "the page shows the chain's pool (mirror)",
  );
  await solvency("after open");

  // 2. A trading session for trader 1 (one owner signature, then no popups).
  const local = createSessionKey(t1.publicKey.toBase58());
  const sessionKey = local.keypair;
  const sessionSig = await run(
    "create a trading session",
    await buildCreateSession(t1.publicKey, sessionKey.publicKey, local.expiresTs),
    { owner: t1 },
  );
  must(sessionSig !== null, "the session exists");

  // 3. Trades: trader 1 buys yes through the session, trader 2 buys no with the wallet,
  // trader 1 sells a third of the yes shares.
  await buy(
    "trader 1 buys 40 yes (session)",
    yesNo,
    0,
    40n * USD,
    t1,
    sessionKey,
    creator.publicKey,
  );
  await buy("trader 2 buys 25 no (wallet)", yesNo, 1, 25n * USD, t2, null, creator.publicKey);
  const held = (await chainPosition(yesNo, t1.publicKey))!.shares[0]!;
  await sell(
    "trader 1 sells a third of the yes shares (session)",
    yesNo,
    0,
    held / 3n,
    t1,
    sessionKey,
    creator.publicKey,
  );
  const pageAfter = await pageMarket(yesNo, t1.publicKey);
  const mAfter = (await chainMarket(yesNo))!;
  check(
    pageAfter.q.every((v, i) => v === mAfter.q[i]) &&
      pageAfter.poolAmount === mAfter.poolAmount &&
      pageAfter.bonusAmount === mAfter.bonusAmount,
    "the page's pool equals the chain after the trades",
  );

  // 4. A four outcome range market (AC-9), a buy, then the admin voids it (AC-8).
  const range = await createAndPublish("range market", creatorUser, {
    template: "flights",
    ...place,
    threshold,
    boundaries: [threshold, threshold + 30, threshold + 60],
    horizonSecs: 3_600,
  });
  const r0 = (await chainMarket(range))!;
  check(
    r0.q.length === 4 && r0.seedCost === ceilC([s, s, s, s]),
    "the range market opens with four outcomes seeded",
    `C0 ${usd(r0.seedCost)}`,
  );
  const rangePage = await pageMarket(range, t2.publicKey);
  check(
    rangePage.outcomeLabels.length === 4,
    "the page shows four outcome labels",
    rangePage.outcomeLabels.join(" | "),
  );
  await buy(
    "trader 2 buys 15 of outcome 3 (wallet)",
    range,
    2,
    15n * USD,
    t2,
    null,
    creator.publicKey,
  );
  const rBefore = (await chainMarket(range))!;
  const voidSig = await sendTx(
    conn,
    [await voidMarketIx(getProgram(), a.publicKey, BigInt(range), VOID_REASON.admin)],
    [a],
  );
  const rVoid = (await chainMarket(range))!;
  const expectVoid = settleVoid(
    rBefore.poolAmount + rBefore.bonusAmount,
    rBefore.seedShares,
    rBefore.seedCost,
    rBefore.costBasisTotal,
  );
  check(rVoid.status === MARKET_STATUS.VOID, "the admin voided the range market", link(voidSig));
  check(
    sameSettlement(rVoid.settlement, expectVoid),
    "the void settlement is settleVoid of the pool (AC-8)",
    `refund pot ${usd(expectVoid.refundPot)}, seed due ${usd(expectVoid.seedDue)}`,
  );
  await claim(
    "trader 2 claims the refund",
    range,
    t2,
    await expectedClaim(range, t2.publicKey, rVoid),
  );

  // 5. The keeper resolves the yes/no market from adsb.lol at its resolve time.
  const resolveAt = mAfter.resolveAt;
  console.log(
    `waiting for the keeper to resolve market ${yesNo} after ${new Date(resolveAt * 1000).toISOString()} ...`,
  );
  const pre = (await chainMarket(yesNo))!;
  let final: ChainMarket | null = null;
  while (nowSecs() < resolveAt + 45 * 60) {
    const m = await patiently(() => chainMarket(yesNo), null);
    if (m && (m.status === MARKET_STATUS.RESOLVED || m.status === MARKET_STATUS.VOID)) {
      final = m;
      break;
    }
    await sleep(20_000);
  }
  must(
    final !== null,
    "the keeper finalized the yes/no market within 45 minutes of its resolve time",
  );
  if (final!.status === MARKET_STATUS.RESOLVED) {
    const expect = settleWinner(
      pre.poolAmount + pre.bonusAmount,
      pre.q[final!.winningOutcome]!,
      pre.seedShares,
      pre.seedCost,
      pre.costBasisTotal,
    );
    check(
      sameSettlement(final!.settlement, expect),
      `resolved to outcome ${final!.winningOutcome}: the settlement is settleWinner of the pool (AC-7)`,
      `seed due ${usd(expect.seedDue)} <= C0 ${usd(pre.seedCost)}`,
    );
  } else {
    check(true, "the keeper voided the yes/no market (the source could not settle it)");
  }
  for (const [label, t] of [
    ["trader 1", t1],
    ["trader 2", t2],
  ] as const) {
    await claim(`${label} claims`, yesNo, t, await expectedClaim(yesNo, t.publicKey, final!));
  }

  // 6. The engine's close crank closes both claimed out markets (sweep every 5 minutes).
  const closeBy = Date.now() + 7 * 60_000;
  let closed = false;
  while (Date.now() < closeBy && !closed) {
    closed = await patiently(
      async () => (await chainMarket(yesNo)) === null && (await chainMarket(range)) === null,
      false,
    );
    if (!closed) await sleep(15_000);
  }
  check(
    closed,
    "the engine closed both claimed out markets (dust to the reserve, rent to the keeper)",
  );
  await solvency("end");
  console.log(`done in ${Math.round((nowSecs() - t0) / 60)} min, ${failureCount()} failure(s)`);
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
