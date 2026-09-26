// Program client (Anchor 1.x) for the pool program (specs 0018 and 0017): program
// id, PDAs, a Program instance, and instruction builders. ONE source for the engine (keeper), the web server
// (building txs), scripts (bootstrap), and the LiteSVM tests. Server side only;
// client React components import `constants.ts`.
import * as anchorModule from "@anchor-lang/core";
import type { Program as ProgramType } from "@anchor-lang/core";
import {
  Keypair,
  PublicKey,
  SYSVAR_INSTRUCTIONS_PUBKEY,
  SystemProgram,
  type Connection,
} from "@solana/web3.js";
import { MARKET_IDL } from "./constants";
import type { Market } from "./types";

export * from "./constants";
export * from "./attestation";

// ponytail: @anchor-lang/core ships without an `exports` map, so Node ESM (tsx,
// Vitest) sees only the CJS `default`, while a bundler sees the ESM named exports.
// Resolve both shapes. Upgrade to named imports once the package adds `exports`.
type AnchorModule = typeof anchorModule;
const anchor: AnchorModule =
  (anchorModule as AnchorModule & { default?: AnchorModule }).default ?? anchorModule;
const { AnchorProvider, BN, BorshCoder, EventParser, Program, convertIdlToCamelCase } = anchor;

export const MARKET_PROGRAM_ID = new PublicKey((MARKET_IDL as { address: string }).address);
export const TOKEN_PROGRAM_ID = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");

export interface MarketEvent {
  name: string;
  data: Record<string, unknown>;
}

let _eventParser: InstanceType<typeof EventParser> | undefined;
export const parseMarketEvents = (logs: string[]): MarketEvent[] => {
  _eventParser ??= new EventParser(
    MARKET_PROGRAM_ID,
    new BorshCoder(convertIdlToCamelCase(MARKET_IDL as Market)),
  );
  return [..._eventParser.parseLogs(logs)].map((e) => ({
    name: e.name,
    data: e.data as Record<string, unknown>,
  }));
};

const seed = (s: string) => Buffer.from(s);
const pda = (seeds: (Buffer | Uint8Array)[]) =>
  PublicKey.findProgramAddressSync(seeds, MARKET_PROGRAM_ID)[0];
const u64le = (v: bigint) => {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(v);
  return b;
};
const u32le = (v: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(v);
  return b;
};

export const configPda = () => pda([seed("config")]);
export const collateralVaultPda = () => pda([seed("vault_collateral")]);
export const seedReservePda = () => pda([seed("seed_reserve")]);
export const marketPda = (marketId: bigint) => pda([seed("market"), u64le(marketId)]);
export const positionPda = (market: PublicKey, owner: PublicKey) =>
  pda([seed("position"), market.toBuffer(), owner.toBuffer()]);
export const sessionPda = (owner: PublicKey, sessionKey: PublicKey) =>
  pda([seed("session"), owner.toBuffer(), sessionKey.toBuffer()]);
export const proposalPda = (market: PublicKey, round: number) =>
  pda([seed("proposal"), market.toBuffer(), u32le(round)]);
export const bondEscrowPda = (market: PublicKey) => pda([seed("bond_escrow"), market.toBuffer()]);
export const exitOrderPda = (
  market: PublicKey,
  owner: PublicKey,
  outcome: number,
  direction: number,
) =>
  pda([seed("exit_order"), market.toBuffer(), owner.toBuffer(), Buffer.from([outcome, direction])]);

/** bigint/number -> Anchor BN (u64/i64/u128). */
export const bn = (v: bigint | number) => new BN(v.toString());
export const big = (v: { toString(): string }): bigint => BigInt(v.toString());

export type MarketProgram = ProgramType<Market>;

/** Program client. `.rpc()` is never used (we only build instructions and send them ourselves). */
export const createMarketProgram = (connection: Connection, signer?: Keypair): MarketProgram => {
  const kp = signer ?? Keypair.generate();
  // Minimal wallet shim instead of Anchor's NodeWallet: the AnchorProvider only
  // needs a wallet-shaped object here (we build instructions and sign+send them
  // ourselves, never `.rpc()`), and Anchor's `Wallet` export is Node-only, so it
  // is undefined in the Next webpack server bundle ("Wallet is not a
  // constructor"). This signs with the keypair when asked, for any incidental use.
  const signTx = <T>(tx: T): T => {
    const t = tx as unknown as {
      partialSign?: (k: Keypair) => void;
      sign?: (s: Keypair[]) => void;
    };
    if (typeof t.partialSign === "function") t.partialSign(kp);
    else if (typeof t.sign === "function") t.sign([kp]);
    return tx;
  };
  const wallet = {
    publicKey: kp.publicKey,
    payer: kp,
    signTransaction: async <T>(tx: T): Promise<T> => signTx(tx),
    signAllTransactions: async <T>(txs: T[]): Promise<T[]> => txs.map(signTx),
  };
  const provider = new AnchorProvider(
    connection,
    wallet as unknown as ConstructorParameters<typeof AnchorProvider>[1],
    { commitment: "confirmed" },
  );
  return new Program(MARKET_IDL as Market, provider) as MarketProgram;
};

// --- Admin -----------------------------------------------------------------

/** The settable Config values (programs/market ConfigParams). */
export interface ConfigArgs {
  keeperAuthority: PublicKey;
  oraclePubkey: PublicKey;
  tradingFeeBps: number;
  feePlatformBps: number;
  feePoolBps: number;
  feeCreatorBps: number;
  seedSharesPerOutcome: bigint;
  seedMin: bigint;
  seedMax: bigint;
  reserveTarget: bigint;
  proposalBond: bigint;
  bondPotBps: number;
  maxStalenessSecs: number;
  forceVoidTimeoutSecs: number;
  challengeWindowSecs: number;
  disputeTimeoutSecs: number;
  paused: boolean;
}

const configParams = (c: ConfigArgs) => ({
  keeperAuthority: c.keeperAuthority,
  oraclePubkey: c.oraclePubkey,
  tradingFeeBps: c.tradingFeeBps,
  feePlatformBps: c.feePlatformBps,
  feePoolBps: c.feePoolBps,
  feeCreatorBps: c.feeCreatorBps,
  seedSharesPerOutcome: bn(c.seedSharesPerOutcome),
  seedMin: bn(c.seedMin),
  seedMax: bn(c.seedMax),
  reserveTarget: bn(c.reserveTarget),
  proposalBond: bn(c.proposalBond),
  bondPotBps: c.bondPotBps,
  maxStalenessSecs: bn(c.maxStalenessSecs),
  forceVoidTimeoutSecs: bn(c.forceVoidTimeoutSecs),
  challengeWindowSecs: bn(c.challengeWindowSecs),
  disputeTimeoutSecs: bn(c.disputeTimeoutSecs),
  paused: c.paused,
});

/** Create the Config with its collateral vault and seed reserve (spec 0018). */
export const initConfigIx = (
  program: MarketProgram,
  admin: PublicKey,
  usdcMint: PublicKey,
  treasuryUsdc: PublicKey,
  c: ConfigArgs,
) =>
  program.methods
    .initConfig(configParams(c))
    .accountsStrict({
      admin,
      config: configPda(),
      usdcMint,
      treasuryUsdc,
      collateralVault: collateralVaultPda(),
      seedReserve: seedReservePda(),
      tokenProgram: TOKEN_PROGRAM_ID,
      systemProgram: SystemProgram.programId,
    })
    .instruction();

export const updateConfigIx = (
  program: MarketProgram,
  admin: PublicKey,
  treasuryUsdc: PublicKey,
  c: ConfigArgs,
) =>
  program.methods
    .updateConfig(configParams(c))
    .accountsStrict({ admin, config: configPda(), treasuryUsdc })
    .instruction();

/** Move tUSDC into the seed reserve (anyone; the deploy script funds it once). */
export const fundReserveIx = (
  program: MarketProgram,
  funder: PublicKey,
  funderUsdc: PublicKey,
  amount: bigint,
) =>
  program.methods
    .fundReserve(bn(amount))
    .accountsStrict({
      funder,
      config: configPda(),
      funderUsdc,
      seedReserve: seedReservePda(),
      tokenProgram: TOKEN_PROGRAM_ID,
    })
    .instruction();

/** Halt trading: HOLD_KIND.earlyHalt (keeper or admin) or HOLD_KIND.admin (admin). */
export const suspendMarketIx = (
  program: MarketProgram,
  authority: PublicKey,
  marketId: bigint,
  holdKind: number,
) =>
  program.methods
    .suspendMarket(holdKind)
    .accountsStrict({ authority, config: configPda(), market: marketPda(marketId) })
    .instruction();

/** Reopen a halted market (admin only; never while a proposal is live). */
export const unsuspendMarketIx = (program: MarketProgram, admin: PublicKey, marketId: bigint) =>
  program.methods
    .unsuspendMarket()
    .accountsStrict({ admin, config: configPda(), market: marketPda(marketId) })
    .instruction();

// --- Keeper ----------------------------------------------------------------

export interface OpenMarketArgs {
  marketId: bigint;
  /** Number of outcomes, 2..8 (spec 0018 AC-9). Defaults to 2. */
  outcomeCount?: number;
  /** Start share per outcome; 0n (default) takes Config.seed_shares_per_outcome. */
  seedShares?: bigint;
  resolveAt: number;
  tradingClosesAt: number;
  bindingHash: Uint8Array; // 32 bytes
  latitudeE6: number;
  longitudeE6: number;
  /** Market creator; omit or PublicKey.default() for an AI / no-creator market (spec 0011). */
  creator?: PublicKey;
  /** RESOLUTION_MODE.direct (default) or RESOLUTION_MODE.optimistic. */
  resolutionMode?: number;
}

export const openMarketIx = (program: MarketProgram, keeper: PublicKey, a: OpenMarketArgs) =>
  program.methods
    .openMarket({
      marketId: bn(a.marketId),
      outcomeCount: a.outcomeCount ?? 2,
      seedShares: bn(a.seedShares ?? 0n),
      resolveAt: bn(a.resolveAt),
      tradingClosesAt: bn(a.tradingClosesAt),
      bindingHash: Array.from(a.bindingHash),
      latitudeE6: a.latitudeE6,
      longitudeE6: a.longitudeE6,
      creator: a.creator ?? PublicKey.default,
      resolutionMode: a.resolutionMode ?? 0,
    })
    .accountsStrict({
      keeper,
      config: configPda(),
      market: marketPda(a.marketId),
      collateralVault: collateralVaultPda(),
      seedReserve: seedReservePda(),
      tokenProgram: TOKEN_PROGRAM_ID,
      systemProgram: SystemProgram.programId,
    })
    .instruction();

/** The accounts every finalization moves money between. */
const vaults = () => ({
  collateralVault: collateralVaultPda(),
  seedReserve: seedReservePda(),
  tokenProgram: TOKEN_PROGRAM_ID,
});

/** Resolve a direct market. The Ed25519 attestation instruction (attestationIx) must sit directly before this. */
export const resolveIx = (
  program: MarketProgram,
  keeper: PublicKey,
  marketId: bigint,
  winningOutcome: number,
  observedValue: bigint,
  observedAt: number,
) =>
  program.methods
    .resolve(winningOutcome, bn(observedValue), bn(observedAt))
    .accountsStrict({
      keeper,
      config: configPda(),
      market: marketPda(marketId),
      ...vaults(),
      instructionsSysvar: SYSVAR_INSTRUCTIONS_PUBKEY,
    })
    .instruction();

/** Void by the keeper (reasons 1, 2, 5, 6) or the admin (also 3, the takedown). */
export const voidMarketIx = (
  program: MarketProgram,
  authority: PublicKey,
  marketId: bigint,
  reason: number,
) =>
  program.methods
    .voidMarket(reason)
    .accountsStrict({ authority, config: configPda(), market: marketPda(marketId), ...vaults() })
    .instruction();

/** Permissionless timeout void (spec 0007 AC-7): anyone may call past the deadline. */
export const forceVoidIx = (program: MarketProgram, payer: PublicKey, marketId: bigint) =>
  program.methods
    .forceVoid()
    .accountsStrict({ payer, config: configPda(), market: marketPda(marketId), ...vaults() })
    .instruction();

/** Permissionless close once every position is claimed: dust to the reserve, the
 * bond escrow closed (pass `hadProposal` when the market ever had one), rent to the keeper. */
export const closeMarketIx = (
  program: MarketProgram,
  payer: PublicKey,
  marketId: bigint,
  keeper: PublicKey,
  hadProposal: boolean,
) => {
  const market = marketPda(marketId);
  return program.methods
    .closeMarket()
    .accountsStrict({
      payer,
      config: configPda(),
      market,
      ...vaults(),
      bondEscrow: hadProposal ? bondEscrowPda(market) : null,
      rentRecipient: keeper,
    })
    .instruction();
};

// --- User ------------------------------------------------------------------

export interface TradeAccounts {
  authority: PublicKey; // owner or session key
  owner: PublicKey;
  session: PublicKey | null; // session PDA or null
  ownerUsdc: PublicKey;
  /** Config.treasury_usdc: the platform's fee sink above the reserve target. */
  treasuryUsdc: PublicKey;
  /** The market creator's ATA when it has one; null for an AI / no-creator market or a self trade. */
  creatorUsdc: PublicKey | null;
}

const tradeAccounts = (marketId: bigint, a: TradeAccounts) => {
  const market = marketPda(marketId);
  return {
    authority: a.authority,
    owner: a.owner,
    session: a.session,
    config: configPda(),
    market,
    position: positionPda(market, a.owner),
    ownerUsdc: a.ownerUsdc,
    collateralVault: collateralVaultPda(),
    seedReserve: seedReservePda(),
    treasuryUsdc: a.treasuryUsdc,
    creatorUsdc: a.creatorUsdc,
    tokenProgram: TOKEN_PROGRAM_ID,
  };
};

export const buyIx = (
  program: MarketProgram,
  marketId: bigint,
  a: TradeAccounts,
  outcome: number,
  amount: bigint,
  minSharesOut: bigint,
) =>
  program.methods
    .buy(outcome, bn(amount), bn(minSharesOut))
    .accountsStrict({ ...tradeAccounts(marketId, a), systemProgram: SystemProgram.programId })
    .instruction();

export const sellIx = (
  program: MarketProgram,
  marketId: bigint,
  a: TradeAccounts,
  outcome: number,
  shares: bigint,
  minProceeds: bigint,
) =>
  program.methods
    .sell(outcome, bn(shares), bn(minProceeds))
    .accountsStrict(tradeAccounts(marketId, a))
    .instruction();

/** rentPayer = position.rent_payer (the owner): the rent returns there on close. */
export const claimIx = (
  program: MarketProgram,
  marketId: bigint,
  cranker: PublicKey,
  owner: PublicKey,
  ownerUsdc: PublicKey,
  rentPayer: PublicKey,
) => {
  const market = marketPda(marketId);
  return program.methods
    .claim()
    .accountsStrict({
      cranker,
      owner,
      rentPayer,
      config: configPda(),
      market,
      position: positionPda(market, owner),
      ownerUsdc,
      collateralVault: collateralVaultPda(),
      tokenProgram: TOKEN_PROGRAM_ID,
    })
    .instruction();
};

export const createSessionIx = (
  program: MarketProgram,
  owner: PublicKey,
  sessionKey: PublicKey,
  expiresTs: number,
  maxSpend: bigint,
) =>
  program.methods
    .createSession(bn(expiresTs), bn(maxSpend))
    .accountsStrict({
      owner,
      sessionKey,
      session: sessionPda(owner, sessionKey),
      systemProgram: SystemProgram.programId,
    })
    .instruction();

export const revokeSessionIx = (program: MarketProgram, owner: PublicKey, sessionKey: PublicKey) =>
  program.methods
    .revokeSession()
    .accountsStrict({ owner, session: sessionPda(owner, sessionKey) })
    .instruction();

// --- Optimistic resolution (spec 0017) ---------------------------------------

export interface ProposeArgs {
  marketId: bigint;
  round: number;
  outcome: number;
  observedValue: bigint;
  evidenceHash: Uint8Array; // 32 bytes
  isEarly: boolean;
}

/** Propose an outcome. The oracle's GEVPROP1 attestation instruction must sit directly before this. */
export const proposeOutcomeIx = (
  program: MarketProgram,
  proposer: PublicKey,
  usdcMint: PublicKey,
  p: ProposeArgs,
) => {
  const market = marketPda(p.marketId);
  return program.methods
    .proposeOutcome(p.round, p.outcome, bn(p.observedValue), Array.from(p.evidenceHash), p.isEarly)
    .accountsStrict({
      proposer,
      config: configPda(),
      market,
      proposal: proposalPda(market, p.round),
      bondEscrow: bondEscrowPda(market),
      seedReserve: seedReservePda(),
      usdcMint,
      instructionsSysvar: SYSVAR_INSTRUCTIONS_PUBKEY,
      tokenProgram: TOKEN_PROGRAM_ID,
      systemProgram: SystemProgram.programId,
    })
    .instruction();
};

/** Dispute the live proposal (the position owner's main wallet signs). */
export const disputeProposalIx = (
  program: MarketProgram,
  disputer: PublicKey,
  disputerUsdc: PublicKey,
  marketId: bigint,
  round: number,
  reasonHash: Uint8Array,
) => {
  const market = marketPda(marketId);
  return program.methods
    .disputeProposal(Array.from(reasonHash))
    .accountsStrict({
      disputer,
      config: configPda(),
      market,
      proposal: proposalPda(market, round),
      position: positionPda(market, disputer),
      disputerUsdc,
      bondEscrow: bondEscrowPda(market),
      tokenProgram: TOKEN_PROGRAM_ID,
    })
    .instruction();
};

/** The accounts finalize, decide and expire share; `proposer` gets the proposal rent back. */
export interface SettleProposalAccounts {
  authority: PublicKey;
  marketId: bigint;
  round: number;
  proposer: PublicKey;
  /** The disputer's token account when a disputer is owed a bond, else null. */
  disputerUsdc: PublicKey | null;
}

const settleAccounts = (a: SettleProposalAccounts) => {
  const market = marketPda(a.marketId);
  return {
    authority: a.authority,
    config: configPda(),
    market,
    proposal: proposalPda(market, a.round),
    proposer: a.proposer,
    bondEscrow: bondEscrowPda(market),
    ...vaults(),
    disputerUsdc: a.disputerUsdc,
  };
};

export const finalizeProposalIx = (program: MarketProgram, a: SettleProposalAccounts) =>
  program.methods.finalizeProposal().accountsStrict(settleAccounts(a)).instruction();

/** Admin: DECISION.upheld, overturned (to `outcome`), rejected, or void. */
export const decideDisputeIx = (
  program: MarketProgram,
  a: SettleProposalAccounts,
  decision: number,
  outcome = 255,
) =>
  program.methods.decideDispute(decision, outcome).accountsStrict(settleAccounts(a)).instruction();

export const expireDisputeIx = (program: MarketProgram, a: SettleProposalAccounts) =>
  program.methods.expireDispute().accountsStrict(settleAccounts(a)).instruction();

// --- Conditional exits (spec 0019 AC-32) --------------------------------------

/** Who signs an exit order: the owner, or their session key with its session PDA. */
export interface ExitSigner {
  authority: PublicKey;
  owner: PublicKey;
  session: PublicKey | null;
}

export interface ExitOrderArgs {
  outcome: number;
  /** EXIT_DIRECTION.atOrAbove or atOrBelow. */
  direction: number;
  triggerBps: number;
  shares: bigint;
  /** The least payout after the fee. */
  minPayout: bigint;
}

export const placeExitOrderIx = (
  program: MarketProgram,
  marketId: bigint,
  s: ExitSigner,
  o: ExitOrderArgs,
) => {
  const market = marketPda(marketId);
  return program.methods
    .placeExitOrder(o.outcome, o.direction, o.triggerBps, bn(o.shares), bn(o.minPayout))
    .accountsStrict({
      authority: s.authority,
      owner: s.owner,
      session: s.session,
      config: configPda(),
      market,
      position: positionPda(market, s.owner),
      exitOrder: exitOrderPda(market, s.owner, o.outcome, o.direction),
      systemProgram: SystemProgram.programId,
    })
    .instruction();
};

/** The owner (or session) any time; anyone once the market is final or closed. */
export const cancelExitOrderIx = (
  program: MarketProgram,
  marketId: bigint,
  s: ExitSigner,
  outcome: number,
  direction: number,
) => {
  const market = marketPda(marketId);
  return program.methods
    .cancelExitOrder()
    .accountsStrict({
      authority: s.authority,
      owner: s.owner,
      session: s.session,
      market,
      exitOrder: exitOrderPda(market, s.owner, outcome, direction),
    })
    .instruction();
};

export interface ExecuteExitAccounts {
  cranker: PublicKey;
  owner: PublicKey;
  ownerUsdc: PublicKey;
  treasuryUsdc: PublicKey;
  /** The market creator's ATA when the creator earns on this sale, else null. */
  creatorUsdc: PublicKey | null;
}

/** Permissionless: sells a due order, paid to its owner. */
export const executeExitOrderIx = (
  program: MarketProgram,
  marketId: bigint,
  a: ExecuteExitAccounts,
  outcome: number,
  direction: number,
) => {
  const market = marketPda(marketId);
  return program.methods
    .executeExitOrder()
    .accountsStrict({
      cranker: a.cranker,
      owner: a.owner,
      config: configPda(),
      market,
      position: positionPda(market, a.owner),
      exitOrder: exitOrderPda(market, a.owner, outcome, direction),
      ownerUsdc: a.ownerUsdc,
      collateralVault: collateralVaultPda(),
      seedReserve: seedReservePda(),
      treasuryUsdc: a.treasuryUsdc,
      creatorUsdc: a.creatorUsdc,
      tokenProgram: TOKEN_PROGRAM_ID,
    })
    .instruction();
};
