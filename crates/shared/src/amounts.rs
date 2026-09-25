//! TestUSDC has 6 decimals; every on chain amount is an integer of base units (e6).
pub const USD_E6: i64 = 1_000_000;

/// Whole tUSDC to base units, rounded to the nearest unit.
pub fn to_e6(usd: f64) -> i64 {
    (usd * USD_E6 as f64).round() as i64
}

/// Base units to whole tUSDC (display only; never for money math).
pub fn from_e6(v: i64) -> f64 {
    v as f64 / USD_E6 as f64
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips() {
        assert_eq!(to_e6(1.0), 1_000_000);
        assert_eq!(to_e6(0.5), 500_000);
        assert_eq!(from_e6(2_500_000), 2.5);
    }
}
