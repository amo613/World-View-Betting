// Spec 0018 AC-2 property test against the compiled market.so: thousands of random
// buys and sells over many pools at once (2..8 outcomes, with and without a
// creator, direct and optimistic), random halts and early proposals, then every
// resolution path (resolve, keeper void, force void, finalize, the four decisions,
// expiry), every claim and every close. After each instruction the invariants are
// checked exactly; every trade and claim must equal pool.ts to the base unit; at
// the end every token is accounted for.
import { Keypair, type PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import {
  MIN_TRADE,
  PAYOUT_WINNERS,
  buyShares,
  claimAmount,
  sellGross,
  settleVoid,
  settleWinner,
  totalFee,
  type Settlement,
} from "../../packages/domain/src/pricing/pool";
import {
  DECISION,
  DISPUTE_MIN_STAKE,
  HOLD_KIND,
  MARKET_STATUS,
  VOID_REASON,
} from "../../packages/domain/src/program/client";
import { big } from "./harness";
import { HOUR, USD, World, only, type N, type User } from "./world";

class Rng {
  constructor(private s: bigint) {}
  next(): number {
    let x = this.s;
    x ^= x >> 12n;
    x ^= (x << 25n) & 0xffff_ffff_ffff_ffffn;
    x ^= x >> 27n;
    this.s = x;
    return Number(((x * 0x2545_f491_4f6c_dd1dn) & 0xffff_ffff_ffff_ffffn) >> 11n) / 2 ** 53;
  }
  int(n: number): number {
    return Math.floor(this.next() * n);
  }
  pick<T>(xs: T[]): T {
    return xs[this.int(xs.length)]!;
  }
  /** A trade size spread over five orders of magnitude. */
  amount(): bigint {
    const scale = this.pick([10_000n, 1_000_000n, 25n * USD, 400n * USD, 3_000n * USD]);
    return MIN_TRADE + BigInt(Math.floor(this.next() * Number(scale)));
  }
}

interface Live {
  id: bigint;
  n: number;
  optimistic: boolean;
  creator: { keypair: Keypair; usdc: PublicKey } | null;
  holders: Set<number>;
  /** Set when the pool was already finalized during trading (an early takedown). */
  settled?: { expected: Settlement; pot: bigint; winner: null };
}

describe("random sequences keep every pool solvent and every claim exact (AC-2)", () => {
  it(
    "runs thousands of trades, all resolution paths and all claims",
    { timeout: 600_000 },
    async () => {
      const rng = new Rng(0x0018_0002_c0ffeen);
      const w = await World.create(undefined, 50_000n * USD);
      await w.updateConfig((c) => {
        c.challengeWindowSecs = 120;
        c.disputeTimeoutSecs = 300;
        c.reserveTarget = 50_100n * USD; // the fee share refills the reserve for a while, then the treasury
      });
      const users: User[] = Array.from({ length: 7 }, () => w.h.user(2_000_000));
      for (const u of users) w.h.airdrop(u.keypair.publicKey, 100);
      const creatorOwner = users[6]!; // also trades: its own trades are self trades
      const tokenAccounts = [...users.map((u) => u.usdc), w.adminUsdc, w.treasury];
      const tokens = () =>
        tokenAccounts.reduce((s, a) => s + w.h.tokenBalance(a), 0n) + w.reserve() + w.collateral();
      const initialTokens = tokens();
      let trades = 0;
      let claims = 0;
      const paths = new Map<string, number>();
      const count = (k: string) => paths.set(k, (paths.get(k) ?? 0) + 1);

      const creatorAcc = (m: Live, buyer: number) =>
        m.creator && users[buyer] !== creatorOwner ? m.creator.usdc : null;

      const buy = async (m: Live) => {
        const k = rng.int(users.length);
        const u = users[k]!;
        const outcome = rng.int(m.n);
        const amount = rng.amount();
        const net = amount - totalFee(amount, 150);
        const x = buyShares(w.q(m.id), outcome, net);
        if (x === 0n) return;
        const ev = only<{ shares: N }>(
          await w.buy(u, m.id, outcome, amount, { creatorUsdc: creatorAcc(m, k) }),
          "Traded",
        );
        expect(big(ev.shares), "buy equals pool.ts").toBe(x);
        m.holders.add(k);
        trades++;
      };

      const sell = async (m: Live) => {
        const holders = [...m.holders];
        if (holders.length === 0) return;
        const k = rng.pick(holders);
        const u = users[k]!;
        const pos = w.position(u, m.id);
        const held = pos.shares.slice(0, m.n).map(big);
        const outcomes = held.flatMap((s, i) => (s > 0n ? [i] : []));
        if (outcomes.length === 0) return;
        const i = rng.pick(outcomes);
        const shares =
          rng.next() < 0.3 ? held[i]! : 1n + BigInt(Math.floor(rng.next() * Number(held[i]!)));
        const gross = sellGross(w.q(m.id), i, shares);
        if (gross < MIN_TRADE) {
          await w.expectErr("TradeTooSmall", () =>
            w.sell(u, m.id, i, shares, { creatorUsdc: creatorAcc(m, k) }),
          );
          return;
        }
        const ev = only<{ amount: N }>(
          await w.sell(u, m.id, i, shares, { creatorUsdc: creatorAcc(m, k) }),
          "Traded",
        );
        expect(big(ev.amount), "sell equals pool.ts").toBe(gross);
        trades++;
      };

      /** A holder able to dispute (1 tUSDC of remaining cost basis), if any. */
      const disputer = (m: Live): User | null => {
        for (const k of m.holders) {
          const p = w.position(users[k]!, m.id);
          const stake = p.costBasis.slice(0, m.n).reduce((s, c) => s + big(c), 0n);
          if (stake >= DISPUTE_MIN_STAKE) return users[k]!;
        }
        return null;
      };

      for (let batch = 0; batch < 18; batch++) {
        const live: Live[] = [];
        for (let j = 0; j < 5; j++) {
          const n = 2 + rng.int(7);
          const optimistic = rng.next() < 0.5;
          const withCreator = rng.next() < 0.4;
          const creator = withCreator
            ? { keypair: creatorOwner.keypair, usdc: creatorOwner.usdc }
            : null;
          const id = await w.open({
            outcomeCount: n,
            optimistic,
            creator: creator?.keypair.publicKey,
            closesIn: 2 * HOUR,
            seedShares: rng.next() < 0.2 ? 25n * USD : 0n,
          });
          live.push({ id, n, optimistic, creator, holders: new Set() });
          w.checkInvariants(`open ${id}`);
        }

        // Trading phase: interleaved across the live pools.
        for (let step = 0; step < 150; step++) {
          const m = rng.pick(live);
          const mk = w.market(m.id);
          if (mk.status === MARKET_STATUS.RESOLVED || mk.status === MARKET_STATUS.VOID) continue;
          const r = rng.next();
          if (mk.status === MARKET_STATUS.SUSPENDED && !mk.proposalLive) {
            await w.unsuspend(m.id);
            count("unsuspend");
          } else if (mk.status !== MARKET_STATUS.OPEN) {
            continue;
          } else if (r < 0.72) {
            await buy(m);
          } else if (r < 0.95) {
            await sell(m);
          } else if (r < 0.975) {
            // The keeper may only halt early; an admin hold needs the admin.
            if (rng.next() < 0.5)
              await w.suspend(m.id, HOLD_KIND.earlyHalt, rng.next() < 0.5 ? w.keeper : w.admin);
            else await w.suspend(m.id, HOLD_KIND.admin, w.admin);
            count("halt");
          } else if (m.optimistic) {
            // An early proposal halts trading; a disputed one may be rejected and trading resumes.
            await w.propose(m.id, rng.int(m.n), { isEarly: true });
            const d = disputer(m);
            if (d) {
              await w.dispute(d, m.id);
              await w.decide(m.id, DECISION.rejected, 255, d.usdc);
              count("early rejected");
            } else {
              const before = w.market(m.id);
              const pot = w.pot(m.id);
              const expected = settleVoid(
                pot,
                big(before.seedShares),
                big(before.seedCost),
                big(before.costBasisTotal),
              );
              await w.decide(m.id, DECISION.void);
              m.settled = { expected, pot, winner: null };
              count("early takedown");
            }
          }
          w.checkInvariants(`batch ${batch} step ${step}`);
        }

        // Finalization: every pool through a random path.
        const lastResolve = Math.max(...live.map((m) => Number(big(w.market(m.id).resolveAt))));
        if (w.h.now() < lastResolve) w.h.setClock(lastResolve);
        for (const m of live) {
          const mk = w.market(m.id);
          const pot = m.settled?.pot ?? w.pot(m.id);
          const q = w.q(m.id);
          const T = big(mk.costBasisTotal);
          const s = big(mk.seedShares);
          const c0 = big(mk.seedCost);
          let winner: number | null = rng.int(m.n);
          const r = rng.next();
          if (mk.holdKind === HOLD_KIND.admin && !m.settled) {
            await w.unsuspend(m.id);
          }
          if (m.settled) {
            winner = null;
          } else if (!m.optimistic) {
            if (r < 0.7) {
              await w.resolve(m.id, winner);
              count("resolve");
            } else if (r < 0.9) {
              winner = null;
              await w.void(
                m.id,
                rng.pick([
                  VOID_REASON.nonResolvable,
                  VOID_REASON.ambiguous,
                  VOID_REASON.feedGap,
                  VOID_REASON.eventCancelled,
                ]),
              );
              count("keeper void");
            } else {
              winner = null;
              w.h.setClock(Number(big(mk.resolveAt)) + 7 * 24 * HOUR);
              await w.forceVoid(m.id);
              count("force void");
            }
          } else {
            await w.propose(m.id, winner);
            const d = disputer(m);
            if (!d || r < 0.4) {
              w.h.warp(120);
              await w.finalize(m.id);
              count("finalize");
            } else {
              await w.dispute(d, m.id);
              const pick = rng.next();
              if (pick < 0.3) {
                await w.decide(m.id, DECISION.upheld, 255, d.usdc);
                count("upheld");
              } else if (pick < 0.55) {
                winner = (winner + 1 + rng.int(m.n - 1)) % m.n;
                await w.decide(m.id, DECISION.overturned, winner, d.usdc);
                count("overturned");
              } else if (pick < 0.8) {
                winner = null;
                await w.decide(m.id, DECISION.void, 255, d.usdc);
                count("decided void");
              } else {
                winner = null;
                w.h.warp(300);
                await w.expire(m.id, d.usdc);
                count("expired");
              }
            }
          }
          const expected =
            m.settled?.expected ??
            (winner === null ? settleVoid(pot, s, c0, T) : settleWinner(pot, q[winner]!, s, c0, T));
          const after = w.market(m.id);
          expect(big(after.seedDue), `seed due ${m.id}`).toBe(expected.seedDue);
          expect(big(after.refundPot)).toBe(expected.refundPot);
          expect(big(after.winPot)).toBe(expected.winPot);
          expect(expected.seedDue <= c0 || T === 0n, "the seed never gets more than C0").toBe(true);
          if (winner === null && T > 0n)
            expect(expected.seedDue >= s, "a void leaves the seed at least s").toBe(true);
          w.checkInvariants(`finalized ${m.id}`);

          // Claims in random order, each exact.
          const holders = [...m.holders].sort(() => rng.next() - 0.5);
          let paid = 0n;
          for (const k of holders) {
            const u = users[k]!;
            const p = w.position(u, m.id);
            const cb = p.costBasis.slice(0, m.n).reduce((acc, c) => acc + big(c), 0n);
            const winning = winner === null ? 0n : big(p.shares[winner]!);
            const due = claimAmount(expected, winning, cb);
            if (expected.payoutMode === PAYOUT_WINNERS && winning > 0n) {
              expect(due >= winning, "a winner gets at least 1 per share").toBe(true);
            }
            const before = w.h.tokenBalance(u.usdc);
            await w.claim(u, m.id);
            expect(w.h.tokenBalance(u.usdc) - before, `claim ${m.id}/${k}`).toBe(due);
            paid += due;
            claims++;
            w.checkInvariants(`claim ${m.id}/${k}`);
          }
          expect(
            pot - expected.seedDue - paid <= BigInt(holders.length) + 2n,
            "only rounding dust stays",
          ).toBe(true);
          await w.close(m.id);
          w.checkInvariants(`closed ${m.id}`);
        }
      }

      expect(big(w.config().totalBooked)).toBe(0n);
      expect(w.collateral()).toBe(0n);
      expect(tokens(), "every token is accounted for").toBe(initialTokens);
      expect(trades > 2_000, `trades ${trades}`).toBe(true);
      for (const p of [
        "resolve",
        "keeper void",
        "force void",
        "finalize",
        "upheld",
        "overturned",
        "decided void",
        "expired",
        "early rejected",
        "halt",
        "unsuspend",
      ]) {
        expect(paths.get(p) ?? 0, `path "${p}" exercised`).toBeGreaterThan(0);
      }
      console.log(
        `property run: ${trades} trades, ${claims} claims, paths ${JSON.stringify(Object.fromEntries(paths))}`,
      );
    },
  );
});
