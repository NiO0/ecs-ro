//! A small seeded random number generator for gameplay (spawns, wandering, hits, drops). Every
//! launch gets its own seed, written to the log; `--seed <number>` replays that launch's dice.

use std::time::{SystemTime, UNIX_EPOCH};

use bevy::prelude::*;

/// xorshift64* generator.
#[derive(Resource, Debug, Clone)]
pub struct GameRng(u64);

impl Default for GameRng {
    fn default() -> Self {
        Self::seeded(0x9e37_79b9_7f4a_7c15)
    }
}

impl GameRng {
    pub fn seeded(seed: u64) -> Self {
        Self(seed.max(1))
    }

    /// The dice for this launch: from `--seed <number>`, or a new seed from the clock.
    pub fn for_launch() -> Self {
        let mut args = std::env::args().skip_while(|a| a != "--seed").skip(1);
        let seed = match args.next().map(|text| text.parse()) {
            Some(Ok(seed)) => seed,
            given => {
                if given.is_some() {
                    warn!("--seed needs a whole number; using a new seed");
                }
                clock_seed()
            }
        };
        info!("Dice seed: {seed} (--seed {seed} replays these rolls)");
        Self::seeded(seed)
    }

    pub fn next_u64(&mut self) -> u64 {
        let mut x = self.0;
        x ^= x >> 12;
        x ^= x << 25;
        x ^= x >> 27;
        self.0 = x;
        x.wrapping_mul(0x2545_f491_4f6c_dd1d)
    }

    /// Uniform in [0, 1).
    pub fn unit(&mut self) -> f32 {
        (self.next_u64() >> 40) as f32 / (1u64 << 24) as f32
    }

    /// Uniform in [lo, hi).
    pub fn range_f32(&mut self, lo: f32, hi: f32) -> f32 {
        lo + (hi - lo) * self.unit()
    }

    /// Uniform in lo..=hi.
    pub fn range_i32(&mut self, lo: i32, hi: i32) -> i32 {
        lo + (self.next_u64() % (hi - lo + 1) as u64) as i32
    }
}

/// A seed from the clock. Launches moments apart differ only in the last digits, so the bits are
/// mixed (splitmix64) to give unrelated sequences.
fn clock_seed() -> u64 {
    let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default();
    mix(now.as_nanos() as u64)
}

fn mix(x: u64) -> u64 {
    let x = x.wrapping_add(0x9e37_79b9_7f4a_7c15);
    let x = (x ^ (x >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
    let x = (x ^ (x >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
    x ^ (x >> 31)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ranges_stay_in_bounds_and_cover_them() {
        let mut rng = GameRng::seeded(7);
        let mut seen = [false; 5];
        for _ in 0..1000 {
            let v = rng.range_i32(-2, 2);
            assert!((-2..=2).contains(&v));
            seen[(v + 2) as usize] = true;
            let f = rng.range_f32(1.0, 3.0);
            assert!((1.0..3.0).contains(&f));
        }
        assert!(seen.iter().all(|&s| s));
    }

    #[test]
    fn launches_a_moment_apart_roll_differently() {
        let (mut a, mut b) = (GameRng::seeded(mix(1_000)), GameRng::seeded(mix(1_001)));
        let same = (0..100).filter(|_| a.range_i32(1, 100) == b.range_i32(1, 100)).count();
        assert!(same < 10, "{same} of 100 rolls match");
    }

    #[test]
    fn same_seed_same_sequence() {
        let (mut a, mut b) = (GameRng::seeded(42), GameRng::seeded(42));
        assert!((0..10).all(|_| a.next_u64() == b.next_u64()));
    }
}
