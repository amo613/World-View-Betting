// Top up the program's seed reserve on devnet: the admin mints tUSDC to itself and
// funds the reserve (the reserve gate holds drafts while it is short, spec 0018 AC-10).
//   npx tsx --tsconfig apps/web/tsconfig.json scripts/fund-reserve.ts <tUSDC>
import { PublicKey } from "@solana/web3.js";
import {
  createAssociatedTokenAccountIdempotentInstruction,
  createMintToInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import { admin, connection, env, program, sendTx } from "./lib";
import { fundReserveIx, seedReservePda } from "../packages/domain/src/program/client";

async function main(): Promise<void> {
  const amount = BigInt(Math.round(Number(process.argv[2] ?? "0") * 1e6));
  if (amount <= 0n) throw new Error("give the tUSDC amount");
  const conn = connection();
  const a = admin();
  const mint = new PublicKey(env("TESTUSDC_MINT"));
  const ata = getAssociatedTokenAddressSync(mint, a.publicKey);
  const p = program(conn, a);
  const sig = await sendTx(
    conn,
    [
      createAssociatedTokenAccountIdempotentInstruction(a.publicKey, ata, a.publicKey, mint),
      createMintToInstruction(mint, ata, a.publicKey, amount),
      await fundReserveIx(p, a.publicKey, ata, amount),
    ],
    [a],
  );
  const left = await conn.getTokenAccountBalance(seedReservePda(), "confirmed");
  console.log(
    `funded ${Number(amount) / 1e6} tUSDC: ${sig}\nreserve now ${left.value.uiAmountString} tUSDC`,
  );
}

main()
  .then(() => process.exit(0))
  .catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
