//! Combat maths, loosely following RO pre-renewal. Every balance number lives here.

use bevy::prelude::*;
use serde::Deserialize;

use crate::rng::GameRng;

/// RO's base stats plus level.
#[derive(Component, Reflect, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[reflect(Component)]
pub struct Stats {
    pub level: i32,
    pub str: i32,
    pub agi: i32,
    pub vit: i32,
    pub int: i32,
    pub dex: i32,
    pub luk: i32,
}

/// The numbers a fight actually uses: derived from stats and gear for players, read straight
/// from the data file for monsters.
#[derive(Component, Reflect, Clone, Copy, Debug, PartialEq)]
#[reflect(Component)]
pub struct Combatant {
    pub atk_min: i32,
    pub atk_max: i32,
    /// Percentage damage reduction (equipment DEF).
    pub def: i32,
    /// Flat damage reduction from VIT.
    pub vit_def: i32,
    pub hit: i32,
    pub flee: i32,
    pub crit_percent: f32,
    /// Seconds between attacks.
    pub attack_delay: f32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HitOutcome {
    Miss,
    Hit(i32),
    Crit(i32),
}

impl HitOutcome {
    pub fn damage(self) -> i32 {
        match self {
            HitOutcome::Miss => 0,
            HitOutcome::Hit(d) | HitOutcome::Crit(d) => d,
        }
    }
}

/// Status ATK: STR + (STR/10)² + DEX/5 + LUK/5.
pub fn status_atk(s: &Stats) -> i32 {
    s.str + (s.str / 10).pow(2) + s.dex / 5 + s.luk / 5
}

/// (35 + 5·level) HP, raised 1% per VIT.
pub fn max_hp(s: &Stats) -> i32 {
    ((35 + 5 * s.level) as f32 * (1.0 + s.vit as f32 / 100.0)) as i32
}

/// Attack speed from the class/weapon base, AGI and DEX, capped at 190.
pub fn aspd(base: f32, s: &Stats) -> f32 {
    (base + s.agi as f32 * 0.4 + s.dex as f32 * 0.1).min(190.0)
}

/// Seconds between attacks: ASPD 150 attacks once a second, 190 five times a second.
pub fn attack_delay(aspd: f32) -> f32 {
    (200.0 - aspd) / 50.0
}

/// Chance to land a normal hit: 80% + HIT − FLEE, kept within 5–95%.
pub fn hit_chance(hit: i32, flee: i32) -> f32 {
    (80 + hit - flee).clamp(5, 95) as f32 / 100.0
}

impl Combatant {
    /// A player character from stats, weapon ATK and the class/weapon base ASPD.
    pub fn from_stats(s: &Stats, weapon_atk: i32, base_aspd: f32) -> Self {
        let atk = status_atk(s) + weapon_atk;
        // Weapon damage varies by ±10%.
        let spread = (atk as f32 * 0.1).round() as i32;
        Self {
            atk_min: (atk - spread).max(1),
            atk_max: atk + spread,
            def: 0,
            vit_def: s.vit / 2,
            hit: s.level + s.dex,
            flee: s.level + s.agi,
            crit_percent: 1.0 + s.luk as f32 * 0.3,
            attack_delay: attack_delay(aspd(base_aspd, s)),
        }
    }

    /// A monster: ATK range, DEF and attack delay come from its data; HIT/FLEE from its stats.
    pub fn for_monster(s: &Stats, atk: (i32, i32), def: i32, attack_delay: f32) -> Self {
        Self {
            atk_min: atk.0.min(atk.1),
            atk_max: atk.0.max(atk.1),
            def,
            vit_def: s.vit / 2,
            hit: s.level + s.dex,
            flee: s.level + s.agi,
            crit_percent: 0.0,
            attack_delay,
        }
    }
}

/// One attack: crits always land, ignore DEF and deal 1.4× max ATK; otherwise roll to hit,
/// then reduce the ATK roll by DEF% and VIT. A hit always does at least 1.
pub fn roll_attack(attacker: &Combatant, defender: &Combatant, rng: &mut GameRng) -> HitOutcome {
    if rng.unit() * 100.0 < attacker.crit_percent {
        return HitOutcome::Crit((attacker.atk_max as f32 * 1.4).round() as i32);
    }
    if rng.unit() >= hit_chance(attacker.hit, defender.flee) {
        return HitOutcome::Miss;
    }
    let atk = rng.range_i32(attacker.atk_min, attacker.atk_max) as f32;
    let reduced = (atk * (100 - defender.def.clamp(0, 99)) as f32 / 100.0).round() as i32;
    HitOutcome::Hit((reduced - defender.vit_def).max(1))
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOVICE: Stats = Stats {
        level: 1,
        str: 3,
        agi: 5,
        vit: 5,
        int: 1,
        dex: 5,
        luk: 3,
    };

    #[test]
    fn derived_numbers() {
        assert_eq!(status_atk(&NOVICE), 3 + 0 + 1 + 0);
        assert_eq!(status_atk(&Stats { str: 25, ..NOVICE }), 25 + 4 + 1);
        assert_eq!(max_hp(&NOVICE), 42);
        let c = Combatant::from_stats(&NOVICE, 3, 150.0);
        assert_eq!((c.atk_min, c.atk_max), (6, 8));
        assert_eq!((c.hit, c.flee, c.vit_def), (6, 6, 2));
    }

    #[test]
    fn aspd_maps_to_attack_delay() {
        assert!((attack_delay(150.0) - 1.0).abs() < 1e-6);
        assert!((attack_delay(190.0) - 0.2).abs() < 1e-6);
        assert_eq!(aspd(185.0, &Stats { agi: 99, dex: 99, ..NOVICE }), 190.0);
    }

    #[test]
    fn hit_chance_is_clamped() {
        assert_eq!(hit_chance(10, 10), 0.8);
        assert_eq!(hit_chance(100, 0), 0.95);
        assert_eq!(hit_chance(0, 100), 0.05);
    }

    #[test]
    fn rolls_respect_crit_def_and_minimum_damage() {
        let mut rng = GameRng::seeded(3);
        let always_crit = Combatant { crit_percent: 100.0, ..Combatant::from_stats(&NOVICE, 3, 150.0) };
        let wall = Combatant { def: 99, vit_def: 50, ..always_crit };
        assert_eq!(roll_attack(&always_crit, &wall, &mut rng), HitOutcome::Crit(11));

        // Even a sure-fire attacker misses 5% of the time; every hit does the 1-damage minimum.
        let weak = Combatant { crit_percent: 0.0, hit: 100, ..always_crit };
        let outcomes: Vec<_> = (0..200).map(|_| roll_attack(&weak, &wall, &mut rng)).collect();
        assert!(outcomes.iter().all(|&o| o == HitOutcome::Hit(1) || o == HitOutcome::Miss));
        assert!(outcomes.iter().filter(|&&o| o == HitOutcome::Miss).count() < 25);
    }

    #[test]
    fn misses_follow_hit_chance() {
        let mut rng = GameRng::seeded(9);
        let attacker = Combatant { crit_percent: 0.0, hit: 10, ..Combatant::from_stats(&NOVICE, 3, 150.0) };
        let defender = Combatant { flee: 10, ..attacker };
        let misses = (0..10_000)
            .filter(|_| roll_attack(&attacker, &defender, &mut rng) == HitOutcome::Miss)
            .count();
        assert!((1700..2300).contains(&misses), "expected ~20% misses, got {misses}");
    }
}
