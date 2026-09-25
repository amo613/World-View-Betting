//! Parimutuel pool money math (spec 0018): Pennock's dynamic parimutuel market in the
//! share ratio form `C(q) = sqrt(sum q_i^2)`, plus the fee split, the settlement of a
//! resolved or voided pool, the claim amounts, and the optimistic resolution bonds
//! (spec 0017). Integer only, every rounding favors the pool. This one file is the
//! Rust source of truth: the on chain program and the engine both depend on it, and
//! `packages/domain/src/pricing/pool.ts` mirrors it against `tests/vectors/pool.json`.
//! No dependencies and no allocation, so it compiles for the SBF target unchanged.
#![cfg_attr(not(test), no_std)]

/// Outcomes per market (spec 0018 AC-9).
pub const MAX_OUTCOMES: usize = 8;
/// Largest share count per outcome, in tUSDC base units (1e9 tUSDC). Keeps
/// `sum q_i^2` far inside `u128` (8 * 1e30).
pub const MAX_Q: u64 = 1_000_000_000_000_000;
/// Smallest buy (gross) and smallest sell gross: 0.01 tUSDC (spec 0018 AC-11).
pub const MIN_TRADE: u64 = 10_000;
pub const BPS: u128 = 10_000;

/// Settlement modes stored on the market at finalization.
pub const PAYOUT_WINNERS: u8 = 1;
pub const PAYOUT_REFUNDS: u8 = 2;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PoolError {
    /// Outcome index outside the market.
    BadOutcome,
    /// A share count or an amount above `MAX_Q`.
    TooLarge,
    /// Selling more shares than the outcome has.
    InsufficientShares,
    /// Arithmetic that cannot happen within the bounds (defensive).
    Overflow,
}

/// Floor square root (Newton from above, no multiplication, so no overflow).
pub fn isqrt(n: u128) -> u128 {
    if n < 2 {
        return n;
    }
    let shift = (128 - n.leading_zeros()).div_ceil(2);
    let mut x: u128 = 1u128 << shift;
    loop {
        let y = (x + n / x) >> 1;
        if y >= x {
            return x;
        }
        x = y;
    }
}

/// `sum q_i^2`, rejecting any count above `MAX_Q`.
pub fn sum_sq(q: &[u64]) -> Result<u128, PoolError> {
    let mut s: u128 = 0;
    for &v in q {
        if v > MAX_Q {
            return Err(PoolError::TooLarge);
        }
        s = s
            .checked_add(v as u128 * v as u128)
            .ok_or(PoolError::Overflow)?;
    }
    Ok(s)
}

/// `floor(C(q))`, the pool value rounded down.
pub fn floor_c(q: &[u64]) -> Result<u64, PoolError> {
    Ok(isqrt(sum_sq(q)?) as u64)
}

/// `ceil(C(q))`, the pool value rounded up (0 for an empty pool).
pub fn ceil_c(q: &[u64]) -> Result<u64, PoolError> {
    let s = sum_sq(q)?;
    if s == 0 {
        return Ok(0);
    }
    Ok((isqrt(s - 1) + 1) as u64)
}

/// Shares a buy of outcome `i` with net money `m` receives (spec 0018 AC-1):
/// `isqrt((floor_C(q) + m)^2 - sum_{j != i} q_j^2) - q_i`, floored, so the pool's
/// booked money always covers `C(q')`. Returns 0 when `m` is too small to buy a unit.
pub fn buy_shares(q: &[u64], i: usize, m: u64) -> Result<u64, PoolError> {
    if i >= q.len() {
        return Err(PoolError::BadOutcome);
    }
    if m > MAX_Q {
        return Err(PoolError::TooLarge);
    }
    let total = sum_sq(q)?;
    let qi = q[i] as u128;
    let rest = total - qi * qi;
    let target = isqrt(total) + m as u128;
    let t2 = target.checked_mul(target).ok_or(PoolError::Overflow)?;
    if t2 <= rest {
        return Ok(0);
    }
    let root = isqrt(t2 - rest);
    if root <= qi {
        return Ok(0);
    }
    let x = root - qi;
    if qi + x > MAX_Q as u128 {
        return Err(PoolError::TooLarge);
    }
    Ok(x as u64)
}

/// Gross money a sale of `x` shares of outcome `i` returns (spec 0018 AC-1):
/// `max(0, floor_C(q) - ceil_C(q - x e_i))`. Never negative, never more than the
/// pool's value change, so the pool stays solvent.
pub fn sell_gross(q: &[u64], i: usize, x: u64) -> Result<u64, PoolError> {
    if i >= q.len() {
        return Err(PoolError::BadOutcome);
    }
    if x > q[i] {
        return Err(PoolError::InsufficientShares);
    }
    let before = floor_c(q)?;
    let mut buf = [0u64; MAX_OUTCOMES];
    let n = q.len();
    if n > MAX_OUTCOMES {
        return Err(PoolError::BadOutcome);
    }
    buf[..n].copy_from_slice(q);
    buf[i] -= x;
    let after = ceil_c(&buf[..n])?;
    Ok(before.saturating_sub(after))
}

/// Chance of each outcome in basis points, `floor(q_i^2 * 10000 / sum q^2)`
/// (spec 0018 AC-5). Writes `q.len()` entries into `out`.
pub fn chance_bps(q: &[u64], out: &mut [u16]) -> Result<(), PoolError> {
    let total = sum_sq(q)?;
    for (k, &v) in q.iter().enumerate() {
        out[k] = if total == 0 {
            0
        } else {
            ((v as u128 * v as u128 * BPS) / total) as u16
        };
    }
    Ok(())
}

/// Trading fee on a gross amount, floored (unchanged from spec 0011).
pub fn total_fee(gross: u64, fee_bps: u16) -> u64 {
    ((gross as u128 * fee_bps as u128) / BPS) as u64
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FeeSplit {
    pub platform: u64,
    pub pool: u64,
    pub creator: u64,
}

/// Split a fee (spec 0018 AC-4): the pool and creator parts are floored, the platform
/// takes the remainder, and the creator's part folds into the platform when the
/// creator is not eligible (no creator, or a self trade).
pub fn split_fee(fee: u64, pool_bps: u16, creator_bps: u16, creator_eligible: bool) -> FeeSplit {
    let pool = ((fee as u128 * pool_bps as u128) / BPS) as u64;
    let creator = if creator_eligible {
        ((fee as u128 * creator_bps as u128) / BPS) as u64
    } else {
        0
    };
    FeeSplit {
        platform: fee - pool - creator,
        pool,
        creator,
    }
}

/// Where the platform's fee part goes (spec 0018 AC-3): into the seed reserve until
/// it reaches its target, the rest to the treasury. Returns `(to_reserve, to_treasury)`.
pub fn route_platform(platform: u64, reserve_balance: u64, reserve_target: u64) -> (u64, u64) {
    let room = reserve_target.saturating_sub(reserve_balance);
    let to_reserve = platform.min(room);
    (to_reserve, platform - to_reserve)
}

/// Cost basis a sale removes, pro rata to the shares sold (floored; selling
/// everything removes all of it).
pub fn cost_basis_removed(cost_basis: u64, held: u64, sold: u64) -> u64 {
    if held == 0 {
        return 0;
    }
    ((cost_basis as u128 * sold as u128) / held as u128) as u64
}

/// The fixed result of resolving or voiding a pool; every claim is computed from it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Settlement {
    pub payout_mode: u8,
    pub win_pot: u64,
    pub win_divisor: u64,
    pub refund_pot: u64,
    pub refund_divisor: u64,
    /// What the seed gets back; it moves to the reserve at finalization.
    pub seed_due: u64,
}

/// Settle a resolved pool (spec 0018 AC-7). `pot` is `pool_amount + bonus_amount`,
/// `q_w` the winning outcome's shares including the seed's `seed` shares,
/// `seed_cost` what the reserve paid at open (`C0`), `cost_basis_total` the users'
/// remaining cost basis (`T`). Winners get `floor(shares * pot / q_w)`, the seed at
/// most `seed_cost`, and the seed's excess goes back to every user pro rata to cost
/// basis. With no user winner the seed takes at most its cost and users get the rest.
pub fn settle_winner(
    pot: u64,
    q_w: u64,
    seed: u64,
    seed_cost: u64,
    cost_basis_total: u64,
) -> Settlement {
    let users_on_winner = q_w.saturating_sub(seed);
    if users_on_winner == 0 {
        if cost_basis_total == 0 {
            return Settlement {
                payout_mode: PAYOUT_REFUNDS,
                seed_due: pot,
                ..Default::default()
            };
        }
        let seed_due = pot.min(seed_cost);
        return Settlement {
            payout_mode: PAYOUT_REFUNDS,
            refund_pot: pot - seed_due,
            refund_divisor: cost_basis_total,
            seed_due,
            ..Default::default()
        };
    }
    let natural = ((pot as u128 * seed as u128) / q_w as u128) as u64;
    let capped = natural.min(seed_cost);
    let excess = natural - capped;
    if cost_basis_total == 0 {
        return Settlement {
            payout_mode: PAYOUT_WINNERS,
            win_pot: pot,
            win_divisor: q_w,
            seed_due: natural,
            ..Default::default()
        };
    }
    Settlement {
        payout_mode: PAYOUT_WINNERS,
        win_pot: pot,
        win_divisor: q_w,
        refund_pot: excess,
        refund_divisor: cost_basis_total,
        seed_due: capped,
    }
}

/// Settle a voided pool (spec 0018 AC-8). The seed keeps at least `seed` (its loss
/// never exceeds `seed_cost - seed`); users get their remaining cost basis in full
/// while the pot allows, else pro rata; money above both goes to users pro rata.
pub fn settle_void(pot: u64, seed: u64, seed_cost: u64, cost_basis_total: u64) -> Settlement {
    if cost_basis_total == 0 {
        return Settlement {
            payout_mode: PAYOUT_REFUNDS,
            seed_due: pot,
            ..Default::default()
        };
    }
    let users_pot = pot.saturating_sub(seed);
    if users_pot >= cost_basis_total {
        let leftover = users_pot - cost_basis_total;
        let seed_extra = leftover.min(seed_cost.saturating_sub(seed));
        let extra = leftover - seed_extra;
        return Settlement {
            payout_mode: PAYOUT_REFUNDS,
            refund_pot: cost_basis_total + extra,
            refund_divisor: cost_basis_total,
            seed_due: pot - users_pot + seed_extra,
            ..Default::default()
        };
    }
    Settlement {
        payout_mode: PAYOUT_REFUNDS,
        refund_pot: users_pot,
        refund_divisor: cost_basis_total,
        seed_due: pot - users_pot,
        ..Default::default()
    }
}

/// What one position receives from a settled pool: its winning shares' formula
/// payout (winners mode) plus its pro rata share of the refund pot.
pub fn claim_amount(s: &Settlement, winning_shares: u64, cost_basis: u64) -> u64 {
    let mut due: u128 = 0;
    if s.payout_mode == PAYOUT_WINNERS && s.win_divisor > 0 {
        due += (winning_shares as u128 * s.win_pot as u128) / s.win_divisor as u128;
    }
    if s.refund_divisor > 0 {
        due += (cost_basis as u128 * s.refund_pot as u128) / s.refund_divisor as u128;
    }
    due as u64
}

/// Bond for a proposal and its dispute (spec 0017 AC-13): the configured floor or
/// `bond_pot_bps` of the pot, whichever is higher.
pub fn bond_for_pot(proposal_bond: u64, bond_pot_bps: u16, pot: u64) -> u64 {
    proposal_bond.max(((pot as u128 * bond_pot_bps as u128) / BPS) as u64)
}

/// What the seed reserve must hold before another market opens (spec 0018 AC-10, the
/// draft gate and the admin warning): the new seed, the bond of every optimistic
/// market that still awaits a proposal, and the new market's own bond when it is
/// optimistic.
pub fn reserve_needed(
    seed_cost: u64,
    pending_pots: &[u64],
    proposal_bond: u64,
    bond_pot_bps: u16,
    new_is_optimistic: bool,
) -> u64 {
    let pending: u64 = pending_pots
        .iter()
        .map(|&p| bond_for_pot(proposal_bond, bond_pot_bps, p))
        .sum();
    seed_cost
        + pending
        + if new_is_optimistic {
            bond_for_pot(proposal_bond, bond_pot_bps, seed_cost)
        } else {
            0
        }
}

/// Bond payout after a decided dispute (spec 0017 AC-17): the side that was right
/// gets its bond back plus half of the other side's (floored); the reserve gets the
/// rest. Returns `(to_right_side, to_reserve)`.
pub fn split_bonds(right_bond: u64, wrong_bond: u64) -> (u64, u64) {
    let half = wrong_bond / 2;
    (right_bond + half, wrong_bond - half)
}

#[cfg(test)]
mod tests {
    use super::*;

    const U: u64 = 1_000_000; // one tUSDC in base units

    #[test]
    fn isqrt_is_the_floor_root() {
        for n in [
            0u128,
            1,
            2,
            3,
            4,
            15,
            16,
            17,
            99,
            100,
            101,
            u64::MAX as u128,
            u128::MAX,
            1u128 << 100,
        ] {
            let r = isqrt(n);
            assert!(
                r.checked_mul(r).map_or(false, |sq| sq <= n),
                "r^2 <= n for {n}"
            );
            let r1 = r + 1;
            assert!(
                r1.checked_mul(r1).map_or(true, |sq| sq > n),
                "(r+1)^2 > n for {n}"
            );
        }
    }

    #[test]
    fn the_seed_of_a_yes_no_market_costs_14_14_and_loses_at_most_4_14() {
        let q0 = [10 * U, 10 * U];
        let c0 = ceil_c(&q0).unwrap();
        assert_eq!(c0, 14_142_136);
        assert_eq!(floor_c(&q0).unwrap(), 14_142_135);
        // Worst case the seed keeps s = 10 tUSDC of its C0.
        assert_eq!(c0 - 10 * U, 4_142_136);
    }

    #[test]
    fn a_sale_never_underflows_when_both_roots_share_an_integer_gap() {
        // q = (3, 50): floor_C = 50, ceil_C(2, 50) = 51, so the raw difference is -1.
        assert_eq!(sell_gross(&[3, 50], 0, 1).unwrap(), 0);
    }

    #[test]
    fn a_buy_followed_by_the_same_sale_never_returns_more_than_was_paid() {
        let mut rng = Rng(0x9E37_79B9_7F4A_7C15);
        for _ in 0..20_000 {
            let n = 2 + (rng.next() % 7) as usize;
            let mut q = [0u64; MAX_OUTCOMES];
            for v in q.iter_mut().take(n) {
                *v = 1 + rng.next() % (1_000 * U);
            }
            let i = (rng.next() % n as u64) as usize;
            let m = 1 + rng.next() % (500 * U);
            let x = buy_shares(&q[..n], i, m).unwrap();
            let mut after = q;
            after[i] += x;
            let back = sell_gross(&after[..n], i, x).unwrap();
            assert!(back <= m, "round trip gained: paid {m}, got {back}");
        }
    }

    #[test]
    fn the_booked_pool_always_covers_c_of_q() {
        let mut rng = Rng(42);
        for _ in 0..500 {
            let n = 2 + (rng.next() % 7) as usize;
            let s = 10 * U;
            let mut q = [0u64; MAX_OUTCOMES];
            for v in q.iter_mut().take(n) {
                *v = s;
            }
            let mut pool = ceil_c(&q[..n]).unwrap();
            for _ in 0..200 {
                let i = (rng.next() % n as u64) as usize;
                if rng.next() % 3 == 0 && q[i] > s {
                    let x = 1 + rng.next() % (q[i] - s);
                    let gross = sell_gross(&q[..n], i, x).unwrap();
                    q[i] -= x;
                    pool -= gross;
                } else {
                    let m = MIN_TRADE + rng.next() % (200 * U);
                    let x = buy_shares(&q[..n], i, m).unwrap();
                    q[i] += x;
                    pool += m;
                }
                assert!(pool >= floor_c(&q[..n]).unwrap(), "pool {pool} below C(q)");
            }
        }
    }

    #[test]
    fn first_trades_match_the_simulation() {
        // Spec 0018 rationale walk through: start share 10, a first 10 tUSDC bet on yes
        // moves the chance of yes to about 82.8 %.
        let q = [10 * U, 10 * U];
        let x = buy_shares(&q, 0, 10 * U).unwrap();
        let mut bps = [0u16; 2];
        chance_bps(&[10 * U + x, 10 * U], &mut bps).unwrap();
        assert_eq!(bps[0], 8284);
        assert_eq!(bps[0] as u32 + bps[1] as u32, 9_999);
    }

    #[test]
    fn a_dust_bet_on_the_dead_side_gets_its_formula_payout_not_the_pot() {
        // 1,000 on yes, 0.01 on no, no wins (spec 0018 critical test).
        let s = 10 * U;
        let mut q = [s, s];
        let mut pool = ceil_c(&q).unwrap();
        let x_yes = buy_shares(&q, 0, 1_000 * U).unwrap();
        q[0] += x_yes;
        pool += 1_000 * U;
        let x_no = buy_shares(&q, 1, MIN_TRADE).unwrap();
        q[1] += x_no;
        pool += MIN_TRADE;
        let cost_basis_total = 1_000 * U + MIN_TRADE;
        let st = settle_winner(pool, q[1], s, 14_142_136, cost_basis_total);
        let dust_gets = claim_amount(&st, x_no, MIN_TRADE);
        let formula = (x_no as u128 * pool as u128 / q[1] as u128) as u64;
        // The dust bettor gets about the formula payout (plus a sliver of the refund).
        assert!(
            dust_gets >= formula && dust_gets < formula + U,
            "dust got {dust_gets}, formula {formula}"
        );
        assert!(dust_gets < 100 * U, "not the pot: {dust_gets}");
        let yes_refund = claim_amount(&st, 0, 1_000 * U);
        assert!(
            yes_refund > 900 * U,
            "losers get most of the seed excess back: {yes_refund}"
        );
        assert_eq!(st.seed_due, 14_142_136);
    }

    #[test]
    fn settlement_never_pays_more_than_the_pot_and_winners_get_at_least_one_per_share() {
        let mut rng = Rng(7);
        for _ in 0..2_000 {
            let n = 2 + (rng.next() % 7) as usize;
            let s = 10 * U;
            let mut q = [s; MAX_OUTCOMES];
            let mut pool = ceil_c(&q[..n]).unwrap();
            let c0 = pool;
            // Users: (outcome, shares, cost basis)
            let mut users: [(usize, u64, u64); 12] = [(0, 0, 0); 12];
            let users_n = 1 + (rng.next() % 12) as usize;
            for u in users.iter_mut().take(users_n) {
                let i = (rng.next() % n as u64) as usize;
                let m = MIN_TRADE + rng.next() % (300 * U);
                let x = buy_shares(&q[..n], i, m).unwrap();
                q[i] += x;
                pool += m;
                *u = (i, x, m);
            }
            let bonus = rng.next() % (5 * U);
            let pot = pool + bonus;
            let t: u64 = users.iter().take(users_n).map(|u| u.2).sum();
            let w = (rng.next() % n as u64) as usize;
            let st = settle_winner(pot, q[w], s, c0, t);
            let mut paid = st.seed_due;
            for u in users.iter().take(users_n) {
                let shares_w = if u.0 == w { u.1 } else { 0 };
                let due = claim_amount(&st, shares_w, u.2);
                if shares_w > 0 {
                    assert!(
                        due as u128 * 1 >= (shares_w as u128) - 1,
                        "winner under 1 per share"
                    );
                }
                paid += due;
            }
            assert!(paid <= pot, "paid {paid} > pot {pot}");
            assert!(
                pot - paid <= users_n as u64 + 2,
                "dust too large: {}",
                pot - paid
            );
            assert!(st.seed_due <= c0);

            let sv = settle_void(pot, s, c0, t);
            let mut paid_v = sv.seed_due;
            for u in users.iter().take(users_n) {
                paid_v += claim_amount(&sv, 0, u.2);
            }
            assert!(paid_v <= pot);
            assert!(pot - paid_v <= users_n as u64 + 2);
            assert!(sv.seed_due >= s.min(pot) && sv.seed_due <= c0.max(pot.saturating_sub(t)));
        }
    }

    #[test]
    fn a_void_after_a_profitable_early_sell_uses_the_seed_only_up_to_its_max_loss() {
        let s = 10 * U;
        let mut q = [s, s];
        let c0 = ceil_c(&q).unwrap();
        let mut pool = c0;
        let a = buy_shares(&q, 0, 10 * U).unwrap();
        q[0] += a;
        pool += 10 * U;
        let c = buy_shares(&q, 0, 20 * U).unwrap();
        q[0] += c;
        pool += 20 * U;
        let back = sell_gross(&q, 0, a).unwrap();
        q[0] -= a;
        pool -= back;
        assert!(back > 10 * U, "Anna sold with a gain: {back}");
        // Carla's 20 remain; the seed keeps at least s.
        let st = settle_void(pool, s, c0, 20 * U);
        let carla = claim_amount(&st, 0, 20 * U);
        assert!(st.seed_due >= s);
        assert_eq!(carla + st.seed_due, pool.min(carla + st.seed_due));
        assert!(carla <= 20 * U);
    }

    #[test]
    fn with_no_user_winner_users_get_their_stakes_back_and_the_seed_its_cost() {
        let s = 10 * U;
        let mut q = [s, s];
        let c0 = ceil_c(&q).unwrap();
        let x = buy_shares(&q, 0, 100 * U).unwrap();
        q[0] += x;
        let pot = c0 + 100 * U;
        let st = settle_winner(pot, q[1], s, c0, 100 * U);
        assert_eq!(st.payout_mode, PAYOUT_REFUNDS);
        assert_eq!(st.seed_due, c0);
        assert_eq!(claim_amount(&st, 0, 100 * U), 100 * U);
    }

    #[test]
    fn fees_split_fifty_twenty_five_twenty_five_and_fold_the_creator_part() {
        let fee = total_fee(100 * U, 150);
        assert_eq!(fee, 1_500_000);
        assert_eq!(
            split_fee(fee, 2_500, 2_500, true),
            FeeSplit {
                platform: 750_000,
                pool: 375_000,
                creator: 375_000
            }
        );
        assert_eq!(
            split_fee(fee, 2_500, 2_500, false),
            FeeSplit {
                platform: 1_125_000,
                pool: 375_000,
                creator: 0
            }
        );
        // Odd fees keep the dust with the platform.
        let f = split_fee(3, 2_500, 2_500, true);
        assert_eq!(f.platform + f.pool + f.creator, 3);
    }

    #[test]
    fn the_platform_part_fills_the_reserve_up_to_its_target() {
        assert_eq!(route_platform(10, 495, 500), (5, 5));
        assert_eq!(route_platform(10, 500, 500), (0, 10));
        assert_eq!(route_platform(10, 0, 500), (10, 0));
    }

    #[test]
    fn bonds_scale_with_the_pot_and_split_half_to_the_right_side() {
        assert_eq!(bond_for_pot(10 * U, 100, 500 * U), 10 * U);
        assert_eq!(bond_for_pot(10 * U, 100, 5_000 * U), 50 * U);
        assert_eq!(split_bonds(10 * U, 10 * U), (15 * U, 5 * U));
        assert_eq!(split_bonds(10, 7), (13, 4));
    }

    #[test]
    fn the_reserve_covers_the_seed_and_every_pending_bond() {
        let c0 = ceil_c(&[10 * U, 10 * U]).unwrap();
        assert_eq!(reserve_needed(c0, &[], 10 * U, 100, false), c0);
        assert_eq!(
            reserve_needed(c0, &[500 * U, 5_000 * U], 10 * U, 100, false),
            c0 + 10 * U + 50 * U
        );
        assert_eq!(reserve_needed(c0, &[], 10 * U, 100, true), c0 + 10 * U);
    }

    #[test]
    fn selling_everything_removes_the_whole_cost_basis() {
        assert_eq!(cost_basis_removed(1_000, 400, 400), 1_000);
        assert_eq!(cost_basis_removed(1_000, 400, 100), 250);
        assert_eq!(cost_basis_removed(1_000, 0, 0), 0);
    }

    /// Small deterministic generator for the property tests (xorshift64*).
    struct Rng(u64);
    impl Rng {
        fn next(&mut self) -> u64 {
            let mut x = self.0;
            x ^= x >> 12;
            x ^= x << 25;
            x ^= x >> 27;
            self.0 = x;
            x.wrapping_mul(0x2545_F491_4F6C_DD1D)
        }
    }
}
