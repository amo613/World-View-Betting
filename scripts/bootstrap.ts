// Devnet bootstrap of the pool program (spec 0018, idempotent): the TestUSDC mint,
// the admin's token account (the treasury, funded), the keeper's SOL, init_config
// with its collateral vault and seed reserve, and the one time reserve funding.
// Keys: the admin (SOLANA_ADMIN_SECRET_KEY) signs; KEEPER_SECRET_KEY and
// ORACLE_SIGNING_KEY are separate keys whose public halves go into the Config.
// Run: npm run bootstrap
import { appendFileSync } from "node:fs";
import {
  createMint,
  getAccount,
  getOrCreateAssociatedTokenAccount,
  mintTo,
} from "@solana/spl-token";
import { LAMPORTS_PER_SOL, PublicKey, SystemProgram } from "@solana/web3.js";
import {
  POOL_CONFIG,
  configPda,
  fundReserveIx,
  initConfigIx,
  seedReservePda,
} from "../packages/domain/src/program/client";
import { admin, connection, env, loadKeypair, program, sendTx } from "./lib";

const USD = 1_000_000n;
const ADMIN_MIN_BALANCE = 100_000n * USD; // keep the admin's account able to fund and test
/** The one time devnet funding of the seed reserve (spec 0018 AC-3). */
const RESERVE_FUNDING = 1_000n * USD;
const KEEPER_MIN_SOL = 5;

async function main() {
  const conn = connection();
  const a = admin();
  const keeper = loadKeypair(env("KEEPER_SECRET_KEY"));
  const oracle = loadKeypair(env("ORACLE_SIGNING_KEY"));
  const prog = program(conn, a);
  console.log("program:", prog.programId.toBase58());
  console.log(
    "admin:",
    a.publicKey.toBase58(),
    "keeper:",
    keeper.publicKey.toBase58(),
    "oracle:",
    oracle.publicKey.toBase58(),
  );

  // 1. TestUSDC mint (6 decimals, mint authority = admin)
  let mint: PublicKey;
  if (process.env.TESTUSDC_MINT) {
    mint = new PublicKey(env("TESTUSDC_MINT"));
    console.log("using existing TestUSDC mint:", mint.toBase58());
  } else {
    mint = await createMint(conn, a, a.publicKey, null, 6);
    appendFileSync(
      ".env.local",
      `\n# TestUSDC devnet mint, created by bootstrap\nTESTUSDC_MINT=${mint.toBase58()}\n`,
    );
    console.log("created TestUSDC mint:", mint.toBase58());
  }

  // 2. The admin's token account: the platform treasury and the reserve's funding source.
  const adminAta = await getOrCreateAssociatedTokenAccount(conn, a, mint, a.publicKey);
  const balance = (await getAccount(conn, adminAta.address)).amount;
  if (balance < ADMIN_MIN_BALANCE)
    await mintTo(conn, a, mint, adminAta.address, a, ADMIN_MIN_BALANCE - balance);
  console.log("treasury (admin ATA):", adminAta.address.toBase58());

  // 3. The keeper pays market and proposal rent and its transaction fees.
  const keeperSol = await conn.getBalance(keeper.publicKey);
  if (keeperSol < KEEPER_MIN_SOL * LAMPORTS_PER_SOL) {
    const top = KEEPER_MIN_SOL * LAMPORTS_PER_SOL - keeperSol;
    await sendTx(
      conn,
      [
        SystemProgram.transfer({
          fromPubkey: a.publicKey,
          toPubkey: keeper.publicKey,
          lamports: top,
        }),
      ],
      [a],
    );
    console.log(`keeper topped up to ${KEEPER_MIN_SOL} SOL`);
  }

  // 4. init_config with the collateral vault and the seed reserve (skip when it exists).
  if (!(await conn.getAccountInfo(configPda()))) {
    const ix = await initConfigIx(prog, a.publicKey, mint, adminAta.address, {
      keeperAuthority: keeper.publicKey,
      oraclePubkey: oracle.publicKey,
      ...POOL_CONFIG,
      paused: false,
    });
    console.log("init_config:", await sendTx(conn, [ix], [a]));
  } else {
    console.log("config already initialized");
  }

  // 5. Fund the seed reserve once, up to RESERVE_FUNDING (after that it refills itself).
  const reserve = (await getAccount(conn, seedReservePda())).amount;
  if (reserve < RESERVE_FUNDING) {
    const ix = await fundReserveIx(prog, a.publicKey, adminAta.address, RESERVE_FUNDING - reserve);
    console.log("fund_reserve:", await sendTx(conn, [ix], [a]));
  }
  console.log(
    "seed reserve:",
    seedReservePda().toBase58(),
    "balance",
    Number((await getAccount(conn, seedReservePda())).amount) / 1e6,
    "tUSDC",
  );
  console.log("bootstrap complete");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
