// The devnet acceptance helpers (spec 0018 AC-14, spec 0017 AC-26): every step goes
// through the SAME functions the app runs (the page's market list, the ticket's
// quotes with minOutOf, the tx builders, the execute route's executeSigned), and
// prints PASS or FAIL. Shared by scripts/e2e.ts (pools) and scripts/e2e-optimistic.ts.
import { connection, env, sendTx, sleep } from "./lib";
import {
  TokenAccountNotFoundError,
  getAccount,
  getAssociatedTokenAddressSync,
  createAssociatedTokenAccountIdempotentInstruction,
  createMintToInstruction,
} from "@solana/spl-token";
import { Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import { sql } from "drizzle-orm";
import { MARKET_STATUS } from "../packages/domain/src/program/constants";
import {
  collateralVaultPda,
  configPda,
  marketPda,
  positionPda,
  seedReservePda,
} from "../packages/domain/src/program/client";
import {
  claimAmount,
  splitFee,
  totalFee,
  type Settlement,
} from "../packages/domain/src/pricing/pool";
import {
  createDraft,
  draftStatus,
  type CreateRequest,
} from "../apps/web/features/market-create/db";
import { remainingSigner, signLocally } from "../apps/web/features/account/session-key";
import { fromDto, toDto, type MarketViewDto } from "../apps/web/features/trade/dto";
import { minOutOf, quoteBuy, quoteSell, type FeeRates } from "../apps/web/features/trade/quote";
import { positionFor, type MarketView } from "../apps/web/features/trade/types";
import { getDb } from "../apps/web/lib/db";
import { executeSigned } from "../apps/web/lib/execute";
import { listMarkets } from "../apps/web/lib/markets";
import { getProgram } from "../apps/web/lib/solana";
import { buildBuy, buildClaim, buildSell, type BuiltTx } from "../apps/web/lib/tx";

export const USD = 1_000_000n;
export const conn = connection();
export const mint = new PublicKey(env("TESTUSDC_MINT"));
let failures = 0;
/** The FAILs so far: the run's exit code. */
export const failureCount = () => failures;

/** Ends the run after a FAIL that was already counted. */
export class Stop extends Error {}

export const link = (sig: string) => `https://solscan.io/tx/${sig}?cluster=devnet`;
export const usd = (e6: bigint) => (Number(e6) / 1e6).toFixed(6);
export const nowSecs = () => Math.floor(Date.now() / 1000);
export const big = (v: { toString(): string }) => BigInt(v.toString());

export function check(ok: boolean, what: string, detail = ""): boolean {
  console.log(`${ok ? "PASS" : "FAIL"}  ${what}${detail ? `\n        ${detail}` : ""}`);
  if (!ok) failures++;
  return ok;
}

export function must(ok: boolean, what: string, detail = ""): void {
  if (!check(ok, what, detail)) throw new Stop(what);
}

export async function usdc(owner: PublicKey): Promise<bigint> {
  try {
    return (await getAccount(conn, getAssociatedTokenAddressSync(mint, owner, true), "confirmed"))
      .amount;
  } catch (e) {
    if (e instanceof TokenAccountNotFoundError) return 0n;
    throw e;
  }
}

export const tokenAt = async (account: PublicKey): Promise<bigint> =>
  (await getAccount(conn, account, "confirmed")).amount;

export interface ChainConfig {
  treasuryUsdc: PublicKey;
  totalBooked: bigint;
  reserveTarget: bigint;
  seedSharesPerOutcome: bigint;
  fees: FeeRates;
  feeCreatorBps: number;
}

export async function chainConfig(): Promise<ChainConfig> {
  const c = (await getProgram().account.config.fetch(configPda(), "confirmed")) as unknown as {
    treasuryUsdc: PublicKey;
    totalBooked: { toString(): string };
    reserveTarget: { toString(): string };
    seedSharesPerOutcome: { toString(): string };
    tradingFeeBps: number;
    feePoolBps: number;
    feeCreatorBps: number;
  };
  return {
    treasuryUsdc: c.treasuryUsdc,
    totalBooked: big(c.totalBooked),
    reserveTarget: big(c.reserveTarget),
    seedSharesPerOutcome: big(c.seedSharesPerOutcome),
    fees: { tradingFeeBps: c.tradingFeeBps, feePoolBps: c.feePoolBps },
    feeCreatorBps: c.feeCreatorBps,
  };
}

/** Spec 0018 AC-2 on devnet: the collateral vault holds exactly the booked pools. */
export async function solvency(label: string): Promise<void> {
  const [c, vault] = await Promise.all([chainConfig(), tokenAt(collateralVaultPda())]);
  check(
    vault >= c.totalBooked,
    `${label}: the collateral vault covers every pool`,
    `vault ${usd(vault)} >= booked ${usd(c.totalBooked)}`,
  );
}

export interface ChainMarket {
  status: number;
  q: bigint[];
  poolAmount: bigint;
  bonusAmount: bigint;
  seedShares: bigint;
  seedCost: bigint;
  costBasisTotal: bigint;
  openPositions: number;
  winningOutcome: number;
  settlement: Settlement;
  resolveAt: number;
  outcomeCount: number;
  /** 0 direct, 1 optimistic (spec 0017 AC-2). */
  resolutionMode: number;
  holdKind: number;
  voidReason: number;
  tradingClosesAt: number;
  proposalLive: boolean;
  observedValue: bigint;
}

export const sameSettlement = (a: Settlement, b: Settlement) =>
  a.payoutMode === b.payoutMode &&
  a.winPot === b.winPot &&
  a.winDivisor === b.winDivisor &&
  a.refundPot === b.refundPot &&
  a.refundDivisor === b.refundDivisor &&
  a.seedDue === b.seedDue;

export async function chainMarket(marketId: string): Promise<ChainMarket | null> {
  const m = (await getProgram().account.market.fetchNullable(
    marketPda(BigInt(marketId)),
    "confirmed",
  )) as unknown as Record<string, unknown> | null;
  if (!m) return null;
  const b = (v: unknown) => big(v as { toString(): string });
  const n = Number(m.outcomeCount);
  return {
    status: Number(m.status),
    q: (m.q as unknown[]).slice(0, n).map(b),
    poolAmount: b(m.poolAmount),
    bonusAmount: b(m.bonusAmount),
    seedShares: b(m.seedShares),
    seedCost: b(m.seedCost),
    costBasisTotal: b(m.costBasisTotal),
    openPositions: Number(m.openPositions),
    winningOutcome: Number(m.winningOutcome),
    settlement: {
      payoutMode: Number(m.payoutMode),
      winPot: b(m.winPot),
      winDivisor: b(m.winDivisor),
      refundPot: b(m.refundPot),
      refundDivisor: b(m.refundDivisor),
      seedDue: b(m.seedDue),
    },
    resolveAt: Number(b(m.resolveAt)),
    outcomeCount: n,
    resolutionMode: Number(m.resolutionMode),
    holdKind: Number(m.holdKind),
    voidReason: Number(m.voidReason),
    tradingClosesAt: Number(b(m.tradingClosesAt)),
    proposalLive: Boolean(m.proposalLive),
    observedValue: b(m.observedValue),
  };
}

/** A read inside a long wait: a transient RPC error (a connect timeout) is logged and
 * read as "not yet", so one network hiccup never ends a 70 minute run. */
export async function patiently<T>(read: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await read();
  } catch (e) {
    console.log(
      `        (transient read error, retrying: ${e instanceof Error ? e.message : String(e)})`,
    );
    return fallback;
  }
}

export async function chainPosition(
  marketId: string,
  owner: PublicKey,
): Promise<{ shares: bigint[]; costBasis: bigint[] } | null> {
  const p = (await getProgram().account.position.fetchNullable(
    positionPda(marketPda(BigInt(marketId)), owner),
    "confirmed",
  )) as {
    shares: { toString(): string }[];
    costBasis: { toString(): string }[];
  } | null;
  return p ? { shares: p.shares.map(big), costBasis: p.costBasis.map(big) } : null;
}

/** The market as the page holds it: /api/markets (listMarkets + toDto) over JSON into Home's fromDto. */
export async function pageMarket(marketId: string, wallet: PublicKey): Promise<MarketView> {
  const m = (await listMarkets(wallet.toBase58())).find((x) => x.marketId === marketId);
  if (!m) throw new Error(`market ${marketId} is not in the page's market list`);
  return fromDto(JSON.parse(JSON.stringify(toDto(m))) as MarketViewDto);
}

export interface Signers {
  owner: Keypair;
  session?: Keypair;
}

/** useAuth.runTx without HTTP: the QuoteChanged guard, the signer the build asks for,
 * then the execute route's body. Returns the signature, or null after a FAIL. */
export async function run(
  what: string,
  built: BuiltTx,
  s: Signers,
  o: { minOut?: bigint; marketId?: string; disputeReason?: string } = {},
): Promise<string | null> {
  if (built.quote && o.minOut !== undefined && BigInt(built.quote.outE6) < o.minOut) {
    check(
      false,
      `${what}: the chain quote meets the ticket's minimum`,
      `minimum ${o.minOut}, chain ${built.quote.outE6}`,
    );
    return null;
  }
  let signed: string;
  if (built.signer === "session") {
    if (!s.session) {
      check(false, `${what}: a session key signs`);
      return null;
    }
    signed = signLocally(built.transaction, [s.session]);
  } else {
    const tx = Transaction.from(Buffer.from(built.transaction, "base64"));
    tx.partialSign(s.owner);
    signed = tx
      .serialize({ requireAllSignatures: false, verifySignatures: false })
      .toString("base64");
  }
  if (!check(remainingSigner(signed) === "none", `${what}: every required signature is present`))
    return null;
  const r = await executeSigned({
    signedTransaction: signed,
    lastValidBlockHeight: built.lastValidBlockHeight,
    marketId: o.marketId,
    sessionPubkey: built.signer === "session" ? s.session?.publicKey.toBase58() : undefined,
    disputeReason: o.disputeReason,
  });
  if (!r.ok) {
    check(false, `${what}: lands on chain`, `${r.code ?? r.httpStatus}: ${r.error}`);
    return null;
  }
  check(
    r.mirrored,
    `${what}: confirmed and mirrored`,
    `${link(r.signature)}  events: ${r.events.join(", ") || "none"}`,
  );
  return r.signature;
}

/** Create as the dialog does, then poll as the dialog polls until the engine opened it.
 * `lifeSecs` simulates a shorter run: the template's horizon is kept, but it counts
 * from a moment in the past, so the market resolves `lifeSecs` from now (at least
 * 16 minutes, for the engine's 10 minutes of trading at opening). */
export async function createAndPublish(
  label: string,
  creator: { userId: string; wallet: PublicKey },
  req: CreateRequest,
  lifeSecs?: number,
): Promise<string> {
  const created = await createDraft(
    { userId: creator.userId, wallet: creator.wallet.toBase58() },
    req,
    lifeSecs === undefined ? nowSecs() : nowSecs() - (req.horizonSecs - lifeSecs),
  );
  must(
    created.ok && !created.reused,
    `${label}: the server validates and writes a new draft for the AI review`,
    created.ok ? created.question : created.error,
  );
  if (!created.ok) throw new Error("unreachable");
  const started = Date.now();
  for (;;) {
    const st = await draftStatus(created.draftId);
    if (st?.status === "published") {
      check(
        true,
        `${label}: the engine probed the data source and opened the pool`,
        `market ${created.marketId} after ${Math.round((Date.now() - started) / 1000)} s`,
      );
      return created.marketId;
    }
    if (st?.status === "rejected")
      must(false, `${label}: not rejected by the engine`, st.error ?? "");
    if (Date.now() - started > 360_000)
      must(false, `${label}: published within 6 minutes`, st?.error ?? "");
    await sleep(2_000);
  }
}

/** The mirrored trade row (written from the Traded event of the confirmed transaction). */
export async function tradeRow(
  sig: string,
): Promise<Record<"cost" | "pool" | "creator" | "protocol", bigint> | null> {
  const rows = (
    await getDb().execute(sql`
      select cost::text as cost, pool_fee::text as pool, creator_fee::text as creator, protocol_fee::text as protocol
      from trades where tx_sig = ${sig}`)
  ).rows as Record<"cost" | "pool" | "creator" | "protocol", string>[];
  const r = rows[0];
  return r
    ? {
        cost: BigInt(r.cost),
        pool: BigInt(r.pool),
        creator: BigInt(r.creator),
        protocol: BigInt(r.protocol),
      }
    : null;
}

/** How much a token account moved inside one transaction (its own pre and post
 * balances), so other activity on the same account never blurs the check. */
export async function txTokenDelta(sig: string, account: PublicKey): Promise<bigint> {
  const tx = await conn.getTransaction(sig, {
    commitment: "confirmed",
    maxSupportedTransactionVersion: 0,
  });
  if (!tx?.meta) throw new Error(`transaction ${sig} is not readable`);
  const keys = tx.transaction.message.getAccountKeys({
    accountKeysFromLookups: tx.meta.loadedAddresses,
  });
  let idx = -1;
  for (let i = 0; i < keys.length; i++) if (keys.get(i)?.equals(account)) idx = i;
  if (idx < 0) return 0n;
  const at = (list: typeof tx.meta.preTokenBalances) =>
    BigInt(list?.find((b) => b.accountIndex === idx)?.uiTokenAmount.amount ?? "0");
  return at(tx.meta.postTokenBalances) - at(tx.meta.preTokenBalances);
}

/** Spec 0018 AC-4: the fee parts are exact, and the creator and the platform sinks
 * moved by exactly them in this transaction. A market without a creator (an AI or
 * system draft) pays the creator part to the platform. */
export async function checkFees(
  label: string,
  sig: string,
  gross: bigint,
  creator: PublicKey,
  treasury: PublicKey,
): Promise<void> {
  const c = await chainConfig();
  const row = await tradeRow(sig);
  if (!check(row !== null, `${label}: the trade row is in the database`)) return;
  const eligible = !creator.equals(PublicKey.default);
  const fee = totalFee(gross, c.fees.tradingFeeBps);
  const split = splitFee(fee, c.fees.feePoolBps, c.feeCreatorBps, eligible);
  check(
    row!.pool === split.pool && row!.creator === split.creator && row!.protocol === split.platform,
    `${label}: the fee split is exact (pool ${usd(split.pool)}, creator ${usd(split.creator)}, platform ${usd(split.platform)})`,
    `mirror: pool ${usd(row!.pool)}, creator ${usd(row!.creator)}, platform ${usd(row!.protocol)}`,
  );
  if (eligible) {
    const creatorPaid = await txTokenDelta(sig, getAssociatedTokenAddressSync(mint, creator, true));
    check(
      creatorPaid === split.creator,
      `${label}: the creator was paid ${usd(split.creator)} with this trade`,
      `moved ${usd(creatorPaid)}`,
    );
  }
  const platformPaid =
    (await txTokenDelta(sig, seedReservePda())) + (await txTokenDelta(sig, treasury));
  check(
    platformPaid === split.platform,
    `${label}: the platform part reached the reserve and the treasury`,
    `moved ${usd(platformPaid)}`,
  );
}

export async function buy(
  label: string,
  marketId: string,
  outcome: number,
  amount: bigint,
  trader: Keypair,
  session: Keypair | null,
  creator: PublicKey,
): Promise<void> {
  const c = await chainConfig();
  const before = await chainPosition(marketId, trader.publicKey);
  const page = await pageMarket(marketId, trader.publicKey);
  const quote = quoteBuy(page, outcome, amount, c.fees);
  must(quote.ok, `${label}: the ticket quotes it`, quote.reason ?? "");
  const minOut = minOutOf(quote.shares);
  const built = await buildBuy(
    trader.publicKey,
    BigInt(marketId),
    outcome,
    amount,
    minOut,
    session?.publicKey ?? null,
  );
  const sig = await run(
    label,
    built,
    { owner: trader, session: session ?? undefined },
    { minOut, marketId },
  );
  if (!sig) throw new Stop(label);
  const after = await chainPosition(marketId, trader.publicKey);
  const got = (after?.shares[outcome] ?? 0n) - (before?.shares[outcome] ?? 0n);
  check(
    got === quote.shares,
    `${label}: the shares are exactly the ticket's quote`,
    `quoted ${usd(quote.shares)}, got ${usd(got)}`,
  );
  const m = await chainMarket(marketId);
  check(
    m !== null &&
      m.q.every((v, i) => v === quote.after.q[i]) &&
      m.poolAmount === quote.after.poolAmount &&
      m.bonusAmount === quote.after.bonusAmount,
    `${label}: the pool after the trade is the quote's`,
    `q ${m?.q.map(usd).join("/")}, pool ${usd(m?.poolAmount ?? 0n)}, bonus ${usd(m?.bonusAmount ?? 0n)}`,
  );
  await checkFees(label, sig, amount, creator, c.treasuryUsdc);
  await solvency(label);
}

export async function sell(
  label: string,
  marketId: string,
  outcome: number,
  shares: bigint,
  trader: Keypair,
  session: Keypair | null,
  creator: PublicKey,
): Promise<void> {
  const c = await chainConfig();
  const page = await pageMarket(marketId, trader.publicKey);
  const held = positionFor(page, outcome) ?? { shares: 0n, costBasis: 0n };
  const quote = quoteSell(page, outcome, shares, held, c.fees);
  must(quote.ok, `${label}: the ticket quotes it`, quote.reason ?? "");
  const minOut = minOutOf(quote.payout);
  const built = await buildSell(
    trader.publicKey,
    BigInt(marketId),
    outcome,
    shares,
    minOut,
    session?.publicKey ?? null,
  );
  const balance = await usdc(trader.publicKey);
  const sig = await run(
    label,
    built,
    { owner: trader, session: session ?? undefined },
    { minOut, marketId },
  );
  if (!sig) throw new Stop(label);
  const got = (await usdc(trader.publicKey)) - balance;
  check(
    got === quote.payout,
    `${label}: the payout is exactly the ticket's quote`,
    `quoted ${usd(quote.payout)}, got ${usd(got)}`,
  );
  await checkFees(label, sig, quote.gross, creator, c.treasuryUsdc);
  await solvency(label);
}

/** Claim for `trader` and check the payout against claimAmount of the fixed settlement. */
export async function claim(
  label: string,
  marketId: string,
  trader: Keypair,
  expected: bigint,
): Promise<void> {
  const before = await usdc(trader.publicKey);
  const sig = await run(
    label,
    await buildClaim(trader.publicKey, BigInt(marketId)),
    { owner: trader },
    { marketId },
  );
  if (!sig) return;
  const got = (await usdc(trader.publicKey)) - before;
  check(
    got === expected,
    `${label}: the payout is claimAmount of the settlement`,
    `expected ${usd(expected)}, got ${usd(got)}`,
  );
  check(
    (await chainPosition(marketId, trader.publicKey)) === null,
    `${label}: the position account is closed`,
  );
  await solvency(label);
}

export async function expectedClaim(
  marketId: string,
  trader: PublicKey,
  m: ChainMarket,
): Promise<bigint> {
  const p = await chainPosition(marketId, trader);
  if (!p) return 0n;
  const winning = m.status === MARKET_STATUS.RESOLVED ? (p.shares[m.winningOutcome] ?? 0n) : 0n;
  return claimAmount(
    m.settlement,
    winning,
    p.costBasis.slice(0, m.q.length).reduce((a, v) => a + v, 0n),
  );
}

/** A funded wallet: SOL from the admin and tUSDC minted by the admin (the mint authority). */
export async function fundedWallet(a: Keypair, sol: number, tusdc: bigint): Promise<Keypair> {
  // One transaction through sendTx (it retries a load balancer's "Blockhash not found").
  const k = Keypair.generate();
  const ata = getAssociatedTokenAddressSync(mint, k.publicKey, true);
  await sendTx(
    conn,
    [
      SystemProgram.transfer({
        fromPubkey: a.publicKey,
        toPubkey: k.publicKey,
        lamports: Math.round(sol * LAMPORTS_PER_SOL),
      }),
      createAssociatedTokenAccountIdempotentInstruction(a.publicKey, ata, k.publicKey, mint),
      ...(tusdc > 0n ? [createMintToInstruction(mint, ata, a.publicKey, tusdc)] : []),
    ],
    [a],
  );
  return k;
}
