// Spec 0017 AC-13 to AC-19 against the compiled market.so: proposals need the keeper
// (or admin) plus the oracle's GEVPROP1 signature and a bond from the reserve that
// scales with the pot; only holders with 1 tUSDC at stake dispute, from their main
// wallet, inside the window; finalize, the four admin decisions and the expiry pay
// the bonds exactly; the void guard holds while a proposal is live.
import type { Address } from "@solana/kit";
import { Keypair } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { settleVoid, settleWinner, splitBonds } from "../../packages/domain/src/pricing/pool";
import {
  DECISION,
  HOLD_KIND,
  MARKET_STATUS,
  PROPOSAL_STATUS,
  VOID_REASON,
  bondEscrowPda,
  marketPda,
  proposalPda,
} from "../../packages/domain/src/program/client";
import { big } from "./harness";
import { HOUR, USD, World, only, type N, type User } from "./world";

const BOND = 10n * USD;

interface ProposalCreatedData {
  round: number;
  outcome: number;
  bond: N;
  isEarly: boolean;
  challengeEndsAt: N;
  proposedAt: N;
}
interface DecidedData {
  decision: number;
  outcome: number;
  toDisputer: N;
  toReserve: N;
}

/** An optimistic market with a disputer holding 20 tUSDC of "no" and a "yes" holder. */
async function setup(): Promise<{ w: World; id: bigint; yes: User; no: User }> {
  const w = await World.create();
  const id = await w.open({ optimistic: true });
  const yes = w.user();
  const no = w.user();
  await w.buy(yes, id, 0, 30n * USD);
  await w.buy(no, id, 1, 20n * USD);
  return { w, id, yes, no };
}

const lamports = (w: World, k: Keypair): bigint =>
  BigInt(w.h.svm.getBalance(k.publicKey.toBase58() as Address) ?? 0n);

describe("propose_outcome: two keys and the bond (AC-13)", () => {
  it("draws the bond from the reserve into the escrow and records the proposal", async () => {
    const { w, id } = await setup();
    w.warpToResolve(id);
    const reserveBefore = w.reserve();
    const ev = only<ProposalCreatedData>(await w.propose(id, 0), "ProposalCreated");
    expect(ev.round).toBe(0);
    expect(big(ev.bond)).toBe(BOND);
    expect(big(ev.challengeEndsAt)).toBe(big(ev.proposedAt) + 2n * 3_600n);
    expect(ev.isEarly).toBe(false);
    expect(reserveBefore - w.reserve()).toBe(BOND);
    expect(w.escrow(id)).toBe(BOND);
    const m = w.market(id);
    expect(m.proposalLive).toBe(true);
    expect(m.proposalRound).toBe(1);
    const p = w.proposal(id, 0);
    expect(p.status).toBe(PROPOSAL_STATUS.inChallenge);
    expect(p.proposer.toBase58()).toBe(w.keeper.publicKey.toBase58());
    w.checkInvariants("after propose");
  });

  it("scales the bond to 1 % of a large pot", async () => {
    const w = await World.create();
    const id = await w.open({ optimistic: true });
    await w.buy(w.h.user(10_000), id, 0, 4_000n * USD);
    w.warpToResolve(id);
    const pot = w.pot(id);
    const ev = only<ProposalCreatedData>(await w.propose(id, 0), "ProposalCreated");
    expect(big(ev.bond)).toBe((pot * 100n) / 10_000n);
    expect(big(ev.bond) > BOND).toBe(true);
  });

  it("rejects a missing, a foreign or a mismatching oracle signature and a stranger as proposer", async () => {
    const { w, id } = await setup();
    w.warpToResolve(id);
    const stranger = Keypair.generate();
    w.h.airdrop(stranger.publicKey, 5);
    const send = async (o: Parameters<World["proposeIxs"]>[2]) => {
      const { ixs, signer } = await w.proposeIxs(id, 0, o);
      return w.h.send(ixs, [signer]);
    };
    await w.expectErr("InvalidAttestation", () => send({ withSig: false }));
    await w.expectErr("InvalidAttestation", () => send({ oracle: stranger }));
    await w.expectErr("InvalidAttestation", () => send({ signedOutcome: 1 }));
    await w.expectErr("InvalidAttestation", () => send({ oracle: w.keeper })); // the keeper key alone is not enough
    await w.expectErr("NotAuthorized", () => send({ proposer: stranger }));
    await w.expectErr("InvalidParam", () => send({ round: 1 }));
    await send({});
    expect(w.market(id).proposalLive).toBe(true);
  });

  it("enforces the mode, the timing, one live proposal, the outcome range and the reserve", async () => {
    const w = await World.create();
    const direct = await w.open();
    w.warpToResolve(direct);
    await w.expectErr("WrongResolutionMode", () => w.propose(direct, 0));

    const id = await w.open({ optimistic: true });
    await w.expectErr("ResolveNotDue", () => w.propose(id, 0)); // not early, before resolve_at
    await w.expectErr("InvalidOutcome", () => w.propose(id, 2, { isEarly: true }));
    w.warpToResolve(id);
    await w.expectErr("InvalidParam", () => w.propose(id, 0, { isEarly: true })); // "early" after resolve_at
    await w.propose(id, 1);
    await w.expectErr("ProposalLive", () => w.propose(id, 0, { proposer: w.admin }));

    // A reserve that cannot cover the bond (and cannot reach it) refuses the proposal.
    const poor = await World.create(undefined, 20n * USD);
    const m = await poor.open({ optimistic: true }); // leaves 5.86 in the reserve
    poor.warpToResolve(m);
    await poor.expectErr("ReserveLow", () => poor.propose(m, 0));
  });

  it("an admin hold stops the keeper's proposal but not the admin's", async () => {
    const { w, id } = await setup();
    await w.suspend(id, HOLD_KIND.admin, w.admin);
    w.warpToResolve(id);
    await w.expectErr("MarketHeld", () => w.propose(id, 0));
    await w.propose(id, 0, { proposer: w.admin });
    expect(w.proposal(id, 0).proposer.toBase58()).toBe(w.admin.publicKey.toBase58());
    w.h.warp(2 * HOUR);
    const adminBefore = lamports(w, w.admin);
    await w.finalize(id, w.keeper);
    const rent = BigInt(w.h.svm.minimumBalanceForRentExemption(256n));
    expect(
      lamports(w, w.admin) - adminBefore,
      "the proposal rent returns to the admin who paid it",
    ).toBe(rent);
  });
});

describe("finalize after the window (AC-16)", () => {
  it("cannot finalize early; at the window end anyone finalizes, the bond returns, the proposal closes", async () => {
    const { w, id, yes, no } = await setup();
    w.warpToResolve(id);
    await w.propose(id, 0);
    const end = Number(big(w.proposal(id, 0).challengeEndsAt));
    w.h.setClock(end - 1);
    await w.expectErr("ChallengeOpen", () => w.finalize(id));
    w.h.setClock(end);
    const st = settleWinner(
      w.pot(id),
      w.q(id)[0]!,
      10n * USD,
      big(w.market(id).seedCost),
      big(w.market(id).costBasisTotal),
    );
    const reserveBefore = w.reserve();
    const keeperBefore = lamports(w, w.keeper);
    const stranger = Keypair.generate();
    w.h.airdrop(stranger.publicKey, 5);
    const logs = await w.finalize(id, stranger);
    const fin = only<{ outcome: number; bondReturned: N }>(logs, "ProposalFinalized");
    expect(fin.outcome).toBe(0);
    expect(big(fin.bondReturned)).toBe(BOND);
    const resolved = only<{ path: number; winningOutcome: number }>(logs, "MarketResolved");
    expect([resolved.path, resolved.winningOutcome]).toEqual([1, 0]);
    expect(w.reserve() - reserveBefore).toBe(BOND + st.seedDue);
    expect(w.escrow(id)).toBe(0n);
    expect(w.h.exists(proposalPda(marketPda(id), 0))).toBe(false);
    expect(lamports(w, w.keeper) > keeperBefore, "the proposal rent returns to the proposer").toBe(
      true,
    );
    const m = w.market(id);
    expect([m.status, m.proposalLive, m.winningOutcome]).toEqual([
      MARKET_STATUS.RESOLVED,
      false,
      0,
    ]);
    expect(big(m.seedDue)).toBe(st.seedDue);
    w.checkInvariants("after finalize");
    await w.claim(yes, id);
    await w.claim(no, id);
    await w.close(id);
    expect(w.h.exists(bondEscrowPda(marketPda(id))), "close closes the escrow").toBe(false);
    expect(big(w.config().totalBooked)).toBe(0n);
  });
});

describe("dispute_proposal (AC-14)", () => {
  it("only a holder with 1 tUSDC at stake disputes, from the main wallet, once, inside the window", async () => {
    const { w, id, no } = await setup();
    w.warpToResolve(id);
    await w.propose(id, 0);

    const outsider = w.user();
    await w.expectErr("AccountNotInitialized", () => w.dispute(outsider, id));

    // A session key holds no position of its own: it cannot dispute for the owner.
    const session = Keypair.generate();
    w.h.airdrop(session.publicKey, 5);
    await w.expectErr("AccountNotInitialized", () => w.dispute(no, id, undefined, session));

    const end = Number(big(w.proposal(id, 0).challengeEndsAt));
    w.h.setClock(end - 1);
    const before = w.h.tokenBalance(no.usdc);
    const ev = only<{ bond: N; disputer: { toBase58(): string } }>(
      await w.dispute(no, id),
      "ProposalDisputed",
    );
    expect(big(ev.bond)).toBe(BOND);
    expect(before - w.h.tokenBalance(no.usdc)).toBe(BOND);
    expect(w.escrow(id)).toBe(2n * BOND);
    expect(w.proposal(id, 0).status).toBe(PROPOSAL_STATUS.disputed);
    await w.expectErr("ProposalState", () => w.dispute(no, id));
    await w.expectErr("ProposalState", () => w.finalize(id));
    w.checkInvariants("after dispute");
  });

  it("rejects a dispute at the window end and a stake below 1 tUSDC", async () => {
    const w = await World.create();
    const id = await w.open({ optimistic: true });
    const tiny = w.user();
    const holder = w.user();
    await w.buy(tiny, id, 1, USD); // net 0.985 < 1 tUSDC
    await w.buy(holder, id, 1, 2n * USD);
    w.warpToResolve(id);
    await w.propose(id, 0);
    await w.expectErr("DisputeStakeTooLow", () => w.dispute(tiny, id));
    w.h.setClock(Number(big(w.proposal(id, 0).challengeEndsAt)));
    await w.expectErr("ChallengeClosed", () => w.dispute(holder, id));
  });
});

describe("decide_dispute (AC-17)", () => {
  async function disputed() {
    const s = await setup();
    s.w.warpToResolve(s.id);
    await s.w.propose(s.id, 0);
    await s.w.dispute(s.no, s.id);
    return s;
  }

  it("upheld: the proposal stands, both bonds land in the reserve", async () => {
    const { w, id, no } = await disputed();
    const stranger = w.user();
    await w.expectErr("NotAuthorized", () =>
      w.decide(id, DECISION.upheld, 255, no.usdc, stranger.keypair),
    );
    const reserveBefore = w.reserve();
    const st = settleWinner(
      w.pot(id),
      w.q(id)[0]!,
      10n * USD,
      big(w.market(id).seedCost),
      big(w.market(id).costBasisTotal),
    );
    const ev = only<DecidedData>(
      await w.decide(id, DECISION.upheld, 255, no.usdc),
      "DisputeDecided",
    );
    expect([ev.decision, ev.outcome, big(ev.toDisputer), big(ev.toReserve)]).toEqual([
      DECISION.upheld,
      0,
      0n,
      2n * BOND,
    ]);
    expect(w.reserve() - reserveBefore).toBe(2n * BOND + st.seedDue);
    expect(w.market(id).winningOutcome).toBe(0);
    expect(w.escrow(id)).toBe(0n);
    w.checkInvariants("after upheld");
  });

  it("overturned: the admin's outcome is final, the disputer gets its bond plus half the proposer's", async () => {
    const { w, id, no } = await disputed();
    await w.expectErr("InvalidOutcome", () => w.decide(id, DECISION.overturned, 0, no.usdc)); // same as proposed
    await w.expectErr("InvalidOutcome", () => w.decide(id, DECISION.overturned, 2, no.usdc));
    const { toRight: toDisputer, toReserve } = splitBonds(BOND, BOND);
    const before = { no: w.h.tokenBalance(no.usdc), reserve: w.reserve() };
    const st = settleWinner(
      w.pot(id),
      w.q(id)[1]!,
      10n * USD,
      big(w.market(id).seedCost),
      big(w.market(id).costBasisTotal),
    );
    const logs = await w.decide(id, DECISION.overturned, 1, no.usdc);
    const ev = only<DecidedData>(logs, "DisputeDecided");
    expect([ev.outcome, big(ev.toDisputer), big(ev.toReserve)]).toEqual([1, toDisputer, toReserve]);
    expect(toDisputer).toBe(15n * USD);
    expect(w.h.tokenBalance(no.usdc) - before.no).toBe(15n * USD);
    expect(w.reserve() - before.reserve).toBe(5n * USD + st.seedDue);
    expect(only<{ path: number }>(logs, "MarketResolved").path).toBe(2);
    expect(w.market(id).winningOutcome).toBe(1);
    w.checkInvariants("after overturned");
  });

  it("rejected before trading close: trading resumes and a later round proposes again", async () => {
    const { w, id, no, yes } = await setup();
    await w.propose(id, 0, { isEarly: true });
    await w.dispute(no, id);
    const before = w.h.tokenBalance(no.usdc);
    const ev = only<DecidedData>(
      await w.decide(id, DECISION.rejected, 255, no.usdc),
      "DisputeDecided",
    );
    expect([ev.outcome, big(ev.toDisputer), big(ev.toReserve)]).toEqual([255, 15n * USD, 5n * USD]);
    expect(w.h.tokenBalance(no.usdc) - before).toBe(15n * USD);
    const m = w.market(id);
    expect([m.status, m.holdKind, m.proposalLive, m.proposalRound]).toEqual([
      MARKET_STATUS.OPEN,
      HOLD_KIND.none,
      false,
      1,
    ]);
    await w.buy(yes, id, 0, USD); // trading resumed
    w.warpToResolve(id);
    const again = only<ProposalCreatedData>(await w.propose(id, 1), "ProposalCreated");
    expect(again.round).toBe(1);
    w.h.warp(2 * HOUR);
    await w.finalize(id);
    expect(w.market(id).winningOutcome).toBe(1);
    w.checkInvariants("after second round");
  });

  it("rejected after trading close: the market waits closed for a new round", async () => {
    const { w, id, no } = await setup();
    await w.propose(id, 0, { isEarly: true });
    await w.dispute(no, id);
    w.warpToClose(id);
    await w.decide(id, DECISION.rejected, 255, no.usdc);
    expect(w.market(id).status).toBe(MARKET_STATUS.CLOSED);
  });

  it("void on a disputed proposal returns both bonds and voids with reason 3", async () => {
    const { w, id, no } = await disputed();
    const before = { no: w.h.tokenBalance(no.usdc), reserve: w.reserve() };
    const st = settleVoid(
      w.pot(id),
      10n * USD,
      big(w.market(id).seedCost),
      big(w.market(id).costBasisTotal),
    );
    const logs = await w.decide(id, DECISION.void, 255, no.usdc);
    const ev = only<DecidedData>(logs, "DisputeDecided");
    expect([big(ev.toDisputer), big(ev.toReserve)]).toEqual([BOND, BOND]);
    expect(w.h.tokenBalance(no.usdc) - before.no).toBe(BOND);
    expect(w.reserve() - before.reserve).toBe(BOND + st.seedDue);
    expect(only<{ reason: number }>(logs, "MarketVoided").reason).toBe(VOID_REASON.admin);
    w.checkInvariants("after void decision");
  });

  it("the admin takedown of an undisputed proposal is decide(void); other decisions need a dispute", async () => {
    const { w, id } = await setup();
    w.warpToResolve(id);
    await w.propose(id, 0);
    await w.expectErr("ProposalState", () => w.decide(id, DECISION.upheld));
    await w.expectErr("ProposalState", () => w.decide(id, DECISION.rejected));
    await w.expectErr("InvalidDecision", () => w.decide(id, 9));
    const reserveBefore = w.reserve();
    const st = settleVoid(
      w.pot(id),
      10n * USD,
      big(w.market(id).seedCost),
      big(w.market(id).costBasisTotal),
    );
    const ev = only<DecidedData>(await w.decide(id, DECISION.void), "DisputeDecided");
    expect([big(ev.toDisputer), big(ev.toReserve)]).toEqual([0n, BOND]);
    expect(w.reserve() - reserveBefore).toBe(BOND + st.seedDue);
    expect(w.market(id).voidReason).toBe(VOID_REASON.admin);
  });

  it("a disputer owed a bond must be paid to their own account", async () => {
    const { w, id, yes } = await disputed();
    await w.expectErr("NotAuthorized", () => w.decide(id, DECISION.overturned, 1, null));
    await w.expectErr("NotAuthorized", () => w.decide(id, DECISION.overturned, 1, yes.usdc));
  });
});

describe("expiry and the void guard (AC-18, AC-19)", () => {
  it("a dispute left undecided voids with reason 7 after the timeout; nothing voids it while live", async () => {
    const w = await World.create();
    const id = await w.open({ optimistic: true });
    const [yes, no] = [w.user(), w.user()];
    await w.buy(yes, id, 0, 30n * USD);
    await w.buy(no, id, 1, 20n * USD);
    w.warpToResolve(id);
    await w.propose(id, 0);
    await w.dispute(no, id);
    const disputedAt = Number(big(w.proposal(id, 0).disputedAt));

    // The void guard: neither the keeper, the admin nor force_void can void a live proposal.
    await w.expectErr("ProposalLive", () => w.void(id, VOID_REASON.nonResolvable));
    await w.expectErr("ProposalLive", () => w.void(id, VOID_REASON.admin, w.admin));
    w.h.setClock(Number(big(w.market(id).resolveAt)) + 7 * 24 * HOUR);
    await w.expectErr("ProposalLive", () => w.forceVoid(id));

    w.h.setClock(disputedAt + 72 * HOUR - 1);
    await w.expectErr("DisputeNotExpired", () => w.expire(id, no.usdc));
    w.h.setClock(disputedAt + 72 * HOUR);
    const before = { no: w.h.tokenBalance(no.usdc), reserve: w.reserve() };
    const st = settleVoid(
      w.pot(id),
      10n * USD,
      big(w.market(id).seedCost),
      big(w.market(id).costBasisTotal),
    );
    const logs = await w.expire(id, no.usdc);
    const ev = only<{ toDisputer: N; toReserve: N }>(logs, "DisputeExpired");
    expect([big(ev.toDisputer), big(ev.toReserve)]).toEqual([BOND, BOND]);
    expect(only<{ reason: number }>(logs, "MarketVoided").reason).toBe(VOID_REASON.disputeTimeout);
    expect(w.h.tokenBalance(no.usdc) - before.no).toBe(BOND);
    expect(w.reserve() - before.reserve).toBe(BOND + st.seedDue);
    expect(w.market(id).proposalLive).toBe(false);
    w.checkInvariants("after expiry");
    await w.claim(yes, id);
    await w.claim(no, id);
    await w.close(id);
    expect(big(w.config().totalBooked)).toBe(0n);
  });

  it("expire needs a dispute; a short devnet window and timeout work through update_config", async () => {
    const w = await World.create();
    await w.updateConfig((c) => {
      c.challengeWindowSecs = 120;
      c.disputeTimeoutSecs = 300;
    });
    const id = await w.open({ optimistic: true });
    const no = w.user();
    await w.buy(no, id, 1, 20n * USD);
    w.warpToResolve(id);
    const ev = only<ProposalCreatedData>(await w.propose(id, 0), "ProposalCreated");
    expect(big(ev.challengeEndsAt) - big(ev.proposedAt)).toBe(120n);
    await w.expectErr("ProposalState", () => w.expire(id, no.usdc));
    await w.dispute(no, id);
    w.h.warp(300);
    await w.expire(id, no.usdc);
    expect(w.market(id).status).toBe(MARKET_STATUS.VOID);
  });
});
