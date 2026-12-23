//! Every skill: the Novice's three and the six first classes' (RO pre-renewal). Where the game
//! lacks a system the skill leans on, it's simplified: there are no elements (the bolts are plain
//! magic), no zeny (Mammonite costs SP), and no carts.
//!
//! The table holds what the skill window shows; the numbers that change with the skill's level
//! (SP, cast time, delay, range, power) are the methods below it.

use serde::{Deserialize, Serialize};

use bevy::prelude::*;

use crate::combat::element::Element;
use crate::progression::tables::Job;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Reflect, Serialize, Deserialize)]
pub enum SkillId {
    // Novice
    BasicSkill,
    FirstAid,
    PlayDead,
    // Swordman
    SwordMastery,
    IncreaseHpRecovery,
    Bash,
    MagnumBreak,
    // Mage
    IncreaseSpRecovery,
    FireBolt,
    ColdBolt,
    LightningBolt,
    NapalmBeat,
    // Archer
    OwlsEye,
    VulturesEye,
    DoubleStrafe,
    ArrowShower,
    // Acolyte
    Heal,
    DivineProtection,
    Blessing,
    IncreaseAgi,
    // Merchant
    EnlargeWeightLimit,
    Mammonite,
    LoudExclamation,
    // Thief
    DoubleAttack,
    ImproveDodge,
    Steal,
    Envenom,
    BackSlide,
    Hiding,
    ShadowStep,
    BackStab,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SkillKind {
    /// Always on once learned.
    Passive,
    /// Used from the hotbar.
    Active,
}

/// How a skill is learned.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Learning {
    /// With skill points, one level at a time.
    Points,
    /// From an NPC (RO's quest skills, which cost no skill points).
    Quest { teacher: &'static str },
}

/// What an active skill is used on.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Target {
    /// Yourself (heals, buffs, Play Dead), or the ground around you (Magnum Break).
    Caster,
    /// A monster within range: the current target, or the nearest one ahead. Out of range, the
    /// character walks up first.
    Enemy,
}

pub struct SkillDef {
    pub id: SkillId,
    pub name: &'static str,
    /// The id dialogue files and `--learn` use, e.g. "first_aid".
    pub key: &'static str,
    /// Whose skill it is (Novice skills stay with every class).
    pub job: Job,
    pub max_level: u8,
    pub kind: SkillKind,
    pub learning: Learning,
    pub target: Target,
    /// Other skills (and the level) needed before the first level can be learned.
    pub requires: &'static [(SkillId, u8)],
    pub description: &'static str,
}

const fn active(
    id: SkillId,
    name: &'static str,
    key: &'static str,
    job: Job,
    max_level: u8,
    target: Target,
    requires: &'static [(SkillId, u8)],
    description: &'static str,
) -> SkillDef {
    SkillDef {
        id,
        name,
        key,
        job,
        max_level,
        kind: SkillKind::Active,
        learning: Learning::Points,
        target,
        requires,
        description,
    }
}

const fn passive(
    id: SkillId,
    name: &'static str,
    key: &'static str,
    job: Job,
    max_level: u8,
    requires: &'static [(SkillId, u8)],
    description: &'static str,
) -> SkillDef {
    SkillDef {
        id,
        name,
        key,
        job,
        max_level,
        kind: SkillKind::Passive,
        learning: Learning::Points,
        target: Target::Caster,
        requires,
        description,
    }
}

use SkillId::*;
use Target::{Caster, Enemy};

#[rustfmt::skip]
pub const SKILLS: [SkillDef; 31] = [
    passive(BasicSkill, "Basic Skill", "basic_skill", Job::Novice, 9, &[],
        "Level 3: sit down (Insert / X) to recover HP and SP twice as fast. Level 9: ready to change jobs."),
    SkillDef { learning: Learning::Quest { teacher: "the Healer" },
        ..active(FirstAid, "First Aid", "first_aid", Job::Novice, 1, Caster, &[], "Patch yourself up: restores 5 HP.") },
    SkillDef { learning: Learning::Quest { teacher: "the Guide" },
        ..active(PlayDead, "Play Dead", "play_dead", Job::Novice, 1, Caster, &[],
            "Lie still: monsters lose interest and can't hit you, but you can't move. Use it again to get up.") },

    passive(SwordMastery, "Sword Mastery", "sword_mastery", Job::Swordman, 10, &[],
        "+4 ATK per level with daggers and swords."),
    passive(IncreaseHpRecovery, "Increase HP Recovery", "increase_hp_recovery", Job::Swordman, 10, &[],
        "Natural HP recovery restores 5 HP and 0.2% of max HP more per level."),
    active(Bash, "Bash", "bash", Job::Swordman, 10, Enemy, &[],
        "A heavy blow: 130% ATK at level 1, +30% per level, and HIT +5% per level."),
    active(MagnumBreak, "Magnum Break", "magnum_break", Job::Swordman, 10, Caster, &[(Bash, 5)],
        "A fiery burst around you: 120% ATK at level 1, +20% per level, to every monster within 2 cells."),

    passive(IncreaseSpRecovery, "Increase SP Recovery", "increase_sp_recovery", Job::Mage, 10, &[],
        "Natural SP recovery restores 3 SP per level more."),
    active(FireBolt, "Fire Bolt", "fire_bolt", Job::Mage, 10, Enemy, &[],
        "Calls down one bolt of fire per level, each a full MATK hit. Cast time 0.7 s per level."),
    active(ColdBolt, "Cold Bolt", "cold_bolt", Job::Mage, 10, Enemy, &[],
        "Calls down one icicle per level, each a full MATK hit. Cast time 0.7 s per level."),
    active(LightningBolt, "Lightning Bolt", "lightning_bolt", Job::Mage, 10, Enemy, &[],
        "Calls down one lightning strike per level, each a full MATK hit. Cast time 0.7 s per level."),
    active(NapalmBeat, "Napalm Beat", "napalm_beat", Job::Mage, 10, Enemy, &[],
        "A ghostly blast on the target and everything within 1.5 cells: 80% MATK at level 1, +10% per level."),

    passive(OwlsEye, "Owl's Eye", "owls_eye", Job::Archer, 10, &[], "+1 DEX per level."),
    passive(VulturesEye, "Vulture's Eye", "vultures_eye", Job::Archer, 10, &[(OwlsEye, 3)],
        "With a bow: +0.5 cells of range and +1 HIT per level."),
    active(DoubleStrafe, "Double Strafe", "double_strafe", Job::Archer, 10, Enemy, &[],
        "Two arrows at once, each 110% ATK at level 1, +10% per level. Needs a bow."),
    active(ArrowShower, "Arrow Shower", "arrow_shower", Job::Archer, 10, Enemy, &[(DoubleStrafe, 5)],
        "Rains arrows on the target and everything within 1.5 cells: 80% ATK, +5% per level. Needs a bow."),

    active(Heal, "Heal", "heal", Job::Acolyte, 10, Caster, &[],
        "Restores (base level + INT) / 8 x (4 + 8 x level) HP."),
    passive(DivineProtection, "Divine Protection", "divine_protection", Job::Acolyte, 10, &[],
        "Blunts monsters' blows: 3 less damage per level."),
    active(Blessing, "Blessing", "blessing", Job::Acolyte, 10, Caster, &[(DivineProtection, 5)],
        "STR, DEX and INT +1 per level for 60 s, +20 s per level."),
    active(IncreaseAgi, "Increase AGI", "increase_agi", Job::Acolyte, 10, Caster, &[(Heal, 3)],
        "AGI +3 at level 1 (+1 per level) and 25% faster walking, for 60 s, +20 s per level."),

    passive(EnlargeWeightLimit, "Enlarge Weight Limit", "enlarge_weight_limit", Job::Merchant, 10, &[],
        "Carry 200 more weight per level."),
    active(Mammonite, "Mammonite", "mammonite", Job::Merchant, 10, Enemy, &[],
        "A strike worth its weight: 150% ATK at level 1, +50% per level. (RO charges zeny; here it costs SP.)"),
    active(LoudExclamation, "Loud Exclamation", "loud_exclamation", Job::Merchant, 1, Caster, &[],
        "A rousing shout: STR +4 for 300 s."),

    passive(DoubleAttack, "Double Attack", "double_attack", Job::Thief, 10, &[],
        "With a dagger, a 5% chance per level for a swing to hit twice."),
    passive(ImproveDodge, "Improve Dodge", "improve_dodge", Job::Thief, 10, &[], "+3 FLEE per level."),
    active(Steal, "Steal", "steal", Job::Thief, 10, Enemy, &[],
        "Lift an item the monster would drop: 10% chance at level 1, +6% per level. Once per monster."),
    active(Envenom, "Envenom", "envenom", Job::Thief, 10, Enemy, &[],
        "A poisoned strike: normal ATK plus 15 damage per level (Poison element)."),
    active(BackSlide, "Back Slide", "back_slide", Job::Thief, 1, Caster, &[],
        "Leap five cells back in an instant, away from where you face: out of a fight, into the grass."),
    active(Hiding, "Hiding", "hiding", Job::Thief, 10, Caster, &[(Steal, 2)],
        "Hide where you stand: monsters can't see you, unless they detect hiding (demons do). Drains 1 SP every 3 s, +0.5 s per level. Moving or attacking ends it; so does using it again."),
    active(ShadowStep, "Shadow Step", "shadow_step", Job::Thief, 1, Enemy, &[(Hiding, 1)],
        "From tall grass or hiding, step out of the shadows right behind a monster up to 7 cells away, still unseen for a moment."),
    active(BackStab, "Back Stab", "back_stab", Job::Thief, 10, Enemy, &[(DoubleAttack, 2)],
        "Strike from behind a monster: 340% ATK at level 1, +40% per level, and sure to hit. From cover it's an ambush as well."),
];

impl SkillId {
    #[rustfmt::skip]
    pub const ALL: [SkillId; 31] = [
        BasicSkill, FirstAid, PlayDead,
        SwordMastery, IncreaseHpRecovery, Bash, MagnumBreak,
        IncreaseSpRecovery, FireBolt, ColdBolt, LightningBolt, NapalmBeat,
        OwlsEye, VulturesEye, DoubleStrafe, ArrowShower,
        Heal, DivineProtection, Blessing, IncreaseAgi,
        EnlargeWeightLimit, Mammonite, LoudExclamation,
        DoubleAttack, ImproveDodge, Steal, Envenom,
        BackSlide, Hiding, ShadowStep, BackStab,
    ];

    pub fn def(self) -> &'static SkillDef {
        &SKILLS[self as usize]
    }

    /// The skill a dialogue file (or `--learn`) names.
    pub fn from_key(key: &str) -> Option<Self> {
        SKILLS.iter().find(|s| s.key == key).map(|s| s.id)
    }

    /// The skills of a class, in the order the skill window lists them.
    pub fn of(job: Job) -> impl Iterator<Item = SkillId> {
        Self::ALL.into_iter().filter(move |id| id.def().job == job)
    }

    /// SP it costs at `level`.
    pub fn sp(self, level: u8) -> i32 {
        let level = i32::from(level.max(1));
        match self {
            FirstAid => 3,
            PlayDead => 5,
            Bash => {
                if level <= 5 {
                    8
                } else {
                    15
                }
            }
            MagnumBreak => 30,
            FireBolt | ColdBolt | LightningBolt => 10 + 2 * level,
            NapalmBeat => 6 + 3 * ((level + 2) / 3),
            DoubleStrafe => 12,
            ArrowShower => 15,
            Heal => 10 + 3 * level,
            Blessing => 24 + 4 * level,
            IncreaseAgi => 15 + 3 * level,
            Mammonite => 5,
            LoudExclamation => 8,
            Steal => 10,
            Envenom => 12,
            BackSlide => 7,
            Hiding => 10,
            ShadowStep => 14,
            BackStab => 16,
            _ => 0,
        }
    }

    /// Seconds of casting before it goes off (0: at once). Moving or being hit interrupts it.
    pub fn cast_time(self, level: u8) -> f32 {
        match self {
            FireBolt | ColdBolt | LightningBolt => 0.7 * f32::from(level.max(1)),
            NapalmBeat => 1.0,
            IncreaseAgi => 1.0,
            _ => 0.0,
        }
    }

    /// Seconds after using it before any skill can be used again.
    pub fn delay(self, level: u8) -> f32 {
        match self {
            MagnumBreak => 2.0,
            FireBolt | ColdBolt | LightningBolt => 0.8 + 0.2 * f32::from(level.max(1)),
            NapalmBeat | ArrowShower | Heal | Blessing | IncreaseAgi | LoudExclamation | Steal => 1.0,
            FirstAid | PlayDead | BackSlide | Hiding | BackStab => 0.5,
            ShadowStep => 0.8,
            _ => 0.3,
        }
    }

    /// How far (cells) the target may be; `weapon_range` is the character's reach.
    pub fn range(self, weapon_range: f32) -> f32 {
        match self {
            FireBolt | ColdBolt | LightningBolt | NapalmBeat => 9.0,
            ShadowStep => 7.0,
            // A stab from behind is always up close, even with a bow in hand.
            BackStab => crate::combat::MELEE_RANGE,
            _ => weapon_range,
        }
    }

    /// Radius (cells) of an area skill's blast, around the target or the caster.
    pub fn area(self) -> Option<f32> {
        match self {
            MagnumBreak => Some(2.0),
            NapalmBeat | ArrowShower => Some(1.5),
            _ => None,
        }
    }

    /// Damage as a share of ATK (physical) or MATK (magic) per hit, at `level`.
    pub fn power(self, level: u8) -> f32 {
        let level = f32::from(level.max(1));
        match self {
            Bash => 1.0 + 0.3 * level,
            MagnumBreak => 1.0 + 0.2 * level,
            NapalmBeat => 0.7 + 0.1 * level,
            DoubleStrafe => 1.0 + 0.1 * level,
            ArrowShower => 0.75 + 0.05 * level,
            Mammonite => 1.0 + 0.5 * level,
            BackStab => 3.0 + 0.4 * level,
            _ => 1.0,
        }
    }

    /// Hits it lands on each target.
    pub fn hits(self, level: u8) -> u8 {
        match self {
            FireBolt | ColdBolt | LightningBolt => level.max(1),
            DoubleStrafe => 2,
            _ => 1,
        }
    }

    /// Whether its damage is magic (MATK, always hits) rather than a weapon blow.
    pub fn magic(self) -> bool {
        matches!(self, FireBolt | ColdBolt | LightningBolt | NapalmBeat)
    }

    /// Whether it needs a bow in hand.
    pub fn needs_bow(self) -> bool {
        matches!(self, DoubleStrafe | ArrowShower)
    }

    /// The element its damage carries (a weapon blow is Neutral).
    pub fn element(self) -> Element {
        match self {
            FireBolt | MagnumBreak => Element::Fire,
            ColdBolt => Element::Water,
            LightningBolt => Element::Wind,
            NapalmBeat => Element::Ghost,
            Envenom => Element::Poison,
            Heal => Element::Holy,
            _ => Element::Neutral,
        }
    }

    /// Only from behind the target (Back Stab), which also makes it sure to hit.
    pub fn needs_behind(self) -> bool {
        self == BackStab
    }

    /// Only from cover: tall grass or hiding (Shadow Step).
    pub fn needs_cover(self) -> bool {
        self == ShadowStep
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_table_is_in_enum_order_with_unique_keys() {
        for (i, id) in SkillId::ALL.iter().enumerate() {
            assert_eq!(*id as usize, i);
            assert_eq!(id.def().id, *id, "{}", id.def().name);
            assert_eq!(SkillId::from_key(id.def().key), Some(*id));
        }
    }

    #[test]
    fn every_first_class_has_skills_and_prerequisites_stay_in_class() {
        for job in Job::FIRST_CLASSES {
            assert!(SkillId::of(job).count() >= 3, "{job:?}");
        }
        for id in SkillId::ALL {
            for (needed, level) in id.def().requires {
                assert_eq!(needed.def().job, id.def().job);
                assert!(*level <= needed.def().max_level);
            }
        }
    }

    #[test]
    fn level_numbers() {
        assert_eq!((Bash.sp(5), Bash.sp(6)), (8, 15));
        assert_eq!(FireBolt.hits(4), 4);
        assert!((FireBolt.cast_time(10) - 7.0).abs() < 1e-6);
        assert!((Bash.power(10) - 4.0).abs() < 1e-6);
        assert_eq!(NapalmBeat.sp(1), 9);
        assert_eq!(NapalmBeat.sp(10), 18);
    }
}
