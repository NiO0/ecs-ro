//! Levels, EXP and stats (PLAN.md §5.11, M12), following RO pre-renewal.
//!
//! - **EXP:** a monster gives base and job EXP (`exp: (base, job)` in its `.mob.ron`). Everyone
//!   who hurt it shares that by how much damage they did, with a bonus of 10% per extra attacker
//!   (up to +50%). In co-op the host works out the shares and sends each guest theirs.
//! - **Levelling:** one kill gives at most one level of each kind (the rest stops just short of
//!   the next). A base level restores HP and SP and gives status points. A job level gives a
//!   skill point (see `skills`).
//! - **Stats:** status points raise STR, AGI, VIT, INT, DEX and LUK in the status window (C);
//!   each point costs more as the stat grows.
//! - **Classes:** a Novice at job level 10 with Basic Skill 9 changes to one of the six first
//!   classes at the Job Master ([`Progress::change_job`]), starting again at job level 1 with
//!   that class's skills to learn. The Training Area's Job Master also lends any class for a
//!   trial ([`Progress::try_job`]).
//!
//! Dev flags: `--job mage`, `--job-level 30`, `--base-level 40`, `--stats 1,1,1,40,30,1`
//! (STR, AGI, VIT, INT, DEX, LUK) and `--learn all` (or `--learn fire_bolt:10,heal`).
//!
//! The base level is `Stats::level`, so every formula already uses it; [`Progress`] holds the
//! rest.

pub mod effects;
pub mod tables;
mod ui;

use bevy::prelude::*;

use crate::args;
use crate::combat::formulas::{MAX_STAT, max_hp, max_sp, stat_raise_cost, status_points_at};
use crate::combat::{Health, HitBy, Sp, Stats};
use crate::message_log::LogMessage;
use crate::mobs::{Dying, Mob, MobDef};
use crate::net::{NetRole, RemotePlayer};
use crate::player::Player;
use crate::save::RestoreCharacter;
use crate::skills::SkillId;
use crate::skills::Skills;
use crate::skills::buffs::{Buffs, effective_stats};
use tables::{JOB_CHANGE_LEVEL, Job, base_exp_to_next, job_exp_to_next};

pub use effects::LeveledUp;

pub struct ProgressionPlugin;

impl Plugin for ProgressionPlugin {
    fn build(&self, app: &mut App) {
        app.add_message::<ExpEarned>()
            .add_observer(share_exp)
            .add_systems(PostStartup, apply_dev_flags.after(RestoreCharacter))
            .add_systems(Update, earn_exp)
            .add_plugins((effects::EffectsPlugin, ui::ProgressionUiPlugin));
    }
}

/// Status points a new character starts with (as in RO).
pub const START_STATUS_POINTS: u32 = 48;

/// A player character's class, job level, EXP and unspent points. The base level is
/// [`Stats::level`].
#[derive(Component, Reflect, Clone, Debug, PartialEq)]
#[reflect(Component)]
pub struct Progress {
    pub job: Job,
    pub job_level: u32,
    /// EXP towards the next base and job level.
    pub base_exp: u64,
    pub job_exp: u64,
    pub status_points: u32,
    pub skill_points: u32,
}

impl Default for Progress {
    fn default() -> Self {
        Self {
            job: Job::Novice,
            job_level: 1,
            base_exp: 0,
            job_exp: 0,
            status_points: START_STATUS_POINTS,
            skill_points: 0,
        }
    }
}

/// The job level a class trial starts at (with the skill points that brings).
pub const TRIAL_JOB_LEVEL: u32 = 40;

/// What a gain of EXP did.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct LevelUps {
    pub base: bool,
    pub job: bool,
}

impl Progress {
    /// Adds EXP, levelling up at most once of each kind: anything beyond the next level stops
    /// one point short of the one after (RO's rule). At the top level EXP stops counting.
    pub fn gain(&mut self, stats: &mut Stats, base: u64, job: u64) -> LevelUps {
        let mut ups = LevelUps::default();
        if let Some(need) = base_exp_to_next(stats.level) {
            self.base_exp += base;
            if self.base_exp >= need {
                self.base_exp -= need;
                stats.level += 1;
                self.status_points += status_points_at(stats.level);
                ups.base = true;
                let next = base_exp_to_next(stats.level).unwrap_or(0);
                self.base_exp = self.base_exp.min(next.saturating_sub(1));
            }
        }
        if let Some(need) = job_exp_to_next(self.job, self.job_level) {
            self.job_exp += job;
            if self.job_exp >= need {
                self.job_exp -= need;
                self.job_level += 1;
                self.skill_points += 1;
                ups.job = true;
                let next = job_exp_to_next(self.job, self.job_level).unwrap_or(0);
                self.job_exp = self.job_exp.min(next.saturating_sub(1));
            }
        }
        ups
    }

    /// A Novice at job level 10 with Basic Skill 9 becomes one of the first classes, at job
    /// level 1 with no job EXP. The error says what's missing.
    pub fn change_job(&mut self, job: Job, skills: &Skills) -> Result<(), String> {
        if job == Job::Novice || job == self.job {
            return Err(format!("You are already a {}.", self.job.name()));
        }
        if self.job != Job::Novice {
            return Err(format!("A {} can't change class again (yet).", self.job.name()));
        }
        if self.job_level < JOB_CHANGE_LEVEL {
            return Err(format!(
                "You need Novice job level {JOB_CHANGE_LEVEL} (you are {}).",
                self.job_level
            ));
        }
        let basic = skills.level(SkillId::BasicSkill);
        if basic < SkillId::BasicSkill.def().max_level {
            return Err(format!("You need Basic Skill level 9 (you have {basic})."));
        }
        self.job = job;
        self.job_level = 1;
        self.job_exp = 0;
        Ok(())
    }

    /// The Training Area's class trial: become `job` straight away, at job level
    /// [`TRIAL_JOB_LEVEL`] with its skill points to spend (a Novice: job level 10 with Basic
    /// Skill 9). Switching again forgets the last class's skills.
    pub fn try_job(&mut self, job: Job, skills: &mut Skills) {
        skills.forget_class_skills();
        skills.set(SkillId::BasicSkill, SkillId::BasicSkill.def().max_level);
        self.job = job;
        self.job_exp = 0;
        if job == Job::Novice {
            self.job_level = JOB_CHANGE_LEVEL;
            self.skill_points = 0;
        } else {
            self.job_level = TRIAL_JOB_LEVEL;
            self.skill_points = TRIAL_JOB_LEVEL - 1;
        }
    }

    /// Spends status points on one more of a stat, if there are enough and it isn't maxed.
    pub fn raise(&mut self, stats: &mut Stats, stat: Stat) -> bool {
        let value = stat.get(stats);
        let cost = stat_raise_cost(value);
        if value >= MAX_STAT || self.status_points < cost {
            return false;
        }
        self.status_points -= cost;
        *stat.get_mut(stats) += 1;
        true
    }
}

/// One of the six raisable stats.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Stat {
    Str,
    Agi,
    Vit,
    Int,
    Dex,
    Luk,
}

impl Stat {
    pub const ALL: [Stat; 6] = [Stat::Str, Stat::Agi, Stat::Vit, Stat::Int, Stat::Dex, Stat::Luk];

    pub fn label(self) -> &'static str {
        match self {
            Stat::Str => "STR",
            Stat::Agi => "AGI",
            Stat::Vit => "VIT",
            Stat::Int => "INT",
            Stat::Dex => "DEX",
            Stat::Luk => "LUK",
        }
    }

    pub fn get(self, stats: &Stats) -> i32 {
        match self {
            Stat::Str => stats.str,
            Stat::Agi => stats.agi,
            Stat::Vit => stats.vit,
            Stat::Int => stats.int,
            Stat::Dex => stats.dex,
            Stat::Luk => stats.luk,
        }
    }

    fn get_mut(self, stats: &mut Stats) -> &mut i32 {
        match self {
            Stat::Str => &mut stats.str,
            Stat::Agi => &mut stats.agi,
            Stat::Vit => &mut stats.vit,
            Stat::Int => &mut stats.int,
            Stat::Dex => &mut stats.dex,
            Stat::Luk => &mut stats.luk,
        }
    }
}

/// EXP for a player character (this game's player, or in a host's game a guest's character,
/// whose share `net` sends on).
#[derive(Message, Clone, Copy, Debug)]
pub struct ExpEarned {
    pub player: Entity,
    pub base: u64,
    pub job: u64,
}

/// Each attacker's share of a kill's EXP: by damage done, plus 10% per extra attacker (up to
/// six attackers, as in RO). Everyone who did damage gets at least 1 of each kind the monster
/// gives.
pub fn exp_shares(hits: &[(Entity, i32)], base: u64, job: u64) -> Vec<(Entity, u64, u64)> {
    // Only attackers who did damage count (all misses earn nothing).
    let hitters: Vec<(Entity, i32)> = hits.iter().copied().filter(|(_, damage)| *damage > 0).collect();
    let total: i32 = hitters.iter().map(|(_, damage)| damage).sum();
    if total <= 0 {
        return Vec::new();
    }
    let bonus = if hitters.len() > 1 {
        (9 + hitters.len().min(6)) as f64 / 10.0
    } else {
        1.0
    };
    let share = |exp: u64, part: f64| {
        if exp == 0 {
            0
        } else {
            ((exp as f64 * part) as u64).max(1)
        }
    };
    hitters
        .into_iter()
        .map(|(who, damage)| {
            let part = damage as f64 / total as f64 * bonus;
            (who, share(base, part), share(job, part))
        })
        .collect()
}

/// A monster started dying: everyone who hurt it (and is still around) gets their EXP share.
fn share_exp(
    dying: On<Add, Dying>,
    role: Res<NetRole>,
    mobs: Query<(&Mob, &HitBy)>,
    defs: Res<Assets<MobDef>>,
    players: Query<(), Or<(With<Player>, With<RemotePlayer>)>>,
    mut earned: MessageWriter<ExpEarned>,
) {
    if !role.has_authority() {
        return;
    }
    let Ok((mob, hits)) = mobs.get(dying.entity) else {
        return;
    };
    let Some(def) = defs.get(&mob.def) else {
        return;
    };
    let hits: Vec<(Entity, i32)> = hits
        .0
        .iter()
        .copied()
        .filter(|(who, _)| players.contains(*who))
        .collect();
    for (player, base, job) in exp_shares(&hits, def.base_exp, def.job_exp) {
        earned.write(ExpEarned { player, base, job });
    }
}

/// Flags that change the character (see the module notes): start as a class, at a level, with
/// stats and skills.
pub const DEV_FLAGS: [&str; 5] = ["--job", "--job-level", "--base-level", "--stats", "--learn"];

fn apply_dev_flags(player: Single<(&mut Progress, &mut Stats, &mut Skills, &mut Health, &mut Sp), With<Player>>) {
    if !DEV_FLAGS.iter().any(|flag| args::has(flag)) {
        return;
    }
    let (mut progress, mut stats, mut skills, mut health, mut sp) = player.into_inner();
    if let Some(key) = args::value("--job") {
        match Job::from_key(&key) {
            Some(job) => progress.try_job(job, &mut skills),
            None => warn!("--job {key}: not a class (novice, swordman, mage, archer, acolyte, merchant, thief)"),
        }
    }
    if let Some(level) = args::value("--job-level").and_then(|v| v.parse::<u32>().ok()) {
        progress.job_level = level.clamp(1, progress.job.max_job_level());
        progress.skill_points = progress.job_level - 1;
    }
    if let Some(level) = args::value("--base-level").and_then(|v| v.parse::<i32>().ok()) {
        stats.level = level.clamp(1, tables::MAX_BASE_LEVEL);
    }
    if let Some(list) = args::value("--stats") {
        let numbers: Vec<i32> = list.split(',').filter_map(|v| v.trim().parse().ok()).collect();
        if let [str, agi, vit, int, dex, luk] = numbers[..] {
            let clamp = |v: i32| v.clamp(1, MAX_STAT);
            (stats.str, stats.agi, stats.vit, stats.int, stats.dex, stats.luk) =
                (clamp(str), clamp(agi), clamp(vit), clamp(int), clamp(dex), clamp(luk));
        } else {
            warn!("--stats {list}: give six numbers, STR,AGI,VIT,INT,DEX,LUK");
        }
    }
    if let Some(list) = args::value("--learn") {
        for entry in list.split(',') {
            let (key, level) = entry.split_once(':').unwrap_or((entry, "99"));
            let level = level.parse().unwrap_or(99);
            if key == "all" {
                for id in SkillId::of(Job::Novice).chain(SkillId::of(progress.job)) {
                    skills.set(id, level);
                }
            } else if let Some(id) = SkillId::from_key(key) {
                skills.set(id, level);
            } else {
                warn!("--learn {key}: no such skill");
            }
        }
    }
    // Start with full pools for the new numbers.
    let s = effective_stats(&stats, &skills, &Buffs::default());
    health.set_if_neq(Health::full(max_hp(&s, progress.job)));
    sp.set_if_neq(Sp::full(max_sp(&s, progress.job)));
}

/// This game's player takes in its EXP; level-ups restore HP and SP.
fn earn_exp(
    mut earned: MessageReader<ExpEarned>,
    player: Single<(Entity, &mut Progress, &mut Stats, &mut Health, &mut Sp, &Skills, &Buffs), With<Player>>,
    mut leveled: MessageWriter<LeveledUp>,
    mut log: MessageWriter<LogMessage>,
) {
    let (entity, mut progress, mut stats, mut health, mut sp, skills, buffs) = player.into_inner();
    for exp in earned.read().filter(|e| e.player == entity) {
        // Change detection only when something really changes (stats feed the combat numbers).
        let mut new_stats = *stats;
        let ups = progress.gain(&mut new_stats, exp.base, exp.job);
        log.write(LogMessage::info(format!(
            "+{} base EXP, +{} job EXP",
            exp.base, exp.job
        )));
        if ups.base {
            *stats = new_stats;
            let s = effective_stats(&stats, skills, buffs);
            health.max = max_hp(&s, progress.job);
            health.current = health.max;
            sp.max = max_sp(&s, progress.job);
            sp.current = sp.max;
            log.write(LogMessage::party(format!(
                "Base level up! Level {} (+{} status points)",
                stats.level,
                status_points_at(stats.level)
            )));
        }
        if ups.job {
            log.write(LogMessage::party(format!(
                "Job level up! {} job level {} (+1 skill point)",
                progress.job.name(),
                progress.job_level
            )));
        }
        if ups.base || ups.job {
            leveled.write(LeveledUp {
                entity,
                base: ups.base,
                job: ups.job,
            });
        }
    }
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
    fn exp_levels_up_once_per_gain() {
        let mut stats = NOVICE;
        let mut progress = Progress::default();
        // Level 1 needs 9 base EXP, job level 1 needs 10.
        assert_eq!(progress.gain(&mut stats, 5, 4), LevelUps::default());
        let ups = progress.gain(&mut stats, 5, 4);
        assert_eq!(ups, LevelUps { base: true, job: false });
        assert_eq!((stats.level, progress.base_exp), (2, 1));
        assert_eq!(progress.status_points, START_STATUS_POINTS + 3);
        // A huge gain still gives one level, stopping one short of the next.
        let ups = progress.gain(&mut stats, 10_000, 10_000);
        assert_eq!(ups, LevelUps { base: true, job: true });
        assert_eq!(stats.level, 3);
        assert_eq!(progress.base_exp, base_exp_to_next(3).unwrap() - 1);
        assert_eq!((progress.job_level, progress.skill_points), (2, 1));
        assert_eq!(progress.job_exp, job_exp_to_next(Job::Novice, 2).unwrap() - 1);
    }

    #[test]
    fn exp_stops_at_the_top() {
        let mut stats = NOVICE;
        let mut progress = Progress {
            job_level: Job::Novice.max_job_level(),
            ..default()
        };
        assert!(!progress.gain(&mut stats, 0, 1_000_000).job);
        assert_eq!(progress.job_exp, 0);
        stats.level = tables::MAX_BASE_LEVEL;
        assert!(!progress.gain(&mut stats, 1_000_000, 0).base);
        assert_eq!(stats.level, tables::MAX_BASE_LEVEL);
    }

    #[test]
    fn raising_stats_costs_more_as_they_grow() {
        let mut stats = NOVICE;
        let mut progress = Progress {
            status_points: 5,
            ..default()
        };
        assert!(progress.raise(&mut stats, Stat::Str));
        assert_eq!((stats.str, progress.status_points), (4, 3));
        stats.str = 10;
        // 10 → 11 costs 2, 11 → 12 costs 3.
        assert!(progress.raise(&mut stats, Stat::Str));
        assert!(!progress.raise(&mut stats, Stat::Str), "1 point left, 3 needed");
        assert_eq!((stats.str, progress.status_points), (11, 1));
        stats.agi = MAX_STAT;
        progress.status_points = 100;
        assert!(!progress.raise(&mut stats, Stat::Agi));
    }

    #[test]
    fn novices_change_class_at_job_level_10_with_basic_skill_9() {
        let mut skills = Skills::default();
        let mut progress = Progress::default();
        assert!(
            progress
                .change_job(Job::Mage, &skills)
                .unwrap_err()
                .contains("job level 10")
        );
        progress.job_level = JOB_CHANGE_LEVEL;
        assert!(
            progress
                .change_job(Job::Mage, &skills)
                .unwrap_err()
                .contains("Basic Skill")
        );
        skills.set(SkillId::BasicSkill, 9);
        assert_eq!(progress.change_job(Job::Mage, &skills), Ok(()));
        assert_eq!((progress.job, progress.job_level, progress.job_exp), (Job::Mage, 1, 0));
        assert!(progress.change_job(Job::Thief, &skills).is_err(), "no second change");

        // The trial lends a class outright, and switching forgets the last one's skills.
        skills.set(SkillId::FireBolt, 10);
        progress.try_job(Job::Swordman, &mut skills);
        assert_eq!(
            (progress.job, progress.job_level, progress.skill_points),
            (Job::Swordman, 40, 39)
        );
        assert!(!skills.knows(SkillId::FireBolt));
        assert_eq!(skills.level(SkillId::BasicSkill), 9);
    }

    #[test]
    fn kill_exp_is_shared_by_damage() {
        let (a, b) = (Entity::from_raw_u32(1).unwrap(), Entity::from_raw_u32(2).unwrap());
        // Alone: everything.
        assert_eq!(exp_shares(&[(a, 10)], 6, 4), vec![(a, 6, 4)]);
        // Two attackers, 3:1 damage: shares of 75% and 25%, each with the +10% bonus.
        assert_eq!(exp_shares(&[(a, 30), (b, 10)], 100, 40), vec![(a, 82, 33), (b, 27, 11)]);
        // A tiny share still earns 1.
        assert_eq!(exp_shares(&[(a, 999), (b, 1)], 5, 0), vec![(a, 5, 0), (b, 1, 0)]);
        // Someone who only missed gets nothing and adds no bonus.
        assert_eq!(exp_shares(&[(a, 14), (b, 0)], 5, 4), vec![(a, 5, 4)]);
        assert!(exp_shares(&[], 5, 5).is_empty());
    }
}
