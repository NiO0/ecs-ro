//! Buffs (timed skill effects: Blessing, Increase AGI, Loud Exclamation) and passive skills, and
//! how both change a character's numbers:
//!
//! - [`effective_stats`]: base stats plus buffs and stat passives (Owl's Eye). The status window
//!   shows the difference as "+N".
//! - [`apply_passives`]: what passive skills add to the fight numbers (Sword Mastery's ATK,
//!   Vulture's Eye's range and HIT, Improve Dodge's FLEE, Divine Protection, Double Attack).
//! - [`walk_speed_factor`], [`carry_bonus`], [`hp_regen_bonus`], [`sp_regen_bonus`].

use bevy::prelude::*;
use serde::{Deserialize, Serialize};

use super::{SkillId, Skills};
use crate::combat::formulas::{Combatant, Stats, WeaponKind};
use crate::message_log::LogMessage;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum BuffKind {
    Blessing,
    IncreaseAgi,
    LoudExclamation,
}

impl BuffKind {
    pub fn name(self) -> &'static str {
        match self {
            BuffKind::Blessing => "Blessing",
            BuffKind::IncreaseAgi => "Increase AGI",
            BuffKind::LoudExclamation => "Loud Exclamation",
        }
    }

    /// The skill whose icon stands for it.
    pub fn skill(self) -> SkillId {
        match self {
            BuffKind::Blessing => SkillId::Blessing,
            BuffKind::IncreaseAgi => SkillId::IncreaseAgi,
            BuffKind::LoudExclamation => SkillId::LoudExclamation,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Buff {
    pub kind: BuffKind,
    pub level: u8,
    pub remaining: f32,
    pub total: f32,
}

/// The buffs on a character. Casting one again replaces it (refreshing the time).
#[derive(Component, Default, Clone, Debug, PartialEq)]
pub struct Buffs(pub Vec<Buff>);

impl Buffs {
    pub fn add(&mut self, kind: BuffKind, level: u8, seconds: f32) {
        self.0.retain(|b| b.kind != kind);
        self.0.push(Buff {
            kind,
            level,
            remaining: seconds,
            total: seconds,
        });
    }

    pub fn level(&self, kind: BuffKind) -> Option<u8> {
        self.0.iter().find(|b| b.kind == kind).map(|b| b.level)
    }
}

/// Counts buffs down; the player hears about the ones that wear off.
pub fn tick_buffs(
    time: Res<Time>,
    mut owners: Query<(&mut Buffs, Has<crate::player::Player>)>,
    mut log: MessageWriter<LogMessage>,
) {
    for (mut buffs, is_player) in &mut owners {
        if buffs.0.is_empty() {
            continue;
        }
        let dt = time.delta_secs();
        for buff in &mut buffs.0 {
            buff.remaining -= dt;
        }
        let worn_off: Vec<BuffKind> = buffs.0.iter().filter(|b| b.remaining <= 0.0).map(|b| b.kind).collect();
        if !worn_off.is_empty() {
            buffs.0.retain(|b| b.remaining > 0.0);
            if is_player {
                for kind in worn_off {
                    log.write(LogMessage::info(format!("{} has worn off.", kind.name())));
                }
            }
        }
    }
}

/// Base stats with buffs and stat passives added.
pub fn effective_stats(base: &Stats, skills: &Skills, buffs: &Buffs) -> Stats {
    let mut s = *base;
    s.dex += i32::from(skills.level(SkillId::OwlsEye));
    if let Some(level) = buffs.level(BuffKind::Blessing) {
        let level = i32::from(level);
        s.str += level;
        s.dex += level;
        s.int += level;
    }
    if let Some(level) = buffs.level(BuffKind::IncreaseAgi) {
        s.agi += 2 + i32::from(level);
    }
    if buffs.level(BuffKind::LoudExclamation).is_some() {
        s.str += 4;
    }
    s
}

/// What passive skills add to the numbers a fight uses.
pub fn apply_passives(c: &mut Combatant, skills: &Skills) {
    let level = |id| i32::from(skills.level(id));
    if matches!(c.weapon, WeaponKind::Dagger | WeaponKind::Sword) {
        let bonus = 4 * level(SkillId::SwordMastery);
        c.atk_min += bonus;
        c.atk_max += bonus;
    }
    if c.weapon == WeaponKind::Bow {
        c.range += 0.5 * level(SkillId::VulturesEye) as f32;
        c.hit += level(SkillId::VulturesEye);
    }
    c.flee += 3 * level(SkillId::ImproveDodge);
    c.vit_def += 3 * level(SkillId::DivineProtection);
    if c.weapon == WeaponKind::Dagger {
        c.double_attack = 0.05 * level(SkillId::DoubleAttack) as f32;
    }
}

/// How much faster than usual the character walks (Increase AGI: 25%).
pub fn walk_speed_factor(buffs: &Buffs) -> f32 {
    if buffs.level(BuffKind::IncreaseAgi).is_some() {
        1.25
    } else {
        1.0
    }
}

/// Extra weight the character can carry (Enlarge Weight Limit).
pub fn carry_bonus(skills: &Skills) -> u32 {
    200 * u32::from(skills.level(SkillId::EnlargeWeightLimit))
}

/// Extra HP each natural recovery tick restores (Increase HP Recovery).
pub fn hp_regen_bonus(skills: &Skills, max_hp: i32) -> i32 {
    let level = i32::from(skills.level(SkillId::IncreaseHpRecovery));
    5 * level + max_hp * level / 500
}

/// Extra SP each natural recovery tick restores (Increase SP Recovery).
pub fn sp_regen_bonus(skills: &Skills) -> i32 {
    3 * i32::from(skills.level(SkillId::IncreaseSpRecovery))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::combat::formulas::Weapon;

    const BASE: Stats = Stats {
        level: 20,
        str: 10,
        agi: 10,
        vit: 10,
        int: 10,
        dex: 10,
        luk: 10,
    };

    #[test]
    fn buffs_and_owls_eye_raise_stats() {
        let mut skills = Skills::default();
        skills.set(SkillId::OwlsEye, 4);
        let mut buffs = Buffs::default();
        buffs.add(BuffKind::Blessing, 3, 60.0);
        buffs.add(BuffKind::IncreaseAgi, 5, 60.0);
        let s = effective_stats(&BASE, &skills, &buffs);
        assert_eq!((s.str, s.agi, s.int, s.dex), (13, 17, 13, 17));
        // Casting it again replaces, not stacks.
        buffs.add(BuffKind::Blessing, 1, 60.0);
        assert_eq!(effective_stats(&BASE, &skills, &buffs).str, 11);
        assert!((walk_speed_factor(&buffs) - 1.25).abs() < 1e-6);
    }

    #[test]
    fn passives_change_the_fight_numbers() {
        let mut skills = Skills::default();
        skills.set(SkillId::SwordMastery, 10);
        skills.set(SkillId::DoubleAttack, 4);
        skills.set(SkillId::ImproveDodge, 2);
        let sword = Combatant::for_player(
            &BASE,
            Some(Weapon {
                kind: WeaponKind::Sword,
                atk: 25,
            }),
        );
        let mut c = sword;
        apply_passives(&mut c, &skills);
        assert_eq!(c.atk_min, sword.atk_min + 40);
        assert_eq!(c.flee, sword.flee + 6);
        assert_eq!(c.double_attack, 0.0); // swords don't double attack
        let mut dagger = Combatant::for_player(
            &BASE,
            Some(Weapon {
                kind: WeaponKind::Dagger,
                atk: 17,
            }),
        );
        apply_passives(&mut dagger, &skills);
        assert!((dagger.double_attack - 0.2).abs() < 1e-6);
    }
}
