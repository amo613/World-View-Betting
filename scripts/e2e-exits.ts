// Devnet acceptance for conditional exits (spec 0019 AC-32), through the SAME
// functions the app runs: the create dialog's path for a fresh pool, the ticket's
// quotes and builders for the trades, lib/tx.ts buildPlaceExit / buildCancelExit
// (the trigger's direction and minimum payout are the server's), executeSigned for
// the mirror, the exits route for what the ticket lists, and the running engine's
// crank (apps/engine/src/keeper/exits.rs) for the sale itself.
//
//   1. trader 1 buys yes, sets a take profit above today's chance and a stop loss
//      below it, then cancels the stop loss;
//   2. trader 2 buys yes until the chance is past the take profit;
//   3. the engine sells the order within its 15 second pass: the ExitOrderExecuted
//      payout reaches trader 1's account, the order account closes, the position
//      is empty, the mirror shows the order executed, and the vault stays solvent.
//
// Every step prints PASS or FAIL; the exit code is the number of failures:
//   npx tsx --tsconfig apps/web/tsconfig.json scripts/e2e-exits.ts
import { NextRequest } from "next/server";
import { sql } from "drizzle-orm";
import { admin, sleep } from "./lib";
import { EXIT_DIRECTION } from "../packages/domain/src/program/constants";
import { exitOrderPda, marketPda } from "../packages/domain/src/program/client";
import { chanceBps } from "../packages/domain/src/pricing/pool";
import { GET as listExits } from "../apps/web/app/api/markets/[id]/exits/route";
import type { ExitOrderDto } from "../apps/web/features/trade/exit";
import { quoteBuy } from "../apps/web/features/trade/quote";
import { getDb } from "../apps/web/lib/db";
import { getProgram } from "../apps/web/lib/solana";
import { buildCancelExit, buildPlaceExit } from "../apps/web/lib/tx";
import {
  Stop,
  USD,
  buy,
  chainConfig,
  chainMarket,
  chainPosition,
  check,
  conn,
  createAndPublish,
  failureCount,
  fundedWallet,
  must,
  nowSecs,
  pageMarket,
  run,
  solvency,
  usd,
  usdc,
} from "./e2e-lib";

async function listed(marketId: string, wallet: string): Promise<ExitOrderDto[]> {
  const res = await listExits(
    new NextRequest(`http://local/api/markets/${marketId}/exits?wallet=${wallet}`),
    { params: Promise.resolve({ id: marketId }) },
  );
  return ((await res.json()) as { orders: ExitOrderDto[] }).orders;
}

async function main(): Promise<void> {
  const a = admin();
  const t0 = nowSecs();
  await solvency("start");
  const creator = await fundedWallet(a, 0.05, 0n);
  const t1 = await fundedWallet(a, 0.3, 100n * USD);
  const t2 = await fundedWallet(a, 0.3, 2_000n * USD);
  console.log(`traders ${t1.publicKey.toBase58()} ${t2.publicKey.toBase58()}`);

  const id = await createAndPublish(
    "yes/no market",
    { userId: `e2e:${creator.publicKey.toBase58()}`, wallet: creator.publicKey },
    {
      template: "flights",
      name: "Munich Airport",
      latitude: 48.3538,
      longitude: 11.7861,
      threshold: 10 * (5 + (t0 % 30)),
      horizonSecs: 3_600,
    },
  );

  // 1. Trader 1 buys yes and leaves two orders on it.
  await buy("trader 1 buys 3 yes", id, 0, 3n * USD, t1, null, creator.publicKey);
  const held = (await chainPosition(id, t1.publicKey))?.shares[0] ?? 0n;
  const c0 = chanceBps((await chainMarket(id))!.q)[0]!;
  const up = Math.min(c0 + 1_500, 9_800);
  const down = Math.max(c0 - 1_500, 200);
  console.log(`yes at ${c0 / 100} %, take profit ${up / 100} %, stop loss ${down / 100} %`);

  const placed = await run(
    "trader 1 sets a take profit",
    await buildPlaceExit(t1.publicKey, BigInt(id), 0, up, held),
    { owner: t1 },
    { marketId: id },
  );
  must(placed !== null, "the take profit is on chain");
  const stop = await run(
    "trader 1 sets a stop loss",
    await buildPlaceExit(t1.publicKey, BigInt(id), 0, down, held),
    { owner: t1 },
    { marketId: id },
  );
  must(stop !== null, "the stop loss is on chain");
  let orders = await listed(id, t1.publicKey.toBase58());
  check(
    orders.length === 2 &&
      orders.some((o) => o.direction === EXIT_DIRECTION.atOrAbove && o.triggerBps === up) &&
      orders.some((o) => o.direction === EXIT_DIRECTION.atOrBelow && o.triggerBps === down),
    "the ticket lists both orders from the mirror",
    orders
      .map((o) => `${o.direction ? "<=" : ">="}${o.triggerBps} min ${usd(BigInt(o.minPayoutE6))}`)
      .join(", "),
  );
  const take = orders.find((o) => o.direction === EXIT_DIRECTION.atOrAbove);
  const onChain = (await getProgram().account.exitOrder.fetchNullable(
    exitOrderPda(marketPda(BigInt(id)), t1.publicKey, 0, EXIT_DIRECTION.atOrAbove),
  )) as { minPayout: { toString(): string }; shares: { toString(): string } } | null;
  check(
    onChain !== null &&
      take !== undefined &&
      onChain.minPayout.toString() === take.minPayoutE6 &&
      onChain.shares.toString() === held.toString(),
    "the mirror holds the chain's order (shares and minimum payout)",
  );

  const cancelled = await run(
    "trader 1 cancels the stop loss",
    await buildCancelExit(t1.publicKey, BigInt(id), 0, EXIT_DIRECTION.atOrBelow),
    { owner: t1 },
    { marketId: id },
  );
  must(cancelled !== null, "the stop loss is cancelled");
  orders = await listed(id, t1.publicKey.toBase58());
  check(
    orders.length === 1 && orders[0]!.direction === EXIT_DIRECTION.atOrAbove,
    "only the take profit is left",
  );

  // 2. Trader 2 buys yes until the chance is past the take profit (the ticket's quote).
  const cfg = await chainConfig();
  const page = await pageMarket(id, t2.publicKey);
  let amount = 5n * USD;
  for (;;) {
    const q = quoteBuy(page, 0, amount, cfg.fees);
    if (q.ok && (chanceBps(q.after.q)[0] ?? 0) >= up + 200) break;
    amount += 5n * USD;
    must(amount <= 1_500n * USD, "a buy of at most 1,500 tUSDC moves the chance past the trigger");
  }
  const before = await usdc(t1.publicKey);
  await buy(`trader 2 buys ${usd(amount)} yes`, id, 0, amount, t2, null, creator.publicKey);
  console.log(`yes now at ${chanceBps((await chainMarket(id))!.q)[0]! / 100} %`);

  // 3. The engine's crank sells the order.
  const order = exitOrderPda(marketPda(BigInt(id)), t1.publicKey, 0, EXIT_DIRECTION.atOrAbove);
  const started = Date.now();
  while ((await conn.getAccountInfo(order, "confirmed")) !== null) {
    if (Date.now() - started > 120_000) break;
    await sleep(3_000);
  }
  const secs = Math.round((Date.now() - started) / 1000);
  if (
    !check(
      (await conn.getAccountInfo(order, "confirmed")) === null,
      "the engine executed the order",
      `after ${secs} s`,
    )
  )
    throw new Stop("not executed");
  const row = (
    await getDb().execute(sql`
      select e.status, e.payout::text as payout, e.tx_sig as sig from exit_orders e join markets m on m.id = e.market_id
      where m.market_id = ${id}::numeric and e.wallet_pubkey = ${t1.publicKey.toBase58()} and e.direction = 0`)
  ).rows[0] as { status: string; payout: string | null; sig: string } | undefined;
  // The indexer mirrors the crank's transaction; give it a moment.
  let mirrored = row;
  for (let i = 0; i < 20 && mirrored?.status !== "executed"; i++) {
    await sleep(3_000);
    mirrored = (
      await getDb().execute(sql`
        select e.status, e.payout::text as payout, e.tx_sig as sig from exit_orders e join markets m on m.id = e.market_id
        where m.market_id = ${id}::numeric and e.wallet_pubkey = ${t1.publicKey.toBase58()} and e.direction = 0`)
    ).rows[0] as typeof row;
  }
  const got = (await usdc(t1.publicKey)) - before;
  check(
    mirrored?.status === "executed" && BigInt(mirrored.payout ?? "-1") === got,
    "the payout reached trader 1 and the mirror shows the order executed",
    `${usd(got)} tUSDC, https://solscan.io/tx/${mirrored?.sig}?cluster=devnet`,
  );
  check(
    ((await chainPosition(id, t1.publicKey))?.shares[0] ?? -1n) === 0n,
    "the position's yes shares are sold",
  );
  check((await listed(id, t1.publicKey.toBase58())).length === 0, "the ticket lists no order");
  await solvency("after the exit");
}

main()
  .catch((e) => {
    if (!(e instanceof Stop)) console.error(e);
  })
  .finally(() => {
    const n = failureCount();
    console.log(n === 0 ? "ALL PASS" : `${n} FAIL`);
    process.exit(n);
  });
