//! Combat maths, loosely following RO pre-renewal. Every balance number lives here.

use bevy::prelude::*;
use serde::{Deserialize, Serialize};

use crate::progression::tables::{Job, MAX_BASE_LEVEL};
use crate::rng::GameRng;

/// RO's base stats plus level.
#[derive(Component, Reflect, Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[reflect(Component)]
#[serde(default)]
pub struct Stats {
    pub level: i32,
    pub str: i32,
    pub agi: i32,
    pub vit: i32,
    pub int: i32,
    pub dex: i32,
    pub luk: i32,
}

impl Default for Stats {
    /// Level 1 with 1 in everything: what a save file from before a stat existed gets for it.
    fn default() -> Self {
        Self {
            level: 1,
            str: 1,
            agi: 1,
            vit: 1,
            int: 1,
            dex: 1,
            luk: 1,
        }
    }
}

impl Stats {
    /// Each number brought within what a character can have (from a save file or a guest).
    pub fn within_limits(&self) -> Self {
        let stat = |value: i32| value.clamp(0, MAX_STAT);
        Self {
            level: self.level.clamp(1, MAX_BASE_LEVEL),
            str: stat(self.str),
            agi: stat(self.agi),
            vit: stat(self.vit),
            int: stat(self.int),
            dex: stat(self.dex),
            luk: stat(self.luk),
        }
    }
}

/// How big a unit is. Weapons hit some sizes better than others (see [`WeaponKind`]).
#[derive(Reflect, Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum Size {
    Small,
    #[default]
    Medium,
    Large,
}

/// What a character fights with: RO's weapon types for a Novice and the first classes.
#[derive(Reflect, Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum WeaponKind {
    /// Bare hands (and every monster).
    #[default]
    Unarmed,
    Dagger,
    /// One-handed sword.
    Sword,
    Rod,
    Bow,
}

/// How far (cells) a bow shoots.
pub const BOW_RANGE: f32 = 5.0;

impl WeaponKind {
    pub fn name(self) -> &'static str {
        match self {
            WeaponKind::Unarmed => "Bare hands",
            WeaponKind::Dagger => "Dagger",
            WeaponKind::Sword => "One-handed sword",
            WeaponKind::Rod => "Rod",
            WeaponKind::Bow => "Bow",
        }
    }

    /// A Novice's base ASPD with it, before AGI and DEX (RO's class/weapon table: heavier
    /// weapons swing slower).
    pub fn base_aspd(self) -> f32 {
        match self {
            WeaponKind::Unarmed => 150.0,
            WeaponKind::Dagger => 148.0,
            WeaponKind::Sword => 143.0,
            WeaponKind::Rod => 140.0,
            WeaponKind::Bow => 143.0,
        }
    }

    /// Damage multiplier against a target of `size` (RO's size table).
    pub fn size_modifier(self, size: Size) -> f32 {
        match (self, size) {
            (WeaponKind::Unarmed | WeaponKind::Rod, _) => 1.0,
            (WeaponKind::Dagger, Size::Small) => 1.0,
            (WeaponKind::Dagger, Size::Medium) => 0.75,
            (WeaponKind::Dagger, Size::Large) => 0.5,
            (WeaponKind::Sword, Size::Medium) => 1.0,
            (WeaponKind::Sword, _) => 0.75,
            (WeaponKind::Bow, Size::Large) => 0.75,
            (WeaponKind::Bow, _) => 1.0,
        }
    }

    /// Shoots from afar (and hits with DEX rather than STR).
    pub fn ranged(self) -> bool {
        self == WeaponKind::Bow
    }

    /// How far (cells) it hits from.
    pub fn range(self) -> f32 {
        if self.ranged() { BOW_RANGE } else { super::MELEE_RANGE }
    }

    /// The body animation for an attack with it. Each has its own weapon placement in the body
    /// sheet's `.weapons.ron` (F10 weapon editor); a sheet without it uses "attack".
    pub fn attack_animation(self) -> &'static str {
        match self {
            WeaponKind::Unarmed | WeaponKind::Dagger => "attack",
            WeaponKind::Sword => "attack_sword",
            WeaponKind::Rod => "attack_rod",
            WeaponKind::Bow => "attack_bow",
        }
    }
}

/// A weapon in hand: its kind and ATK.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Weapon {
    pub kind: WeaponKind,
    pub atk: i32,
}

/// The numbers a fight actually uses: derived from stats and gear for players, read straight
/// from the data file for monsters.
#[derive(Component, Reflect, Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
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
    /// What it attacks with (damage by target size, attack animation).
    pub weapon: WeaponKind,
    /// How big it is (as a target).
    pub size: Size,
    /// How far (cells) it hits from.
    pub range: f32,
    /// Chance (0..1) that a swing hits twice (a Thief's Double Attack with a dagger).
    pub double_attack: f32,
    /// Magic attack range (spells): [`matk`], plus a rod's power.
    pub matk_min: i32,
    pub matk_max: i32,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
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

/// Status ATK with a bow: DEX + (DEX/10)² + STR/5 + LUK/5.
pub fn ranged_status_atk(s: &Stats) -> i32 {
    s.dex + (s.dex / 10).pow(2) + s.str / 5 + s.luk / 5
}

/// Max HP, RO pre-renewal: 35 + 5·level, plus the class's growth (each level from 2 up adds
/// `round(factor · level)`), raised 1% per VIT. A Novice is 35 + 5·level.
pub fn max_hp(s: &Stats, job: Job) -> i32 {
    let growth: i32 = (2..=s.level)
        .map(|level| (job.hp_factor() * level as f32).round() as i32)
        .sum();
    ((35 + 5 * s.level + growth) as f32 * (1.0 + s.vit as f32 / 100.0)) as i32
}

/// Max SP: 10 + the class's SP per level · level, raised 1% per INT. A Novice is 10 + level.
pub fn max_sp(s: &Stats, job: Job) -> i32 {
    ((10 + job.sp_per_level() * s.level) as f32 * (1.0 + s.int as f32 / 100.0)) as i32
}

/// Magic attack (pre-renewal), the range a spell's damage rolls in: INT + (INT/7)² to
/// INT + (INT/5)². Magic always hits, and monsters here have no magic defence.
pub fn matk(s: &Stats) -> (i32, i32) {
    (s.int + (s.int / 7).pow(2), s.int + (s.int / 5).pow(2))
}

/// SP recovered per natural regeneration tick: 1 + 1% of max SP + INT/6.
pub fn sp_regen(s: &Stats, max_sp: i32) -> i32 {
    1 + max_sp / 100 + s.int / 6
}

/// The highest a stat can be raised with status points.
pub const MAX_STAT: i32 = 99;

/// Status points it takes to raise a stat that is now `value` by one (RO: 2 up to 10, 3 up to
/// 20, ... 11 from 91).
pub fn stat_raise_cost(value: i32) -> u32 {
    ((value.max(1) - 1) / 10 + 2) as u32
}

/// Status points earned on reaching base `level` (RO: 3 a level, one more every 5 levels).
pub fn status_points_at(level: i32) -> u32 {
    ((level.max(2) - 1) / 5 + 3) as u32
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
    /// A (medium-sized) player character from stats and the weapon in hand, if any.
    pub fn for_player(s: &Stats, weapon: Option<Weapon>) -> Self {
        let (kind, weapon_atk) = weapon.map_or((WeaponKind::Unarmed, 0), |w| (w.kind, w.atk));
        let status = if kind.ranged() {
            ranged_status_atk(s)
        } else {
            status_atk(s)
        };
        let atk = status + weapon_atk;
        // Weapon damage varies by ±10%.
        let spread = (atk as f32 * 0.1).round() as i32;
        let rod = if kind == WeaponKind::Rod { weapon_atk } else { 0 };
        let (matk_min, matk_max) = matk(s);
        Self {
            atk_min: (atk - spread).max(1),
            atk_max: atk + spread,
            def: 0,
            vit_def: s.vit / 2,
            hit: s.level + s.dex,
            flee: s.level + s.agi,
            crit_percent: 1.0 + s.luk as f32 * 0.3,
            attack_delay: attack_delay(aspd(kind.base_aspd(), s)),
            weapon: kind,
            size: Size::Medium,
            range: kind.range(),
            double_attack: 0.0,
            matk_min: matk_min + rod,
            matk_max: matk_max + rod,
        }
    }

    /// A monster: ATK range, DEF, attack delay and size come from its data; HIT/FLEE from its
    /// stats. Monsters fight in melee.
    pub fn for_monster(s: &Stats, atk: (i32, i32), def: i32, attack_delay: f32, size: Size) -> Self {
        Self {
            atk_min: atk.0.min(atk.1),
            atk_max: atk.0.max(atk.1),
            def,
            vit_def: s.vit / 2,
            hit: s.level + s.dex,
            flee: s.level + s.agi,
            crit_percent: 0.0,
            attack_delay,
            weapon: WeaponKind::Unarmed,
            size,
            range: super::MELEE_RANGE,
            double_attack: 0.0,
            matk_min: 0,
            matk_max: 0,
        }
    }

    /// Distance (cells) within which it can hit: its range, plus a little once already in
    /// reach, so a target shuffling at the edge doesn't flip it in and out.
    pub fn reach(&self, already_in_reach: bool) -> f32 {
        self.range + if already_in_reach { super::REACH_HYSTERESIS } else { 0.0 }
    }
}

/// One attack: crits always land, ignore DEF and deal 1.4× max ATK; otherwise roll to hit,
/// then reduce the ATK roll by DEF% and VIT. The weapon's size modifier scales both. A hit
/// always does at least 1.
pub fn roll_attack(attacker: &Combatant, defender: &Combatant, rng: &mut GameRng) -> HitOutcome {
    if rng.unit() * 100.0 < attacker.crit_percent {
        return HitOutcome::Crit(crit_damage(attacker, defender));
    }
    if rng.unit() >= hit_chance(attacker.hit, defender.flee) {
        return HitOutcome::Miss;
    }
    HitOutcome::Hit(roll_hit_damage(attacker, defender, rng))
}

/// A critical blow's damage: 1.4× max ATK, through any DEF, scaled by size.
pub fn crit_damage(attacker: &Combatant, defender: &Combatant) -> i32 {
    let size = attacker.weapon.size_modifier(defender.size);
    ((attacker.atk_max as f32 * 1.4 * size).round() as i32).max(1)
}

/// A normal hit's damage: an ATK roll scaled by size, reduced by DEF% and VIT, at least 1.
pub fn roll_hit_damage(attacker: &Combatant, defender: &Combatant, rng: &mut GameRng) -> i32 {
    let size = attacker.weapon.size_modifier(defender.size);
    let atk = rng.range_i32(attacker.atk_min, attacker.atk_max) as f32 * size;
    let reduced = (atk * (100 - defender.def.clamp(0, 99)) as f32 / 100.0).round() as i32;
    (reduced - defender.vit_def).max(1)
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

    const DAGGER: Option<Weapon> = Some(Weapon {
        kind: WeaponKind::Dagger,
        atk: 3,
    });

    #[test]
    fn derived_numbers() {
        assert_eq!(status_atk(&NOVICE), 3 + 1); // STR, DEX / 5
        assert_eq!(status_atk(&Stats { str: 25, ..NOVICE }), 25 + 4 + 1);
        assert_eq!(max_hp(&NOVICE, Job::Novice), 42);
        // Swordmen grow more HP than Mages, Mages far more SP.
        let level_30 = Stats { level: 30, ..NOVICE };
        assert!(max_hp(&level_30, Job::Swordman) > max_hp(&level_30, Job::Mage));
        assert_eq!(max_sp(&level_30, Job::Novice), 40);
        assert_eq!(max_sp(&level_30, Job::Mage), 191);
        assert_eq!(matk(&Stats { int: 35, ..NOVICE }), (35 + 25, 35 + 49));
        let c = Combatant::for_player(&NOVICE, DAGGER);
        assert_eq!((c.atk_min, c.atk_max), (6, 8));
        assert_eq!((c.hit, c.flee, c.vit_def), (6, 6, 2));
    }

    #[test]
    fn weapons_change_speed_reach_and_the_stat_behind_atk() {
        let archer = Stats {
            str: 1,
            dex: 20,
            ..NOVICE
        };
        let bow = Combatant::for_player(
            &archer,
            Some(Weapon {
                kind: WeaponKind::Bow,
                atk: 15,
            }),
        );
        let sword = Combatant::for_player(
            &archer,
            Some(Weapon {
                kind: WeaponKind::Sword,
                atk: 15,
            }),
        );
        // DEX 20 counts fully for the bow, a fifth for the sword.
        assert!(bow.atk_max > sword.atk_max + 15, "{bow:?} {sword:?}");
        assert_eq!(bow.range, BOW_RANGE);
        assert_eq!(sword.range, super::super::MELEE_RANGE);
        // A sword swings slower than a dagger or bare hands.
        let dagger = Combatant::for_player(&archer, DAGGER);
        let fists = Combatant::for_player(&archer, None);
        assert!(sword.attack_delay > dagger.attack_delay && dagger.attack_delay > fists.attack_delay);
    }

    #[test]
    fn size_scales_damage() {
        let mut rng = GameRng::seeded(5);
        let dagger = Combatant {
            crit_percent: 100.0,
            ..Combatant::for_player(
                &NOVICE,
                Some(Weapon {
                    kind: WeaponKind::Dagger,
                    atk: 50,
                }),
            )
        };
        let target = |size| Combatant {
            size,
            ..Combatant::for_player(&NOVICE, None)
        };
        let mut crit = |size| roll_attack(&dagger, &target(size), &mut rng).damage();
        let full = dagger.atk_max as f32 * 1.4;
        // Daggers: 100% small, 75% medium, 50% large.
        assert_eq!(crit(Size::Small), full.round() as i32);
        assert_eq!(crit(Size::Medium), (full * 0.75).round() as i32);
        assert_eq!(crit(Size::Large), (full * 0.5).round() as i32);
    }

    #[test]
    fn aspd_maps_to_attack_delay() {
        assert!((attack_delay(150.0) - 1.0).abs() < 1e-6);
        assert!((attack_delay(190.0) - 0.2).abs() < 1e-6);
        assert_eq!(
            aspd(
                185.0,
                &Stats {
                    agi: 99,
                    dex: 99,
                    ..NOVICE
                }
            ),
            190.0
        );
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
        let always_crit = Combatant {
            crit_percent: 100.0,
            ..Combatant::for_player(&NOVICE, DAGGER)
        };
        // A small wall: the dagger hits it at full strength.
        let wall = Combatant {
            def: 99,
            vit_def: 50,
            size: Size::Small,
            ..always_crit
        };
        assert_eq!(roll_attack(&always_crit, &wall, &mut rng), HitOutcome::Crit(11));

        // Even a sure-fire attacker misses 5% of the time; every hit does the 1-damage minimum.
        let weak = Combatant {
            crit_percent: 0.0,
            hit: 100,
            ..always_crit
        };
        let outcomes: Vec<_> = (0..200).map(|_| roll_attack(&weak, &wall, &mut rng)).collect();
        assert!(
            outcomes
                .iter()
                .all(|&o| o == HitOutcome::Hit(1) || o == HitOutcome::Miss)
        );
        assert!(outcomes.iter().filter(|&&o| o == HitOutcome::Miss).count() < 25);
    }

    #[test]
    fn misses_follow_hit_chance() {
        let mut rng = GameRng::seeded(9);
        let attacker = Combatant {
            crit_percent: 0.0,
            hit: 10,
            ..Combatant::for_player(&NOVICE, DAGGER)
        };
        let defender = Combatant { flee: 10, ..attacker };
        let misses = (0..10_000)
            .filter(|_| roll_attack(&attacker, &defender, &mut rng) == HitOutcome::Miss)
            .count();
        assert!((1700..2300).contains(&misses), "expected ~20% misses, got {misses}");
    }
}
