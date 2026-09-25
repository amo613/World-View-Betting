// Spec 0018 AC-6 against the compiled market.so: every halt path rejects buy and
// sell, the keeper can only halt, only the admin reopens, an early halt still
// resolves at resolve_at, and only an admin hold stops the keeper's resolution.
import { describe, expect, it } from "vitest";
import { HOLD_KIND, MARKET_STATUS, VOID_REASON } from "../../packages/domain/src/program/client";
import { big } from "./harness";
import { USD, World, only, type User } from "./world";

interface StatusData {
  status: number;
  holdKind: number;
}

/** A market with one holder on each side, ready to be halted. */
async function setup(o: { optimistic?: boolean } = {}): Promise<{ w: World; id: bigint; u: User }> {
  const w = await World.create();
  const id = await w.open({ optimistic: o.optimistic });
  const u = w.user();
  await w.buy(u, id, 0, 20n * USD);
  await w.buy(u, id, 1, 20n * USD);
  return { w, id, u };
}

async function expectNoTrading(w: World, id: bigint, u: User): Promise<void> {
  await w.expectErr("NotTradable", () => w.buy(u, id, 0, USD));
  await w.expectErr("NotTradable", () => w.sell(u, id, 1, USD));
}

describe("trading halts (AC-6)", () => {
  it("early halt by the keeper: trading stops, the keeper cannot reopen, the market still resolves", async () => {
    const { w, id, u } = await setup();
    const ev = only<StatusData>(await w.suspend(id, HOLD_KIND.earlyHalt), "MarketStatusChanged");
    expect([ev.status, ev.holdKind]).toEqual([MARKET_STATUS.SUSPENDED, HOLD_KIND.earlyHalt]);
    await expectNoTrading(w, id, u);
    await w.expectErr("NotAuthorized", () => w.unsuspend(id, w.keeper));
    await w.expectErr("NotAuthorized", () => w.suspend(id, HOLD_KIND.admin, w.keeper));
    await w.expectErr("NotTradable", () => w.suspend(id, HOLD_KIND.earlyHalt)); // already halted
    w.warpToResolve(id);
    await w.resolve(id, 0);
    expect(w.market(id).status).toBe(MARKET_STATUS.RESOLVED);
    w.checkInvariants("early halt resolved");
  });

  it("admin hold: trading stops and the keeper can neither resolve nor void until the admin acts", async () => {
    const { w, id, u } = await setup();
    await w.suspend(id, HOLD_KIND.admin, w.admin);
    expect(w.market(id).holdKind).toBe(HOLD_KIND.admin);
    await expectNoTrading(w, id, u);
    w.warpToResolve(id);
    await w.expectErr("MarketHeld", () => w.resolve(id, 0));
    await w.expectErr("MarketHeld", () => w.void(id, VOID_REASON.nonResolvable));
    // The admin reopens after trading close: the market is Closed, and the keeper resolves.
    const ev = only<StatusData>(await w.unsuspend(id), "MarketStatusChanged");
    expect([ev.status, ev.holdKind]).toEqual([MARKET_STATUS.CLOSED, HOLD_KIND.none]);
    await expectNoTrading(w, id, u);
    await w.resolve(id, 1);
    expect(w.market(id).winningOutcome).toBe(1);
  });

  it("an admin hold can take over an early halt; the admin can void a held market", async () => {
    const { w, id, u } = await setup();
    await w.suspend(id, HOLD_KIND.earlyHalt);
    await w.suspend(id, HOLD_KIND.admin, w.admin);
    expect(w.market(id).holdKind).toBe(HOLD_KIND.admin);
    await w.void(id, VOID_REASON.admin, w.admin);
    expect(w.market(id).status).toBe(MARKET_STATUS.VOID);
    await w.expectErr("MarketFinalized", () => w.suspend(id, HOLD_KIND.admin, w.admin));
    await w.claim(u, id);
    await w.close(id);
  });

  it("the admin reopens before trading close and trading resumes", async () => {
    const { w, id, u } = await setup();
    await w.suspend(id, HOLD_KIND.earlyHalt);
    await expectNoTrading(w, id, u);
    const ev = only<StatusData>(await w.unsuspend(id), "MarketStatusChanged");
    expect([ev.status, ev.holdKind]).toEqual([MARKET_STATUS.OPEN, HOLD_KIND.none]);
    await w.expectErr("InvalidParam", () => w.unsuspend(id)); // not halted any more
    await w.buy(u, id, 0, USD);
    await w.sell(u, id, 0, USD / 2n);
    w.checkInvariants("reopened");
  });

  it("trading closes at trading_closes_at to the second", async () => {
    const { w, id, u } = await setup();
    w.h.setClock(Number(big(w.market(id).tradingClosesAt)) - 1);
    await w.buy(u, id, 0, USD);
    w.warpToClose(id);
    await expectNoTrading(w, id, u);
  });

  it("a paused config stops trading everywhere", async () => {
    const { w, id, u } = await setup();
    await w.updateConfig((c) => (c.paused = true));
    await w.expectErr("Paused", () => w.buy(u, id, 0, USD));
    await w.expectErr("Paused", () => w.sell(u, id, 0, USD));
    await w.updateConfig((c) => (c.paused = false));
    await w.buy(u, id, 0, USD);
  });

  it("an early proposal halts trading in the same instruction and nobody reopens it while it is live", async () => {
    const { w, id, u } = await setup({ optimistic: true });
    const logs = await w.propose(id, 0, { isEarly: true });
    const ev = only<StatusData>(logs, "MarketStatusChanged");
    expect([ev.status, ev.holdKind]).toEqual([MARKET_STATUS.SUSPENDED, HOLD_KIND.earlyHalt]);
    await expectNoTrading(w, id, u);
    await w.expectErr("NotAuthorized", () => w.unsuspend(id, w.keeper));
    await w.expectErr("ProposalLive", () => w.unsuspend(id));
    w.checkInvariants("early proposal");
  });
});
