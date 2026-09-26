// Server-side transaction builders (spec 0004/0011): build an UNSIGNED transaction
// from the @gev/domain instruction builders, to be signed by the owner's Privy
// wallet on the client and sent back via /api/tx/execute. The server never holds a
// user key; the admin key only signs the faucet mint (server-only).
import { createHash } from "node:crypto";
import {
  PublicKey,
  SYSVAR_CLOCK_PUBKEY,
  SystemProgram,
  Transaction,
  type TransactionInstruction,
} from "@solana/web3.js";
import {
  createApproveInstruction,
  createAssociatedTokenAccountIdempotentInstruction,
  createRevokeInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import {
  big,
  buyIx,
  cancelExitOrderIx,
  placeExitOrderIx,
  sellIx,
  claimIx,
  configPda,
  createSessionIx,
  disputeProposalIx,
  proposalPda,
  revokeSessionIx,
  marketPda,
  positionPda,
  sessionPda,
} from "@gev/domain/client";
import {
  NO_SPEND_CAP,
  SESSION_FUND_LAMPORTS,
  SESSION_MAX_TTL_S,
} from "@/features/account/session-key";
import { DISPUTE_MIN_STAKE, PROPOSAL_STATUS, fromE6 } from "@gev/domain/program";
import { chanceBps } from "@gev/domain/pool";
import { exitDirection, minPayoutOf, payoutAtChance, validTrigger } from "@/features/trade/exit";
import {
  quoteBuy,
  quoteSell,
  type FeeRates,
  type Holding,
  type QuoteMarket,
} from "@/features/trade/quote";
import { getDevnetConnection, getProgram, getReadConnection } from "./solana";

export interface BuiltTx {
  transaction: string; // base64, unsigned (or awaiting the listed signers)
  lastValidBlockHeight: number;
  /** Who pays and must sign: the owner's wallet, or the browser session key (no popup). */
  signer: "owner" | "session";
  /** Extra keys that must co sign locally before the owner's wallet signs (a swept previous session key). */
  coSigners: string[];
  /** buy/sell: the program's result for this trade from the chain state at build time
   * (shares for a buy, payout after the fee for a sell), e6 as strings. */
  quote?: { outE6: string; feeE6: string };
}

/** A trade refused before anything is signed, with the sentence the trader sees. */
export class TradeRefused extends Error {}

/** What a trade quote reads from the chain, in ONE call: the Market account (the
 * pool), the fee rates (Config) and the chain clock (trading closes by it). */
export interface TradeChain {
  market: QuoteMarket & { status: number; tradingClosesAt: number; creator: PublicKey | null };
  fees: FeeRates;
  nowS: number;
  /** The owner's position per outcome, when an owner was given and holds one. */
  position: { shares: bigint[]; costBasis: bigint[] } | null;
}

const positionOf = (p: { shares: unknown[]; costBasis: unknown[] }, n: number) => ({
  shares: p.shares.slice(0, n).map((v) => big(v as { toString(): string })),
  costBasis: p.costBasis.slice(0, n).map((v) => big(v as { toString(): string })),
});

export async function readTradeChain(
  marketId: bigint,
  owner: PublicKey | null = null,
): Promise<TradeChain> {
  const market = marketPda(marketId);
  const [mInfo, cInfo, clock, pInfo] = await getReadConnection().getMultipleAccountsInfo(
    [market, configPda(), SYSVAR_CLOCK_PUBKEY, ...(owner ? [positionPda(market, owner)] : [])],
    "confirmed",
  );
  if (!mInfo) throw new TradeRefused("This market does not exist on chain.");
  if (!cInfo || !clock) throw new Error("program config or clock unreadable");
  const coder = getProgram().coder.accounts;
  const m = coder.decode("market", mInfo.data) as Record<string, unknown> & {
    q: unknown[];
    creator: PublicKey;
  };
  const c = coder.decode("config", cInfo.data) as { tradingFeeBps: number; feePoolBps: number };
  const n = Number(m.outcomeCount);
  const b = (v: unknown) => big(v as { toString(): string });
  return {
    market: {
      q: m.q.slice(0, n).map(b),
      poolAmount: b(m.poolAmount),
      bonusAmount: b(m.bonusAmount),
      tradingClosesAt: Number(b(m.tradingClosesAt)),
      status: Number(m.status),
      creator: m.creator.equals(PublicKey.default) ? null : m.creator,
    },
    fees: { tradingFeeBps: c.tradingFeeBps, feePoolBps: c.feePoolBps },
    position: pInfo
      ? positionOf(
          coder.decode("position", pInfo.data) as { shares: unknown[]; costBasis: unknown[] },
          n,
        )
      : null,
    // Clock sysvar: slot u64, epoch_start_timestamp i64, epoch u64, leader_schedule_epoch u64, unix_timestamp i64.
    nowS: Number(clock.data.readBigInt64LE(32)),
  };
}

const REASON: Record<string, string> = {
  too_small: "Below the minimum of 0.01 tUSDC for this trade. Try a larger amount.",
  insufficient_shares: "You hold fewer shares of this outcome than you are selling.",
  invalid: "Enter a valid amount for this outcome.",
};

/** Refuse a trade the program would reject anyway, before anything is signed. */
function assertTradable(t: TradeChain): void {
  if (t.market.status !== 0) throw new TradeRefused("Trading is halted on this market.");
  if (t.nowS >= t.market.tradingClosesAt)
    throw new TradeRefused("Trading has closed for this market. It resolves next.");
}

const U64_MAX = 18_446_744_073_709_551_615n;

function reqEnv(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`missing env ${name}`);
  return v;
}

const usdcMint = () => new PublicKey(reqEnv("TESTUSDC_MINT"));
const adminPubkey = () => new PublicKey(reqEnv("SOLANA_ADMIN_PUBKEY"));
const ata = (owner: PublicKey) => getAssociatedTokenAddressSync(usdcMint(), owner, true);

async function finalize(
  ixs: TransactionInstruction | TransactionInstruction[],
  feePayer: PublicKey,
  signer: "owner" | "session" = "owner",
  coSigners: PublicKey[] = [],
): Promise<BuiltTx> {
  const conn = getDevnetConnection();
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
  const tx = new Transaction().add(...(Array.isArray(ixs) ? ixs : [ixs]));
  tx.feePayer = feePayer;
  tx.recentBlockhash = blockhash;
  return {
    transaction: tx.serialize({ requireAllSignatures: false }).toString("base64"),
    lastValidBlockHeight,
    signer,
    coSigners: coSigners.map((k) => k.toBase58()),
  };
}

/** The creator whose cut this trade pays (spec 0011, direct per trade payout): none
 * when the market has no creator, and none when the creator trades their own market
 * (the program sends that cut to the protocol, and their token account must not
 * appear twice in one transaction: Anchor refuses a duplicate writable account). */
const paidCreator = (creator: PublicKey | null, owner: PublicKey): PublicKey | null =>
  creator && !creator.equals(owner) ? creator : null;

/** Trade accounts: owner signed (authority = owner), or through a session key
 * (spec 0016 AC-12: authority = the session key, session = its PDA, the key pays).
 * The treasury ATA must be the admin's (the program constrains it). */
function tradeAccounts(owner: PublicKey, sessionKey: PublicKey | null, creator: PublicKey | null) {
  return {
    authority: sessionKey ?? owner,
    owner,
    session: sessionKey ? sessionPda(owner, sessionKey) : null,
    ownerUsdc: ata(owner),
    treasuryUsdc: ata(adminPubkey()),
    creatorUsdc: creator ? ata(creator) : null,
  };
}

/** The creator's tUSDC account must exist to receive its cut; the fee payer creates
 * it idempotently (a no-op once it exists). */
const creatorAtaIx = (payer: PublicKey, creator: PublicKey | null): TransactionInstruction[] =>
  creator
    ? [createAssociatedTokenAccountIdempotentInstruction(payer, ata(creator), creator, usdcMint())]
    : [];

/** The admin's token account is the fee treasury, which every trade writes: the admin
 * wallet trading would pass that account twice, which the program refuses. */
function assertCanTrade(owner: PublicKey): void {
  if (owner.equals(adminPubkey())) {
    throw new TradeRefused(
      "The admin wallet cannot trade: its token account is the protocol treasury.",
    );
  }
}

export async function buildBuy(
  owner: PublicKey,
  marketId: bigint,
  outcome: number,
  amount: bigint,
  minSharesOut: bigint,
  sessionKey: PublicKey | null = null,
): Promise<BuiltTx> {
  assertCanTrade(owner);
  const chain = await readTradeChain(marketId);
  assertTradable(chain);
  const creator = paidCreator(chain.market.creator, owner);
  const q = quoteBuy(chain.market, outcome, amount, chain.fees);
  if (!q.ok) throw new TradeRefused(REASON[q.reason ?? "invalid"] ?? REASON.invalid);
  const payer = sessionKey ?? owner;
  const ix = await buyIx(
    getProgram(),
    marketId,
    tradeAccounts(owner, sessionKey, creator),
    outcome,
    amount,
    minSharesOut,
  );
  const built = await finalize(
    [...creatorAtaIx(payer, creator), ix],
    payer,
    sessionKey ? "session" : "owner",
  );
  return { ...built, quote: { outE6: q.shares.toString(), feeE6: q.fee.toString() } };
}

export async function buildSell(
  owner: PublicKey,
  marketId: bigint,
  outcome: number,
  shares: bigint,
  minAmountOut: bigint,
  sessionKey: PublicKey | null = null,
): Promise<BuiltTx> {
  assertCanTrade(owner);
  const chain = await readTradeChain(marketId, owner);
  assertTradable(chain);
  const creator = paidCreator(chain.market.creator, owner);
  const held: Holding = {
    shares: chain.position?.shares[outcome] ?? 0n,
    costBasis: chain.position?.costBasis[outcome] ?? 0n,
  };
  if (held.shares < shares)
    throw new TradeRefused("You hold fewer shares of this outcome than you are selling.");
  const q = quoteSell(chain.market, outcome, shares, held, chain.fees);
  if (!q.ok) throw new TradeRefused(REASON[q.reason ?? "invalid"] ?? REASON.invalid);
  const payer = sessionKey ?? owner;
  const ix = await sellIx(
    getProgram(),
    marketId,
    tradeAccounts(owner, sessionKey, creator),
    outcome,
    shares,
    minAmountOut,
  );
  const built = await finalize(
    [...creatorAtaIx(payer, creator), ix],
    payer,
    sessionKey ? "session" : "owner",
  );
  return { ...built, quote: { outE6: q.payout.toString(), feeE6: q.fee.toString() } };
}

/** An exit order (spec 0019 AC-32): sell up to `shares` of `outcome` once its
 * chance reaches `triggerBps`; the direction follows from today's chance and the
 * minimum payout from the pool at the trigger. Signed like a sell (a session key
 * when there is one). */
export async function buildPlaceExit(
  owner: PublicKey,
  marketId: bigint,
  outcome: number,
  triggerBps: number,
  shares: bigint,
  sessionKey: PublicKey | null = null,
): Promise<BuiltTx> {
  assertCanTrade(owner);
  if (!validTrigger(triggerBps))
    throw new TradeRefused("Pick a trigger chance between 1 % and 99 %.");
  const chain = await readTradeChain(marketId, owner);
  assertTradable(chain);
  const held = chain.position?.shares[outcome] ?? 0n;
  if (shares <= 0n || shares > held)
    throw new TradeRefused("You hold fewer shares of this outcome than the order sells.");
  const now = chanceBps(chain.market.q)[outcome] ?? 0;
  if (Math.abs(now - triggerBps) < 50)
    throw new TradeRefused("The chance is already there; sell now instead.");
  const estimate = payoutAtChance(
    chain.market.q,
    outcome,
    triggerBps,
    shares,
    chain.fees.tradingFeeBps,
  );
  const ix = await placeExitOrderIx(
    getProgram(),
    marketId,
    {
      authority: sessionKey ?? owner,
      owner,
      session: sessionKey ? sessionPda(owner, sessionKey) : null,
    },
    {
      outcome,
      direction: exitDirection(now, triggerBps),
      triggerBps,
      shares,
      minPayout: minPayoutOf(estimate),
    },
  );
  return finalize(ix, sessionKey ?? owner, sessionKey ? "session" : "owner");
}

export async function buildCancelExit(
  owner: PublicKey,
  marketId: bigint,
  outcome: number,
  direction: number,
  sessionKey: PublicKey | null = null,
): Promise<BuiltTx> {
  const ix = await cancelExitOrderIx(
    getProgram(),
    marketId,
    {
      authority: sessionKey ?? owner,
      owner,
      session: sessionKey ? sessionPda(owner, sessionKey) : null,
    },
    outcome,
    direction,
  );
  return finalize(ix, sessionKey ?? owner, sessionKey ? "session" : "owner");
}

export async function buildClaim(owner: PublicKey, marketId: bigint): Promise<BuiltTx> {
  const program = getProgram();
  // The owner cranks their own claim; rent returns to them (they paid the position rent).
  const ix = await claimIx(program, marketId, owner, owner, ata(owner), owner);
  return finalize(ix, owner);
}

/** A dispute's reason (spec 0017 AC-14): its sha256 goes on chain and the text into
 * the mirror, both over the same trimmed UTF-8 text. */
export const disputeReasonText = (reason: string): string => reason.trim();
export const disputeReasonHash = (reason: string): Buffer =>
  createHash("sha256").update(disputeReasonText(reason), "utf8").digest();

/** Dispute the live proposal (spec 0017 AC-14): the main wallet only, never a session
 * key; at least 1 tUSDC of remaining cost basis in this market; inside the challenge
 * window; with a bond equal to the proposal's. Refused with its sentence otherwise. */
export async function buildDispute(
  owner: PublicKey,
  marketId: bigint,
  reason: string,
): Promise<BuiltTx> {
  const text = disputeReasonText(reason);
  if (text.length < 10 || text.length > 1_000)
    throw new TradeRefused("Give a reason of 10 to 1,000 characters for the dispute.");
  const program = getProgram();
  const market = marketPda(marketId);
  const m = (await program.account.market.fetchNullable(market, "confirmed")) as {
    proposalLive: boolean;
    proposalRound: number;
  } | null;
  if (!m) throw new TradeRefused("This market does not exist on chain.");
  if (!m.proposalLive) throw new TradeRefused("There is no proposal to dispute on this market.");
  const round = Number(m.proposalRound) - 1;
  const [pInfo, posInfo, clock] = await getReadConnection().getMultipleAccountsInfo(
    [proposalPda(market, round), positionPda(market, owner), SYSVAR_CLOCK_PUBKEY],
    "confirmed",
  );
  if (!pInfo) throw new TradeRefused("There is no proposal to dispute on this market.");
  const coder = program.coder.accounts;
  const p = coder.decode("proposal", pInfo.data) as {
    status: number;
    challengeEndsAt: unknown;
    bond: unknown;
  };
  if (Number(p.status) !== PROPOSAL_STATUS.inChallenge)
    throw new TradeRefused("This proposal is already disputed; the admin decides it.");
  const nowS = clock ? Number(clock.data.readBigInt64LE(32)) : Math.floor(Date.now() / 1000);
  if (nowS >= Number(big(p.challengeEndsAt as { toString(): string })))
    throw new TradeRefused("The challenge window of this proposal has closed.");
  const stake = posInfo
    ? (coder.decode("position", posInfo.data) as { costBasis: unknown[] }).costBasis
        .map((v) => big(v as { toString(): string }))
        .reduce((a, v) => a + v, 0n)
    : 0n;
  if (stake < DISPUTE_MIN_STAKE)
    throw new TradeRefused(
      "Only holders with at least 1 tUSDC at stake in this market can dispute.",
    );
  const bond = big(p.bond as { toString(): string });
  const balance = await getReadConnection()
    .getTokenAccountBalance(ata(owner), "confirmed")
    .then((r) => BigInt(r.value.amount))
    .catch(() => 0n);
  if (balance < bond)
    throw new TradeRefused(
      `The dispute bond is ${fromE6(bond).toFixed(2)} tUSDC; your wallet holds ${fromE6(balance).toFixed(2)}.`,
    );
  const ix = await disputeProposalIx(
    program,
    owner,
    ata(owner),
    marketId,
    round,
    disputeReasonHash(text),
  );
  return finalize(ix, owner); // the owner signs: a session key can never dispute
}

/** The revoke bundle for one session key (spec 0016 AC-11b, AC-12): close the
 * session PDA, revoke the SPL delegate, and sweep the key's lamports back to the
 * owner when the browser still holds the key (it must co sign the sweep). */
async function revokeBundle(
  owner: PublicKey,
  sessionKey: PublicKey,
  sweep: boolean,
): Promise<{ ixs: TransactionInstruction[]; coSigners: PublicKey[] }> {
  const program = getProgram();
  const ixs: TransactionInstruction[] = [
    await revokeSessionIx(program, owner, sessionKey),
    createRevokeInstruction(ata(owner), owner),
  ];
  const coSigners: PublicKey[] = [];
  if (sweep) {
    const lamports = await getReadConnection().getBalance(sessionKey, "confirmed");
    if (lamports > 0) {
      ixs.push(SystemProgram.transfer({ fromPubkey: sessionKey, toPubkey: owner, lamports }));
      coSigners.push(sessionKey);
    }
  }
  return { ixs, coSigners };
}

/** Start a session (spec 0016 AC-11): one owner signature creates the session PDA
 * with no cap (i64::MAX), approves the owner's tUSDC ATA to the session PDA, and
 * funds the key with SOL for fees and rent. A previous session held by the browser
 * is revoked and swept in the same transaction (one active session per owner). */
export async function buildCreateSession(
  owner: PublicKey,
  sessionKey: PublicKey,
  expiresTs: number,
  previousSessionKey: PublicKey | null = null,
  sweepPrevious = false,
): Promise<BuiltTx> {
  const now = Math.floor(Date.now() / 1000);
  if (expiresTs <= now || expiresTs > now + SESSION_MAX_TTL_S + 60)
    throw new Error("expiresTs must lie within the next 7 days");
  const program = getProgram();
  const ixs: TransactionInstruction[] = [];
  let coSigners: PublicKey[] = [];
  if (previousSessionKey) {
    const prev = await revokeBundle(owner, previousSessionKey, sweepPrevious);
    ixs.push(...prev.ixs);
    coSigners = prev.coSigners;
  }
  ixs.push(
    createAssociatedTokenAccountIdempotentInstruction(owner, ata(owner), owner, usdcMint()),
    await createSessionIx(program, owner, sessionKey, expiresTs, NO_SPEND_CAP),
    createApproveInstruction(ata(owner), sessionPda(owner, sessionKey), owner, U64_MAX),
    SystemProgram.transfer({
      fromPubkey: owner,
      toPubkey: sessionKey,
      lamports: SESSION_FUND_LAMPORTS,
    }),
  );
  return finalize(ixs, owner, "owner", coSigners);
}

/** End a session (spec 0016 AC-12): revoke on chain, revoke the delegate, sweep the key's SOL. */
export async function buildRevokeSession(
  owner: PublicKey,
  sessionKey: PublicKey,
  sweep = true,
): Promise<BuiltTx> {
  const { ixs, coSigners } = await revokeBundle(owner, sessionKey, sweep);
  return finalize(ixs, owner, "owner", coSigners);
}

export { sessionPda };
