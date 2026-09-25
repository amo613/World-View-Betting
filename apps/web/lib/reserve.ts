// The platform money view of the admin console (spec 0018 AC-3): the treasury and
// seed reserve balances, the reserve target and the booked pools, the Config's fee
// split, and whether the reserve can fund the next yes/no seed plus the bonds of
// the optimistic markets that still await a proposal: the engine's draft gate, the
// same rule from crates/pool (`reserveNeeded`).
import { AccountLayout } from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";
import { sql } from "drizzle-orm";
import { big, configPda } from "@gev/domain/client";
import { ceilC, reserveNeeded } from "@gev/domain/pool";
import { getDb } from "./db";
import { getProgram, getReadConnection } from "./solana";

export interface ReserveView {
  treasuryE6: string;
  reserveE6: string;
  reserveTargetE6: string;
  totalBookedE6: string;
  /** What the reserve must hold for the next yes/no market (seed plus pending bonds). */
  neededE6: string;
  pendingBonds: number;
  tradingFeeBps: number;
  feePlatformBps: number;
  feePoolBps: number;
  feeCreatorBps: number;
  oraclePubkey: string;
  keeperPubkey: string;
  /** The warning: the reserve cannot cover `neededE6`. */
  short: boolean;
}

interface ConfigRaw {
  treasuryUsdc: { toBase58(): string };
  seedReserve: { toBase58(): string };
  oraclePubkey: { toBase58(): string };
  keeperAuthority: { toBase58(): string };
  reserveTarget: { toString(): string };
  totalBooked: { toString(): string };
  seedSharesPerOutcome: { toString(): string };
  proposalBond: { toString(): string };
  bondPotBps: number;
  tradingFeeBps: number;
  feePlatformBps: number;
  feePoolBps: number;
  feeCreatorBps: number;
}

const amountOf = (data: Buffer | undefined): bigint =>
  data ? AccountLayout.decode(data).amount : 0n;

export async function readReserve(): Promise<ReserveView> {
  const program = getProgram();
  const c = (await program.account.config.fetch(configPda())) as unknown as ConfigRaw;
  const [reserveInfo, treasuryInfo] = await getReadConnection().getMultipleAccountsInfo(
    [new PublicKey(c.seedReserve.toBase58()), new PublicKey(c.treasuryUsdc.toBase58())],
    "confirmed",
  );
  const pots = (
    (
      await getDb().execute(sql`
        select (m.pool_amount + m.bonus_amount)::text as pot from markets m
        where m.resolution_mode = 'optimistic' and m.status not in ('resolved', 'voided')
          and not exists (select 1 from market_proposals p where p.market_id = m.id and p.status in ('in_challenge', 'disputed'))`)
    ).rows as { pot: string }[]
  ).map((r) => BigInt(r.pot));
  const s = big(c.seedSharesPerOutcome);
  const needed = reserveNeeded(ceilC([s, s]), pots, big(c.proposalBond), c.bondPotBps, false);
  const reserve = amountOf(reserveInfo?.data);
  return {
    treasuryE6: amountOf(treasuryInfo?.data).toString(),
    reserveE6: reserve.toString(),
    reserveTargetE6: big(c.reserveTarget).toString(),
    totalBookedE6: big(c.totalBooked).toString(),
    neededE6: needed.toString(),
    pendingBonds: pots.length,
    tradingFeeBps: c.tradingFeeBps,
    feePlatformBps: c.feePlatformBps,
    feePoolBps: c.feePoolBps,
    feeCreatorBps: c.feeCreatorBps,
    oraclePubkey: c.oraclePubkey.toBase58(),
    keeperPubkey: c.keeperAuthority.toBase58(),
    short: reserve < needed,
  };
}
