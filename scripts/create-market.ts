// Create a market from a template the way the dialog does (features/market-create/db.ts
// createDraft), then wait until the running engine has probed its source and opened it
// on chain. The creator is a fresh wallet that never needs to sign.
// Run: npx tsx --tsconfig apps/web/tsconfig.json scripts/create-market.ts <template> <name> <lat> <lon> <threshold> <horizonSecs>
//   e.g. scripts/create-market.ts fires "Mato Grosso" -12.6 -55.7 50 172800
import "./lib";
import { Keypair } from "@solana/web3.js";
import { createDraft, draftStatus } from "../apps/web/features/market-create/db";
import { isOracleTemplate } from "../apps/web/features/market-create/oracle";
import { sleep } from "./lib";

async function main(): Promise<void> {
  const [template, name, lat, lon, threshold, horizon] = process.argv.slice(2);
  if (!template || !isOracleTemplate(template) || !name)
    throw new Error("usage: <template> <name> <lat> <lon> <threshold> <horizonSecs>");
  const creator = Keypair.generate().publicKey.toBase58();
  const created = await createDraft(
    { userId: `script:${creator}`, wallet: creator },
    {
      template,
      name,
      latitude: Number(lat),
      longitude: Number(lon),
      threshold: Number(threshold),
      horizonSecs: Number(horizon),
    },
    Math.floor(Date.now() / 1000),
  );
  if (!created.ok) throw new Error(created.error);
  console.log(`draft ${created.draftId} -> market ${created.marketId}\n  ${created.question}`);
  for (let i = 0; i < 180; i++) {
    const st = await draftStatus(created.draftId);
    if (st && st.status !== "publishing" && st.status !== "reviewing") {
      console.log(`  ${st.status}${st.error ? `: ${st.error}` : ""}`);
      return;
    }
    await sleep(2_000);
  }
  console.log("  still publishing after 6 minutes");
}

main()
  .then(() => process.exit(0))
  .catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
