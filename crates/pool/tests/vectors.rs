//! Shared cross language vectors (spec 0018 AC-12). This test builds every vector
//! from the Rust pool math and requires `tests/vectors/pool.json` to match it byte
//! for byte; `packages/domain/src/pricing/pool.test.ts` checks the TypeScript mirror
//! against the same file. Regenerate after an intended math change with
//! `REGEN_VECTORS=1 cargo test -p pool --test vectors`.
use pool::*;
use std::fmt::Write;

const U: u64 = 1_000_000;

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
    fn below(&mut self, n: u64) -> u64 {
        self.next() % n
    }
}

fn arr(v: &[u64]) -> String {
    let parts: Vec<String> = v.iter().map(|x| format!("\"{x}\"")).collect();
    format!("[{}]", parts.join(","))
}

fn arr16(v: &[u16]) -> String {
    let parts: Vec<String> = v.iter().map(|x| x.to_string()).collect();
    format!("[{}]", parts.join(","))
}

fn random_q(rng: &mut Rng) -> Vec<u64> {
    let n = 2 + rng.below(7) as usize;
    (0..n).map(|_| 1 + rng.below(2_000 * U)).collect()
}

fn settlement_json(s: &Settlement) -> String {
    format!(
        "{{\"payout_mode\":{},\"win_pot\":\"{}\",\"win_divisor\":\"{}\",\"refund_pot\":\"{}\",\"refund_divisor\":\"{}\",\"seed_due\":\"{}\"}}",
        s.payout_mode, s.win_pot, s.win_divisor, s.refund_pot, s.refund_divisor, s.seed_due
    )
}

fn build() -> String {
    let mut rng = Rng(0x0018_2026_0924);
    let mut out = String::from("{\n");

    // floor_c / ceil_c
    let mut cases = vec![
        vec![0u64, 0],
        vec![3, 50],
        vec![10 * U, 10 * U],
        vec![MAX_Q, MAX_Q, MAX_Q],
    ];
    for _ in 0..40 {
        cases.push(random_q(&mut rng));
    }
    out.push_str("  \"c\": [\n");
    for (k, q) in cases.iter().enumerate() {
        let sep = if k + 1 == cases.len() { "" } else { "," };
        writeln!(
            out,
            "    {{\"q\":{},\"floor\":\"{}\",\"ceil\":\"{}\"}}{sep}",
            arr(q),
            floor_c(q).unwrap(),
            ceil_c(q).unwrap()
        )
        .unwrap();
    }
    out.push_str("  ],\n");

    // buy
    let mut buys: Vec<(Vec<u64>, usize, u64)> = vec![
        (vec![10 * U, 10 * U], 0, 10 * U),
        (vec![10 * U, 10 * U], 1, MIN_TRADE),
        (vec![10 * U; 8], 7, 1_000 * U),
        (vec![3, 50], 0, 1),
        (vec![1, 1], 1, 0),
    ];
    for _ in 0..60 {
        let q = random_q(&mut rng);
        let i = rng.below(q.len() as u64) as usize;
        let m = MIN_TRADE + rng.below(800 * U);
        buys.push((q, i, m));
    }
    out.push_str("  \"buy\": [\n");
    for (k, (q, i, m)) in buys.iter().enumerate() {
        let sep = if k + 1 == buys.len() { "" } else { "," };
        let x = buy_shares(q, *i, *m).unwrap();
        writeln!(
            out,
            "    {{\"q\":{},\"i\":{i},\"m\":\"{m}\",\"x\":\"{x}\"}}{sep}",
            arr(q)
        )
        .unwrap();
    }
    out.push_str("  ],\n");

    // sell
    let mut sells: Vec<(Vec<u64>, usize, u64)> = vec![
        (vec![3, 50], 0, 1),
        (vec![20 * U, 10 * U], 0, 10 * U),
        (vec![10 * U, 10 * U], 0, 0),
    ];
    for _ in 0..60 {
        let q = random_q(&mut rng);
        let i = rng.below(q.len() as u64) as usize;
        let x = rng.below(q[i] + 1);
        sells.push((q, i, x));
    }
    out.push_str("  \"sell\": [\n");
    for (k, (q, i, x)) in sells.iter().enumerate() {
        let sep = if k + 1 == sells.len() { "" } else { "," };
        let g = sell_gross(q, *i, *x).unwrap();
        writeln!(
            out,
            "    {{\"q\":{},\"i\":{i},\"x\":\"{x}\",\"gross\":\"{g}\"}}{sep}",
            arr(q)
        )
        .unwrap();
    }
    out.push_str("  ],\n");

    // chance
    let mut chances = vec![vec![10 * U, 10 * U], vec![21_970_562, 10 * U], vec![0, 0]];
    for _ in 0..30 {
        chances.push(random_q(&mut rng));
    }
    out.push_str("  \"chance\": [\n");
    for (k, q) in chances.iter().enumerate() {
        let sep = if k + 1 == chances.len() { "" } else { "," };
        let mut bps = vec![0u16; q.len()];
        chance_bps(q, &mut bps).unwrap();
        writeln!(out, "    {{\"q\":{},\"bps\":{}}}{sep}", arr(q), arr16(&bps)).unwrap();
    }
    out.push_str("  ],\n");

    // fees, split, route
    out.push_str("  \"fee\": [\n");
    let grosses = [
        0u64,
        1,
        66,
        67,
        10_000,
        100 * U,
        1_234_567_891,
        999_999_999_999,
    ];
    for (k, g) in grosses.iter().enumerate() {
        let sep = if k + 1 == grosses.len() { "" } else { "," };
        writeln!(
            out,
            "    {{\"gross\":\"{g}\",\"bps\":150,\"fee\":\"{}\"}}{sep}",
            total_fee(*g, 150)
        )
        .unwrap();
    }
    out.push_str("  ],\n  \"split\": [\n");
    let fees = [0u64, 1, 2, 3, 7, 1_500_000, 18_518_518, 999_999];
    let mut rows = Vec::new();
    for f in fees {
        for eligible in [true, false] {
            let s = split_fee(f, 2_500, 2_500, eligible);
            rows.push(format!(
                "    {{\"fee\":\"{f}\",\"pool_bps\":2500,\"creator_bps\":2500,\"eligible\":{eligible},\"platform\":\"{}\",\"pool\":\"{}\",\"creator\":\"{}\"}}",
                s.platform, s.pool, s.creator
            ));
        }
    }
    out.push_str(&rows.join(",\n"));
    out.push_str("\n  ],\n  \"route\": [\n");
    let routes = [
        (10u64, 495u64, 500u64),
        (10, 500, 500),
        (10, 0, 500),
        (0, 0, 0),
        (7, 600, 500),
    ];
    for (k, (p, b, t)) in routes.iter().enumerate() {
        let sep = if k + 1 == routes.len() { "" } else { "," };
        let (r, tr) = route_platform(*p, *b, *t);
        writeln!(out, "    {{\"platform\":\"{p}\",\"balance\":\"{b}\",\"target\":\"{t}\",\"to_reserve\":\"{r}\",\"to_treasury\":\"{tr}\"}}{sep}").unwrap();
    }
    out.push_str("  ],\n");

    // settlements and claims
    out.push_str("  \"settle\": [\n");
    let mut settles = Vec::new();
    settles.push((
        1_014_152_136u64,
        10_967_000u64,
        10 * U,
        14_142_136u64,
        1_000_010_000u64,
    ));
    settles.push((114_142_136, 10 * U, 10 * U, 14_142_136, 100 * U));
    settles.push((14_142_136, 10 * U, 10 * U, 14_142_136, 0));
    for _ in 0..40 {
        let seed = 10 * U;
        let q_w = seed + rng.below(3_000 * U);
        let pot = q_w + rng.below(5_000 * U);
        let t = rng.below(4_000 * U);
        settles.push((pot, q_w, seed, 14_142_136, t));
    }
    let mut srows = Vec::new();
    for (pot, q_w, seed, c0, t) in &settles {
        let w = settle_winner(*pot, *q_w, *seed, *c0, *t);
        let v = settle_void(*pot, *seed, *c0, *t);
        let shares = q_w.saturating_sub(*seed) / 3;
        let cb = t / 4;
        srows.push(format!(
            "    {{\"pot\":\"{pot}\",\"q_w\":\"{q_w}\",\"seed\":\"{seed}\",\"seed_cost\":\"{c0}\",\"t\":\"{t}\",\"winner\":{},\"void\":{},\"shares\":\"{shares}\",\"cost_basis\":\"{cb}\",\"claim_winner\":\"{}\",\"claim_void\":\"{}\"}}",
            settlement_json(&w),
            settlement_json(&v),
            claim_amount(&w, shares, cb),
            claim_amount(&v, 0, cb)
        ));
    }
    out.push_str(&srows.join(",\n"));
    out.push_str("\n  ],\n");

    // bonds, cost basis
    out.push_str("  \"bond\": [\n");
    let bonds = [
        (10 * U, 100u16, 500 * U),
        (10 * U, 100, 5_000 * U),
        (10 * U, 100, 0),
        (0, 100, 12_345_678),
    ];
    for (k, (b, bps, pot)) in bonds.iter().enumerate() {
        let sep = if k + 1 == bonds.len() { "" } else { "," };
        writeln!(out, "    {{\"proposal_bond\":\"{b}\",\"bond_pot_bps\":{bps},\"pot\":\"{pot}\",\"bond\":\"{}\"}}{sep}", bond_for_pot(*b, *bps, *pot)).unwrap();
    }
    out.push_str("  ],\n  \"split_bonds\": [\n");
    let sb = [(10 * U, 10 * U), (10u64, 7u64), (0, 1), (50 * U, 10 * U)];
    for (k, (r, w)) in sb.iter().enumerate() {
        let sep = if k + 1 == sb.len() { "" } else { "," };
        let (a, b) = split_bonds(*r, *w);
        writeln!(out, "    {{\"right\":\"{r}\",\"wrong\":\"{w}\",\"to_right\":\"{a}\",\"to_reserve\":\"{b}\"}}{sep}").unwrap();
    }
    out.push_str("  ],\n  \"reserve_needed\": [\n");
    let rn: [(u64, &[u64], u64, u16, bool); 4] = [
        (14_142_136, &[], 10 * U, 100, false),
        (14_142_136, &[500 * U, 5_000 * U], 10 * U, 100, false),
        (28_284_272, &[1, 2 * U, 12_345_678_901], 10 * U, 100, true),
        (14_142_136, &[], 0, 250, true),
    ];
    for (k, (seed, pots, bond, bps, opt)) in rn.iter().enumerate() {
        let sep = if k + 1 == rn.len() { "" } else { "," };
        writeln!(out, "    {{\"seed_cost\":\"{seed}\",\"pending_pots\":{},\"proposal_bond\":\"{bond}\",\"bond_pot_bps\":{bps},\"optimistic\":{opt},\"needed\":\"{}\"}}{sep}", arr(pots), reserve_needed(*seed, pots, *bond, *bps, *opt)).unwrap();
    }
    out.push_str("  ],\n  \"cost_basis_removed\": [\n");
    let cbr = [
        (1_000u64, 400u64, 400u64),
        (1_000, 400, 100),
        (1_000, 0, 0),
        (7, 3, 1),
        (999_999_999, 123_456, 7_890),
    ];
    for (k, (c, h, s)) in cbr.iter().enumerate() {
        let sep = if k + 1 == cbr.len() { "" } else { "," };
        writeln!(out, "    {{\"cost_basis\":\"{c}\",\"held\":\"{h}\",\"sold\":\"{s}\",\"removed\":\"{}\"}}{sep}", cost_basis_removed(*c, *h, *s)).unwrap();
    }
    out.push_str("  ]\n}\n");
    out
}

#[test]
fn the_shared_vectors_match_the_rust_pool_math() {
    let path =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tests/vectors/pool.json");
    let built = build();
    if std::env::var("REGEN_VECTORS").is_ok() {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, &built).unwrap();
    }
    let on_disk = std::fs::read_to_string(&path)
        .expect("tests/vectors/pool.json missing: run with REGEN_VECTORS=1");
    assert_eq!(
        on_disk, built,
        "the pool math changed; regenerate the vectors and review the diff"
    );
}
