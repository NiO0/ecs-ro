//! EXP tables and classes, modelled on RO pre-renewal: the base table (Novices and first
//! classes share it), the Novice and first-class job tables, and what tells the classes apart
//! (HP and SP growth, the weapons they may use). Entry `n - 1` of a table is the EXP needed to
//! go from level `n` to `n + 1`.

use bevy::prelude::*;
use serde::{Deserialize, Serialize};

use crate::combat::formulas::WeaponKind;

pub const MAX_BASE_LEVEL: i32 = 99;

#[rustfmt::skip]
const BASE_EXP: [u64; 98] = [
    9, 16, 25, 36, 77, 112, 153, 200, 253, 320,
    385, 490, 585, 700, 830, 970, 1_120, 1_260, 1_420, 1_620,
    1_860, 1_990, 2_240, 2_504, 2_950, 3_426, 3_934, 4_474, 6_889, 7_995,
    9_174, 10_425, 11_748, 13_967, 15_775, 17_678, 19_677, 21_773, 30_543, 34_212,
    38_065, 42_102, 46_323, 53_026, 58_419, 64_041, 69_892, 75_973, 102_468, 115_254,
    128_692, 142_784, 157_528, 178_184, 196_300, 215_198, 234_879, 255_341, 330_188, 365_914,
    403_224, 442_116, 482_590, 536_948, 585_191, 635_278, 687_211, 740_988, 925_400, 1_473_746,
    1_594_058, 1_718_928, 1_848_355, 1_982_340, 2_230_113, 2_386_162, 2_547_417, 2_713_878, 3_206_160, 3_681_024,
    4_022_472, 4_377_024, 4_744_680, 5_125_440, 5_767_272, 6_204_000, 6_655_464, 7_121_664, 7_602_600, 9_738_720,
    11_649_960, 13_643_520, 18_339_300, 23_836_800, 35_658_000, 48_687_000, 58_135_000, 99_999_999,
];

const NOVICE_JOB_EXP: [u64; 9] = [10, 18, 28, 40, 91, 151, 205, 268, 340];

#[rustfmt::skip]
const FIRST_CLASS_JOB_EXP: [u64; 49] = [
    30, 43, 58, 76, 116, 180, 220, 272, 336, 520,
    604, 699, 802, 948, 1_125, 1_668, 1_937, 2_226, 3_040, 3_988,
    5_564, 6_272, 7_021, 9_114, 11_473, 15_290, 16_891, 18_570, 23_229, 28_359,
    36_478, 39_716, 43_088, 52_417, 62_495, 78_160, 84_175, 90_404, 107_611, 125_915,
    153_941, 191_781, 204_351, 248_352, 286_212, 386_371, 409_795, 482_092, 509_596,
];

/// A character's class. Everyone starts a Novice; at job level 10, with Basic Skill 9, a Novice
/// can change to one of the six first classes (`Progress::change_job`).
#[derive(Reflect, Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum Job {
    #[default]
    Novice,
    Swordman,
    Mage,
    Archer,
    Acolyte,
    Merchant,
    Thief,
}

/// The job level a Novice must reach to change class (with Basic Skill 9).
pub const JOB_CHANGE_LEVEL: u32 = 10;

impl Job {
    pub const FIRST_CLASSES: [Job; 6] = [
        Job::Swordman,
        Job::Mage,
        Job::Archer,
        Job::Acolyte,
        Job::Merchant,
        Job::Thief,
    ];

    pub fn name(self) -> &'static str {
        match self {
            Job::Novice => "Novice",
            Job::Swordman => "Swordman",
            Job::Mage => "Mage",
            Job::Archer => "Archer",
            Job::Acolyte => "Acolyte",
            Job::Merchant => "Merchant",
            Job::Thief => "Thief",
        }
    }

    /// The id dialogue files use, e.g. `ChangeJob("swordman")`.
    pub fn key(self) -> &'static str {
        match self {
            Job::Novice => "novice",
            Job::Swordman => "swordman",
            Job::Mage => "mage",
            Job::Archer => "archer",
            Job::Acolyte => "acolyte",
            Job::Merchant => "merchant",
            Job::Thief => "thief",
        }
    }

    pub fn from_key(key: &str) -> Option<Job> {
        std::iter::once(Job::Novice)
            .chain(Job::FIRST_CLASSES)
            .find(|job| job.key() == key)
    }

    pub fn max_job_level(self) -> u32 {
        self.job_table().len() as u32 + 1
    }

    fn job_table(self) -> &'static [u64] {
        match self {
            Job::Novice => &NOVICE_JOB_EXP,
            _ => &FIRST_CLASS_JOB_EXP,
        }
    }

    /// HP growth (RO's `HP_JOB_A`): each base level from 2 up adds `round(factor · level)` HP on
    /// top of the 5 everyone gets.
    pub fn hp_factor(self) -> f32 {
        match self {
            Job::Novice => 0.0,
            Job::Swordman => 0.7,
            Job::Mage => 0.3,
            Job::Archer => 0.5,
            Job::Acolyte => 0.4,
            Job::Merchant => 0.4,
            Job::Thief => 0.5,
        }
    }

    /// SP per base level.
    pub fn sp_per_level(self) -> i32 {
        match self {
            Job::Novice => 1,
            Job::Swordman => 2,
            Job::Mage => 6,
            Job::Archer => 2,
            Job::Acolyte => 5,
            Job::Merchant => 2,
            Job::Thief => 2,
        }
    }

    /// The weapons this class can take in hand. Novices may try anything (the training ground
    /// lends them every kind); the classes keep to RO's lists (of the kinds the game has).
    pub fn can_use(self, kind: WeaponKind) -> bool {
        use WeaponKind::*;
        match self {
            Job::Novice => true,
            Job::Swordman => matches!(kind, Unarmed | Dagger | Sword),
            Job::Mage => matches!(kind, Unarmed | Dagger | Rod),
            Job::Archer => matches!(kind, Unarmed | Dagger | Bow),
            Job::Acolyte => matches!(kind, Unarmed | Rod),
            Job::Merchant => matches!(kind, Unarmed | Dagger | Sword),
            Job::Thief => matches!(kind, Unarmed | Dagger | Sword | Bow),
        }
    }

    /// What the job master says about the class.
    pub fn summary(self) -> &'static str {
        match self {
            Job::Novice => "A beginner, learning the basics.",
            Job::Swordman => "Tough front-line fighter: the most HP, Bash and Magnum Break.",
            Job::Mage => "Caster of bolts from afar: the most SP, but fragile.",
            Job::Archer => "Shoots from a distance; DEX makes the arrows hit hard.",
            Job::Acolyte => "Heals and blesses: keeps a party standing.",
            Job::Merchant => "Strong and sturdy, carries more, hits hard with Mammonite.",
            Job::Thief => "Quick and evasive: double attacks with daggers, and steals.",
        }
    }
}

/// Base EXP needed to go from `level` to the next, or `None` at the top.
pub fn base_exp_to_next(level: i32) -> Option<u64> {
    BASE_EXP.get(usize::try_from(level - 1).ok()?).copied()
}

/// Job EXP needed to go from `job_level` to the next, or `None` at the top.
pub fn job_exp_to_next(job: Job, job_level: u32) -> Option<u64> {
    job.job_table()
        .get(usize::try_from(job_level).ok()?.checked_sub(1)?)
        .copied()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tables_cover_every_level() {
        assert_eq!(base_exp_to_next(1), Some(9));
        assert_eq!(base_exp_to_next(MAX_BASE_LEVEL - 1), Some(99_999_999));
        assert_eq!(base_exp_to_next(MAX_BASE_LEVEL), None);
        assert_eq!(base_exp_to_next(0), None);
        assert_eq!(job_exp_to_next(Job::Novice, 1), Some(10));
        assert_eq!(job_exp_to_next(Job::Novice, 9), Some(340));
        assert_eq!(job_exp_to_next(Job::Novice, Job::Novice.max_job_level()), None);
        // Each level takes at least as much as the one before.
        assert!(BASE_EXP.windows(2).all(|w| w[0] <= w[1]));
        assert!(FIRST_CLASS_JOB_EXP.windows(2).all(|w| w[0] <= w[1]));
        // First classes go to job level 50.
        assert_eq!(Job::Swordman.max_job_level(), 50);
        assert_eq!(job_exp_to_next(Job::Mage, 49), Some(509_596));
        assert_eq!(job_exp_to_next(Job::Mage, 50), None);
    }

    #[test]
    fn classes_have_keys_and_weapons() {
        for job in Job::FIRST_CLASSES {
            assert_eq!(Job::from_key(job.key()), Some(job));
        }
        assert!(Job::Archer.can_use(WeaponKind::Bow) && !Job::Swordman.can_use(WeaponKind::Bow));
        assert!(Job::Mage.can_use(WeaponKind::Rod) && !Job::Mage.can_use(WeaponKind::Sword));
        assert!(Job::Novice.can_use(WeaponKind::Bow));
    }
}
