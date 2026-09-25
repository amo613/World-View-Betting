// Shared LiteSVM "world" for the pool program (specs 0018 and 0017): a bootstrapped
// deployment (Config with its collateral vault and seed reserve, a funded reserve)
// with three distinct keys (admin, keeper, oracle), plus helpers for every
// instruction and an invariant check that runs after each step.
import { Keypair, PublicKey } from "@solana/web3.js";
import { expect } from "vitest";
import { floorC } from "../../packages/domain/src/pricing/pool";
import {
  HOLD_KIND,
  MARKET_STATUS,
  POOL_CONFIG,
  RESOLUTION_MODE,
  attestationIx,
  bondEscrowPda,
  buyIx,
  claimIx,
  closeMarketIx,
  collateralVaultPda,
  configPda,
  createSessionIx,
  decideDisputeIx,
  disputeProposalIx,
  expireDisputeIx,
  finalizeProposalIx,
  forceVoidIx,
  fundReserveIx,
  initConfigIx,
  marketPda,
  openMarketIx,
  parseMarketEvents,
  positionPda,
  proposalPda,
  proposeOutcomeIx,
  resolveIx,
  revokeSessionIx,
  seedReservePda,
  sellIx,
  sessionPda,
  signAttestation,
  signProposal,
  suspendMarketIx,
  unsuspendMarketIx,
  updateConfigIx,
  voidMarketIx,
  type ConfigArgs,
  type MarketEvent,
  type TradeAccounts,
} from "../../packages/domain/src/program/client";
import { Harness, big } from "./harness";

export const USD = 1_000_000n;
export const HOUR = 3_600;
export const RESERVE_FUNDING = 1_000n * USD;

export type N = { toString(): string };
export interface ConfigAcc {
  admin: PublicKey;
  keeperAuthority: PublicKey;
  treasuryUsdc: PublicKey;
  totalBooked: N;
  reserveTarget: N;
  seedSharesPerOutcome: N;
  challengeWindowSecs: N;
  disputeTimeoutSecs: N;
}
export interface MarketAcc {
  marketId: N;
  status: number;
  holdKind: number;
  outcomeCount: number;
  winningOutcome: number;
  resolutionMode: number;
  proposalLive: boolean;
  voidReason: number;
  payoutMode: number;
  proposalRound: number;
  openPositions: number;
  q: N[];
  seedShares: N;
  seedCost: N;
  poolAmount: N;
  bonusAmount: N;
  costBasisTotal: N;
  paidOut: N;
  winPot: N;
  winDivisor: N;
  refundPot: N;
  refundDivisor: N;
  seedDue: N;
  resolveAt: N;
  tradingClosesAt: N;
}
export interface PositionAcc {
  owner: PublicKey;
  shares: N[];
  costBasis: N[];
  rentPayer: PublicKey;
}
export interface ProposalAcc {
  market: PublicKey;
  round: number;
  proposer: PublicKey;
  outcome: number;
  status: number;
  isEarly: boolean;
  bond: N;
  challengeEndsAt: N;
  disputer: PublicKey;
  disputeBond: N;
  disputedAt: N;
}
export interface User {
  keypair: Keypair;
  usdc: PublicKey;
}
export interface OpenOpts {
  outcomeCount?: number;
  creator?: PublicKey;
  optimistic?: boolean;
  seedShares?: bigint;
  /** Seconds from now until trading closes (default 1 hour); resolve_at is 1 minute later. */
  closesIn?: number;
  resolveGap?: number;
}

/** Anchor's parser reports event names in camelCase; match case free. */
export function events<T = Record<string, unknown>>(logs: string[], name: string): T[] {
  return parseMarketEvents(logs)
    .filter((e: MarketEvent) => e.name.toLowerCase() === name.toLowerCase())
    .map((e) => e.data as unknown as T);
}
export function only<T = Record<string, unknown>>(logs: string[], name: string): T {
  const hits = events<T>(logs, name);
  expect(hits, `exactly one ${name} event`).toHaveLength(1);
  return hits[0]!;
}

export const defaultConfig = (keeper: PublicKey, oracle: PublicKey): ConfigArgs => ({
  keeperAuthority: keeper,
  oraclePubkey: oracle,
  ...POOL_CONFIG,
  paused: false,
});

export class World {
  nextId = 100n;
  private constructor(
    readonly h: Harness,
    readonly admin: Keypair,
    readonly keeper: Keypair,
    readonly oracle: Keypair,
    readonly treasury: PublicKey,
    readonly adminUsdc: PublicKey,
    public cfg: ConfigArgs,
  ) {}

  /** A fresh deployment; `tweak` adjusts the Config before init. The reserve is funded with 1,000 tUSDC. */
  static async create(
    tweak: (c: ConfigArgs) => void = () => {},
    funding = RESERVE_FUNDING,
  ): Promise<World> {
    const h = new Harness();
    const admin = h.payer;
    const keeper = Keypair.generate();
    const oracle = Keypair.generate();
    h.airdrop(keeper.publicKey, 100);
    const treasuryOwner = Keypair.generate();
    const treasury = h.tokenAccount(treasuryOwner.publicKey, 0n);
    const adminUsdc = h.tokenAccount(admin.publicKey, 1_000_000n * USD);
    const cfg = defaultConfig(keeper.publicKey, oracle.publicKey);
    tweak(cfg);
    h.send(
      [await initConfigIx(h.program, admin.publicKey, h.usdcMint.publicKey, treasury, cfg)],
      [admin],
    );
    if (funding > 0n)
      h.send([await fundReserveIx(h.program, admin.publicKey, adminUsdc, funding)], [admin]);
    return new World(h, admin, keeper, oracle, treasury, adminUsdc, cfg);
  }

  // --- reads -----------------------------------------------------------------

  config(): ConfigAcc {
    return this.h.account<ConfigAcc>("config", configPda());
  }
  market(id: bigint): MarketAcc {
    return this.h.account<MarketAcc>("market", marketPda(id));
  }
  q(id: bigint): bigint[] {
    const m = this.market(id);
    return Array.from({ length: m.outcomeCount }, (_, i) => big(m.q[i] ?? 0n));
  }
  pot(id: bigint): bigint {
    const m = this.market(id);
    return big(m.poolAmount) + big(m.bonusAmount);
  }
  position(u: User, id: bigint): PositionAcc {
    return this.h.account<PositionAcc>("position", positionPda(marketPda(id), u.keypair.publicKey));
  }
  proposal(id: bigint, round: number): ProposalAcc {
    return this.h.account<ProposalAcc>("proposal", proposalPda(marketPda(id), round));
  }
  reserve(): bigint {
    return this.h.tokenBalance(seedReservePda());
  }
  collateral(): bigint {
    return this.h.tokenBalance(collateralVaultPda());
  }
  treasuryBalance(): bigint {
    return this.h.tokenBalance(this.treasury);
  }
  escrow(id: bigint): bigint {
    return this.h.tokenBalance(bondEscrowPda(marketPda(id)));
  }

  // --- admin -----------------------------------------------------------------

  async updateConfig(tweak: (c: ConfigArgs) => void, signer: Keypair = this.admin): Promise<void> {
    const next = { ...this.cfg };
    tweak(next);
    this.h.send(
      [await updateConfigIx(this.h.program, signer.publicKey, this.treasury, next)],
      [signer],
    );
    this.cfg = next;
  }
  async fundReserve(amount: bigint): Promise<string[]> {
    return this.h.send(
      [await fundReserveIx(this.h.program, this.admin.publicKey, this.adminUsdc, amount)],
      [this.admin],
    );
  }
  async suspend(
    id: bigint,
    holdKind: number = HOLD_KIND.earlyHalt,
    signer: Keypair = this.keeper,
  ): Promise<string[]> {
    return this.h.send(
      [await suspendMarketIx(this.h.program, signer.publicKey, id, holdKind)],
      [signer],
    );
  }
  async unsuspend(id: bigint, signer: Keypair = this.admin): Promise<string[]> {
    return this.h.send([await unsuspendMarketIx(this.h.program, signer.publicKey, id)], [signer]);
  }

  // --- keeper ----------------------------------------------------------------

  async open(o: OpenOpts = {}): Promise<bigint> {
    const id = this.nextId++;
    this.h.send([await this.openIx(id, o)], [this.keeper]);
    return id;
  }
  async openIx(id: bigint, o: OpenOpts = {}, keeper: PublicKey = this.keeper.publicKey) {
    const now = this.h.now();
    const closesIn = o.closesIn ?? HOUR;
    return openMarketIx(this.h.program, keeper, {
      marketId: id,
      outcomeCount: o.outcomeCount ?? 2,
      seedShares: o.seedShares ?? 0n,
      resolveAt: now + closesIn + (o.resolveGap ?? 60),
      tradingClosesAt: now + closesIn,
      bindingHash: new Uint8Array(32).fill(7),
      latitudeE6: 52_520_000,
      longitudeE6: 13_405_000,
      creator: o.creator,
      resolutionMode: o.optimistic ? RESOLUTION_MODE.optimistic : RESOLUTION_MODE.direct,
    });
  }

  /** Resolve a direct market with the oracle's attestation; `opts` builds the failure cases. */
  async resolveIxs(
    id: bigint,
    outcome: number,
    opts: {
      oracle?: Keypair;
      keeper?: Keypair;
      signedOutcome?: number;
      observedAt?: number;
      withSig?: boolean;
    } = {},
  ) {
    const observedAt = opts.observedAt ?? Number(big(this.market(id).resolveAt));
    const signed = signAttestation(
      {
        market: marketPda(id),
        winningOutcome: opts.signedOutcome ?? outcome,
        observedValue: 1n,
        observedAt,
      },
      (opts.oracle ?? this.oracle).secretKey,
    );
    const keeper = opts.keeper ?? this.keeper;
    const ix = await resolveIx(this.h.program, keeper.publicKey, id, outcome, 1n, observedAt);
    return { ixs: opts.withSig === false ? [ix] : [attestationIx(signed), ix], signer: keeper };
  }
  async resolve(id: bigint, outcome: number): Promise<string[]> {
    const { ixs, signer } = await this.resolveIxs(id, outcome);
    return this.h.send(ixs, [signer]);
  }
  async void(id: bigint, reason = 1, signer: Keypair = this.keeper): Promise<string[]> {
    return this.h.send(
      [await voidMarketIx(this.h.program, signer.publicKey, id, reason)],
      [signer],
    );
  }
  async forceVoid(id: bigint, payer: Keypair = this.admin): Promise<string[]> {
    return this.h.send([await forceVoidIx(this.h.program, payer.publicKey, id)], [payer]);
  }
  async close(id: bigint): Promise<string[]> {
    const hadProposal = this.market(id).proposalRound > 0;
    return this.h.send(
      [
        await closeMarketIx(
          this.h.program,
          this.admin.publicKey,
          id,
          this.keeper.publicKey,
          hadProposal,
        ),
      ],
      [this.admin],
    );
  }

  // --- users -----------------------------------------------------------------

  user(usdc = 10_000): User {
    return this.h.user(usdc);
  }
  trade(
    u: User,
    creatorUsdc: PublicKey | null = null,
    session: { pda: PublicKey; key: Keypair } | null = null,
  ): TradeAccounts {
    return {
      authority: session ? session.key.publicKey : u.keypair.publicKey,
      owner: u.keypair.publicKey,
      session: session?.pda ?? null,
      ownerUsdc: u.usdc,
      treasuryUsdc: this.treasury,
      creatorUsdc,
    };
  }
  async buy(
    u: User,
    id: bigint,
    outcome: number,
    amount: bigint,
    o: { minOut?: bigint; creatorUsdc?: PublicKey | null } = {},
  ): Promise<string[]> {
    const ix = await buyIx(
      this.h.program,
      id,
      this.trade(u, o.creatorUsdc ?? null),
      outcome,
      amount,
      o.minOut ?? 0n,
    );
    return this.h.send([ix], [u.keypair]);
  }
  async sell(
    u: User,
    id: bigint,
    outcome: number,
    shares: bigint,
    o: { minOut?: bigint; creatorUsdc?: PublicKey | null } = {},
  ): Promise<string[]> {
    const ix = await sellIx(
      this.h.program,
      id,
      this.trade(u, o.creatorUsdc ?? null),
      outcome,
      shares,
      o.minOut ?? 0n,
    );
    return this.h.send([ix], [u.keypair]);
  }
  async claim(u: User, id: bigint): Promise<string[]> {
    const ix = await claimIx(
      this.h.program,
      id,
      this.admin.publicKey,
      u.keypair.publicKey,
      u.usdc,
      u.keypair.publicKey,
    );
    return this.h.send([ix], [this.admin]);
  }

  /** A session key for `u` with its trade account delegated to the session PDA. */
  async session(
    u: User,
    maxSpend: bigint,
    expiresInSecs = HOUR,
  ): Promise<{ pda: PublicKey; key: Keypair }> {
    const key = Keypair.generate();
    this.h.airdrop(key.publicKey, 10);
    const pda = sessionPda(u.keypair.publicKey, key.publicKey);
    const balance = this.h.tokenBalance(u.usdc);
    this.h.tokenAccount(u.keypair.publicKey, balance, pda, 1_000_000n * USD);
    this.h.send(
      [
        await createSessionIx(
          this.h.program,
          u.keypair.publicKey,
          key.publicKey,
          this.h.now() + expiresInSecs,
          maxSpend,
        ),
      ],
      [u.keypair],
    );
    return { pda, key };
  }
  async buyViaSession(
    u: User,
    s: { pda: PublicKey; key: Keypair },
    id: bigint,
    outcome: number,
    amount: bigint,
  ): Promise<string[]> {
    const ix = await buyIx(this.h.program, id, this.trade(u, null, s), outcome, amount, 0n);
    return this.h.send([ix], [s.key]);
  }
  async sellViaSession(
    u: User,
    s: { pda: PublicKey; key: Keypair },
    id: bigint,
    outcome: number,
    shares: bigint,
  ): Promise<string[]> {
    const ix = await sellIx(this.h.program, id, this.trade(u, null, s), outcome, shares, 0n);
    return this.h.send([ix], [s.key]);
  }
  async revokeSession(u: User, s: { key: Keypair }): Promise<string[]> {
    return this.h.send(
      [await revokeSessionIx(this.h.program, u.keypair.publicKey, s.key.publicKey)],
      [u.keypair],
    );
  }

  // --- optimistic resolution ---------------------------------------------------

  async proposeIxs(
    id: bigint,
    outcome: number,
    o: {
      isEarly?: boolean;
      round?: number;
      oracle?: Keypair;
      proposer?: Keypair;
      signedOutcome?: number;
      withSig?: boolean;
      evidence?: Uint8Array;
    } = {},
  ) {
    const round = o.round ?? this.market(id).proposalRound;
    const evidenceHash = o.evidence ?? new Uint8Array(32).fill(9);
    const proposer = o.proposer ?? this.keeper;
    const signed = signProposal(
      {
        market: marketPda(id),
        round,
        outcome: o.signedOutcome ?? outcome,
        observedValue: 42n,
        evidenceHash,
      },
      (o.oracle ?? this.oracle).secretKey,
    );
    const ix = await proposeOutcomeIx(
      this.h.program,
      proposer.publicKey,
      this.h.usdcMint.publicKey,
      {
        marketId: id,
        round,
        outcome,
        observedValue: 42n,
        evidenceHash,
        isEarly: o.isEarly ?? false,
      },
    );
    return { ixs: o.withSig === false ? [ix] : [attestationIx(signed), ix], signer: proposer };
  }
  async propose(
    id: bigint,
    outcome: number,
    o: { isEarly?: boolean; proposer?: Keypair } = {},
  ): Promise<string[]> {
    const { ixs, signer } = await this.proposeIxs(id, outcome, o);
    return this.h.send(ixs, [signer]);
  }
  async dispute(
    u: User,
    id: bigint,
    round?: number,
    signer: Keypair = u.keypair,
  ): Promise<string[]> {
    const r = round ?? this.market(id).proposalRound - 1;
    const ix = await disputeProposalIx(
      this.h.program,
      signer.publicKey,
      u.usdc,
      id,
      r,
      new Uint8Array(32).fill(3),
    );
    return this.h.send([ix], [signer]);
  }
  private settle(id: bigint, authority: Keypair, disputerUsdc: PublicKey | null) {
    const round = this.market(id).proposalRound - 1;
    const p = this.proposal(id, round);
    return {
      authority: authority.publicKey,
      marketId: id,
      round,
      proposer: p.proposer,
      disputerUsdc,
    };
  }
  async finalize(id: bigint, cranker: Keypair = this.admin): Promise<string[]> {
    return this.h.send(
      [await finalizeProposalIx(this.h.program, this.settle(id, cranker, null))],
      [cranker],
    );
  }
  async decide(
    id: bigint,
    decision: number,
    outcome = 255,
    disputerUsdc: PublicKey | null = null,
    admin: Keypair = this.admin,
  ): Promise<string[]> {
    return this.h.send(
      [
        await decideDisputeIx(
          this.h.program,
          this.settle(id, admin, disputerUsdc),
          decision,
          outcome,
        ),
      ],
      [admin],
    );
  }
  async expire(
    id: bigint,
    disputerUsdc: PublicKey,
    cranker: Keypair = this.admin,
  ): Promise<string[]> {
    return this.h.send(
      [await expireDisputeIx(this.h.program, this.settle(id, cranker, disputerUsdc))],
      [cranker],
    );
  }

  // --- clock -------------------------------------------------------------------

  warpToClose(id: bigint): void {
    this.h.setClock(Number(big(this.market(id).tradingClosesAt)));
  }
  warpToResolve(id: bigint): void {
    this.h.setClock(Number(big(this.market(id).resolveAt)));
  }

  /** Async aware expectError: awaits `fn`, asserts it throws the Anchor `code`. */
  async expectErr(code: string, fn: () => Promise<unknown>): Promise<void> {
    try {
      await fn();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes(`Error Code: ${code}.`)) return;
      throw new Error(`expected ${code}, got:\n${msg}`);
    }
    throw new Error(`expected error ${code}, but it succeeded`);
  }

  /** Spec 0018 AC-2, checked exactly: the collateral vault holds exactly the booked
   * money, the booked money is exactly the sum over live markets, every open pool
   * covers C(q), and every escrow holds exactly its live bonds. */
  checkInvariants(label: string): void {
    const markets = this.h.accountsOf<MarketAcc>("market");
    const booked = big(this.config().totalBooked);
    const sum = markets.reduce(
      (s, m) => s + big(m.poolAmount) + big(m.bonusAmount) - big(m.paidOut),
      0n,
    );
    expect(this.collateral(), `${label}: collateral vault == total_booked`).toBe(booked);
    expect(booked, `${label}: total_booked == sum(pool + bonus - paid_out)`).toBe(sum);
    for (const m of markets) {
      const final = m.status === MARKET_STATUS.RESOLVED || m.status === MARKET_STATUS.VOID;
      const q = Array.from({ length: m.outcomeCount }, (_, i) => big(m.q[i] ?? 0n));
      if (!final)
        expect(big(m.poolAmount) >= floorC(q), `${label}: pool covers C(q) ${m.marketId}`).toBe(
          true,
        );
      else
        expect(
          big(m.paidOut) <= big(m.poolAmount) + big(m.bonusAmount),
          `${label}: paid <= pot ${m.marketId}`,
        ).toBe(true);
      const id = big(m.marketId);
      const escrowExists = this.h.exists(bondEscrowPda(marketPda(id)));
      if (m.proposalLive) {
        const p = this.proposal(id, m.proposalRound - 1);
        expect(this.escrow(id), `${label}: escrow == live bonds ${m.marketId}`).toBe(
          big(p.bond) + big(p.disputeBond),
        );
      } else if (escrowExists) {
        expect(
          this.escrow(id),
          `${label}: escrow empty without a live proposal ${m.marketId}`,
        ).toBe(0n);
      }
    }
  }
}
