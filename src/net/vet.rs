//! What the host makes of a guest's messages before acting on them. A guest's game moves its own
//! character, so its word is taken for where it stands and what it does, but only within the
//! rules: numbers that make sense, a spot in the level that can be stood on, skills the character
//! has learned, and targets within reach. A broken or altered game can't upset the host's world.

use bevy::prelude::*;

use super::protocol::PlayerState;
use crate::combat::Stats;
use crate::combat::formulas::MAX_STAT;
use crate::level::walk_grid::WalkGrid;
use crate::progression::tables::{Job, MAX_BASE_LEVEL};
use crate::skills::buffs::{BuffKind, Buffs};
use crate::skills::{SkillId, SkillKind, Skills};

/// How much further (cells) than the rules say a guest's blow may land: the two games' pictures
/// of a moving monster differ by the connection's lag, and a swing that has started lands even
/// if its target has stepped (or lunged) away.
const REACH_SLACK: f32 = 4.0;
/// Faster (cells per second) than anything moves: a Back Slide is 24.
const MAX_SPEED: f32 = 30.0;

/// A guest's report, put right: broken numbers, or a spot nobody can stand on, leave the
/// character where it was (`last`). None if there's nothing usable at all.
pub fn state(report: &PlayerState, last: Option<&PlayerState>, grid: Option<&WalkGrid>) -> Option<PlayerState> {
    let mut state = *report;
    let (pos, vel) = (Vec2::from(state.pos), Vec2::from(state.vel));
    let fine = pos.is_finite() && vel.is_finite() && grid.is_none_or(|grid| grid.is_walkable(WalkGrid::cell_at(pos)));
    if fine {
        state.vel = vel.clamp_length_max(MAX_SPEED).to_array();
    } else {
        state.pos = last?.pos;
        state.vel = [0.0; 2];
    }
    state.anim.speed = if state.anim.speed.is_finite() {
        state.anim.speed.clamp(0.1, 10.0)
    } else {
        1.0
    };
    state.max_hp = state.max_hp.max(1);
    state.hp = state.hp.min(state.max_hp);
    Some(state)
}

/// A hairstyle number within reason (one that doesn't exist shows no hair).
pub fn hair(style: u32) -> u32 {
    style.min(255)
}

/// Stats within what a character can reach.
pub fn stats(stats: &Stats) -> Stats {
    let stat = |value: i32| value.clamp(0, MAX_STAT);
    Stats {
        level: stats.level.clamp(1, MAX_BASE_LEVEL),
        str: stat(stats.str),
        agi: stat(stats.agi),
        vit: stat(stats.vit),
        int: stat(stats.int),
        dex: stat(stats.dex),
        luk: stat(stats.luk),
    }
}

/// The skills a guest says it has learned: only the Novice's and its class's, up to their
/// highest level.
pub fn skills(learned: &[(SkillId, u8)], job: Job) -> Skills {
    let mut skills = Skills::default();
    for &(id, level) in learned {
        if [Job::Novice, job].contains(&id.def().job) {
            skills.set(id, level);
        }
    }
    skills
}

/// The buffs a guest says are on it: only ones its skills can cast. The guest's game counts them
/// down and says when they end.
pub fn buffs(active: &[(BuffKind, u8)], skills: &Skills) -> Buffs {
    let mut buffs = Buffs::default();
    for &(kind, level) in active {
        let level = level.min(skills.level(kind.skill()));
        if level > 0 {
            buffs.add(kind, level, f32::INFINITY);
        }
    }
    buffs
}

/// Whether a character at `from` could land a blow of this range on something at `to`.
pub fn in_reach(from: Vec2, to: Vec2, range: f32) -> bool {
    from.distance(to) <= range + REACH_SLACK
}

/// The level a skill goes off at: no higher than the guest has learned it. None if they haven't,
/// or it isn't one to use.
pub fn skill_level(skills: &Skills, skill: SkillId, level: u8) -> Option<u8> {
    let level = level.min(skills.level(skill));
    (level > 0 && skill.def().kind == SkillKind::Active).then_some(level)
}

/// The item in a guest's hand, if it's one of the game's.
pub fn weapon(path: Option<String>) -> Option<String> {
    path.filter(|path| game_file(path, "items/", ".item.ron"))
}

/// Whether a guest may lead the party to the level at `path`: one of those `known` here (all of
/// the game's, if the list couldn't be read).
pub fn level(path: &str, known: &[String]) -> bool {
    game_file(path, "levels/", ".level.ron") && (known.is_empty() || known.iter().any(|k| k == path))
}

/// Whether `path` could be one of the game's own files of this kind, e.g. an item
/// (`items/knife.item.ron`): nothing outside the folder, and no web address.
fn game_file(path: &str, folder: &str, ending: &str) -> bool {
    let plain = |c: char| c.is_ascii_alphanumeric() || matches!(c, '/' | '_' | '-' | '.');
    path.starts_with(folder) && path.ends_with(ending) && path.chars().all(plain) && !path.contains("..")
}

#[cfg(test)]
mod tests {
    use super::super::protocol::AnimSync;
    use super::*;

    const REPORT: PlayerState = PlayerState {
        pos: [2.5, 2.5],
        vel: [6.0, 0.0],
        facing: 0,
        anim: AnimSync {
            name: 0,
            speed: 1.0,
            swings: 0,
        },
        hp: 30,
        max_hp: 40,
        dead: false,
        hidden: false,
        level: 5,
        job_level: 3,
    };

    #[test]
    fn a_bad_position_leaves_the_guest_where_it_was() {
        let mut grid = WalkGrid::new(IVec2::ZERO, IVec2::splat(10));
        grid.block(IVec2::new(7, 7));
        assert_eq!(state(&REPORT, None, Some(&grid)), Some(REPORT), "a good report passes");
        for pos in [[f32::NAN, 1.0], [1.0, f32::INFINITY], [7.5, 7.5], [500.0, 2.0]] {
            let bad = PlayerState { pos, hp: 12, ..REPORT };
            let kept = state(&bad, Some(&REPORT), Some(&grid)).unwrap();
            assert_eq!((kept.pos, kept.vel), (REPORT.pos, [0.0; 2]), "{pos:?}");
            assert_eq!(kept.hp, 12, "the rest of the report still counts");
            assert_eq!(state(&bad, None, Some(&grid)), None, "{pos:?}: nowhere to put it");
        }
    }

    #[test]
    fn odd_numbers_are_put_right() {
        let mut odd = PlayerState {
            vel: [1e9, 0.0],
            hp: 9999,
            ..REPORT
        };
        odd.anim.speed = f32::NAN;
        let fixed = state(&odd, None, None).unwrap();
        assert_eq!((fixed.vel, fixed.hp, fixed.anim.speed), ([MAX_SPEED, 0.0], 40, 1.0));
        let huge = Stats {
            level: 5000,
            str: 5000,
            agi: -3,
            vit: 5,
            int: 5,
            dex: 5,
            luk: 5,
        };
        let sane = stats(&huge);
        assert_eq!(
            (sane.level, sane.str, sane.agi, sane.vit),
            (MAX_BASE_LEVEL, MAX_STAT, 0, 5)
        );
    }

    #[test]
    fn skills_and_buffs_are_only_what_the_class_can_learn() {
        let claimed = [(SkillId::Bash, 200), (SkillId::FireBolt, 10), (SkillId::FirstAid, 1)];
        let known = skills(&claimed, Job::Swordman);
        assert_eq!(known.level(SkillId::Bash), SkillId::Bash.def().max_level);
        assert_eq!(known.level(SkillId::FireBolt), 0, "a Mage's");
        assert!(known.knows(SkillId::FirstAid));

        let acolyte = skills(&[(SkillId::Blessing, 3)], Job::Acolyte);
        let on = buffs(&[(BuffKind::Blessing, 10), (BuffKind::LoudExclamation, 1)], &acolyte);
        assert_eq!(on.level(BuffKind::Blessing), Some(3));
        assert_eq!(on.level(BuffKind::LoudExclamation), None, "never learned it");
    }

    #[test]
    fn skills_need_learning_and_blows_need_reach() {
        let mage = skills(&[(SkillId::FireBolt, 4), (SkillId::IncreaseSpRecovery, 5)], Job::Mage);
        assert_eq!(skill_level(&mage, SkillId::FireBolt, 2), Some(2));
        assert_eq!(
            skill_level(&mage, SkillId::FireBolt, 255),
            Some(4),
            "no higher than it was learned"
        );
        assert_eq!(skill_level(&mage, SkillId::ColdBolt, 1), None, "not learned");
        assert_eq!(skill_level(&mage, SkillId::IncreaseSpRecovery, 5), None, "passive");

        let reaches = |x: f32| in_reach(Vec2::ZERO, Vec2::new(x, 0.0), 1.45);
        assert!(reaches(1.4) && reaches(4.0), "the slack covers the lag");
        assert!(!reaches(6.0) && !reaches(f32::NAN));
    }

    #[test]
    fn only_the_games_own_files_are_loaded() {
        let item = |path: &str| weapon(Some(path.into())).is_some();
        assert!(item("items/knife.item.ron"));
        assert!(!item("items/../../secret.item.ron"));
        assert!(!item("https://example.com/items/x.item.ron"));
        assert!(!item("levels/meadow/meadow.level.ron"));

        let meadow = "levels/meadow/meadow.level.ron";
        let known = [meadow.to_string()];
        assert!(level(meadow, &known) && level(meadow, &[]));
        assert!(!level("levels/nowhere/nowhere.level.ron", &known));
        assert!(!level("items/knife.item.ron", &[]));
    }
}
