//! Skills (PLAN.md §5.11): the Novice's three and the six first classes' (see [`defs`] for the
//! list and their numbers).
//!
//! - **Learning:** job levels give skill points, spent one level at a time in the skill window
//!   (K) on the skills of the character's class. Some skills need others first (Magnum Break
//!   needs Bash 5). The Novice's First Aid and Play Dead are taught by NPCs instead.
//! - **Using:** active skills go on the hotbar (keys 1–9, or a click). Using one checks SP, the
//!   after-cast delay and the weapon, walks into range of the target, casts (moving or being hit
//!   interrupts it), then goes off (see [`cast`]).
//! - **Passives and buffs** change the character's numbers (see [`buffs`]).
//! - **Basic Skill** 3 lets you sit (Insert or X), which doubles HP and SP regeneration; Basic
//!   Skill 9 and job level 10 let a Novice change jobs (see `progression::change_job`).

pub mod buffs;
pub mod cast;
pub mod defs;
mod fx;
mod ui;

use bevy::prelude::*;
use leafwing_input_manager::prelude::*;

pub use cast::{Casting, PendingHits, SkillDelay, SkillHit, SkillOrder, SkillUsed, StealFailed, Stole};
pub use defs::{Learning, SKILLS, SkillId, SkillKind, Target};

use crate::combat::{Dead, Engaged, Swing};
use crate::input::Action;
use crate::message_log::LogMessage;
use crate::movement::{Dash, MoveIntent, SimSystems, apply_movement};
use crate::npc::dialogue::no_dialogue;
use crate::orders::PlayerOrder;
use crate::player::{Player, player_move_intent};
use crate::progression::Progress;
use crate::progression::tables::Job;
use crate::sprite3d::{RestAnimation, SpriteAnimation};
use crate::stealth::Hiding;

pub struct SkillsPlugin;

impl Plugin for SkillsPlugin {
    fn build(&self, app: &mut App) {
        app.init_resource::<Hotbar>()
            .init_resource::<HotbarOffered>()
            .init_resource::<cast::PendingHits>()
            .add_message::<UseSkill>()
            .add_message::<SkillUsed>()
            .add_message::<SkillHit>()
            .add_message::<Stole>()
            .add_message::<StealFailed>()
            .add_message::<SkillFailed>()
            .add_systems(
                Update,
                (
                    (hotkeys, toggle_sit).run_if(no_dialogue),
                    cast::use_skills,
                    fill_hotbar,
                    cast::receive_stolen,
                    cast::cast_pose,
                )
                    .chain(),
            )
            .add_systems(
                FixedUpdate,
                (
                    cast::walk_to_cast
                        .in_set(SimSystems::Intent)
                        .after(player_move_intent)
                        .run_if(no_dialogue),
                    hold_pose.in_set(SimSystems::Movement).before(apply_movement),
                    (cast::advance_casts, cast::release_hits, cast::apply_skill_hits)
                        .chain()
                        .in_set(SimSystems::Combat),
                    (cast::tick_delays, buffs::tick_buffs),
                ),
            )
            .add_plugins((ui::SkillsUiPlugin, fx::SkillFxPlugin));
    }
}

/// HP First Aid restores.
pub const FIRST_AID_HEAL: i32 = 5;
/// The Basic Skill level needed to sit.
pub const SIT_LEVEL: u8 = 3;

/// A player character's skill levels.
#[derive(Component, Reflect, Debug, Default, Clone, PartialEq)]
#[reflect(Component)]
pub struct Skills {
    levels: [u8; SKILLS.len()],
}

impl Skills {
    pub fn level(&self, id: SkillId) -> u8 {
        self.levels[id as usize]
    }

    pub fn knows(&self, id: SkillId) -> bool {
        self.level(id) > 0
    }

    /// Every skill learned, with its level.
    pub fn learned(&self) -> impl Iterator<Item = (SkillId, u8)> {
        SkillId::ALL
            .into_iter()
            .map(|id| (id, self.level(id)))
            .filter(|(_, level)| *level > 0)
    }

    /// Skills a character of class `job` can have, from a list that may hold others (a save file's
    /// or a guest's): the Novice's and the class's own, up to their highest level.
    pub fn of_class(learned: impl IntoIterator<Item = (SkillId, u8)>, job: Job) -> Self {
        let mut skills = Self::default();
        for (id, level) in learned {
            if [Job::Novice, job].contains(&id.def().job) {
                skills.set(id, level);
            }
        }
        skills
    }

    /// Sets a skill's level outright (capped at its maximum): for tests, `--learn` and the
    /// class trial.
    pub fn set(&mut self, id: SkillId, level: u8) {
        self.levels[id as usize] = level.min(id.def().max_level);
    }

    /// Why a skill point can't go into `id` now, if it can't: the window shows it.
    pub fn cannot_raise(&self, id: SkillId, progress: &Progress) -> Option<String> {
        let def = id.def();
        if let Learning::Quest { teacher } = def.learning {
            return Some(format!("Learned from {teacher}."));
        }
        if self.level(id) >= def.max_level {
            return Some("Mastered.".into());
        }
        if def.job != progress.job && def.job != Job::Novice {
            return Some(format!("{} skill.", def.job.name()));
        }
        let missing: Vec<String> = def
            .requires
            .iter()
            .filter(|(needed, level)| self.level(*needed) < *level)
            .map(|(needed, level)| format!("{} {level}", needed.def().name))
            .collect();
        if !missing.is_empty() {
            return Some(format!("Needs {}.", missing.join(", ")));
        }
        if progress.skill_points == 0 {
            return Some("No skill points (one per job level).".into());
        }
        None
    }

    /// Spends a skill point on one more level of `id`, if [`Self::cannot_raise`] allows it.
    pub fn raise(&mut self, id: SkillId, progress: &mut Progress) -> bool {
        if self.cannot_raise(id, progress).is_some() {
            return false;
        }
        progress.skill_points -= 1;
        self.levels[id as usize] += 1;
        true
    }

    /// An NPC teaches a skill (its first level). False if it was already known.
    pub fn learn(&mut self, id: SkillId) -> bool {
        if self.knows(id) {
            return false;
        }
        self.levels[id as usize] = 1;
        true
    }

    /// Forgets every class skill, keeping the Novice's (a class trial switching classes).
    pub fn forget_class_skills(&mut self) {
        for id in SkillId::ALL {
            if id.def().job != Job::Novice {
                self.levels[id as usize] = 0;
            }
        }
    }
}

/// Sitting down (Basic Skill 3): regeneration runs twice as fast. Moving, attacking, looting or
/// talking gets the character up.
#[derive(Component, Debug)]
pub struct Sitting;

/// Lying still (Play Dead): monsters ignore the character and can't hit it.
#[derive(Component, Debug)]
pub struct PlayingDead;

/// Skills on the number keys 1–9.
#[derive(Resource, Default)]
pub struct Hotbar(pub [Option<SkillId>; 9]);

/// The skills that have had their chance to go on the hotbar by themselves (see [`fill_hotbar`]).
#[derive(Resource, Default)]
pub struct HotbarOffered(pub Skills);

/// Use a skill (from a hotkey, the hotbar or the skill window).
#[derive(Message, Clone, Copy, Debug)]
pub struct UseSkill(pub SkillId);

/// A skill the player tried to use didn't go off (for the "fail" sound).
#[derive(Message, Clone, Copy, Debug)]
pub struct SkillFailed;

/// Everything a character stops doing to sit or play dead.
pub type Busy = (PlayerOrder, Engaged, Swing, RestAnimation);

fn hotkeys(player: Single<&ActionState<Action>, With<Player>>, hotbar: Res<Hotbar>, mut uses: MessageWriter<UseSkill>) {
    for (slot, skill) in hotbar.0.iter().enumerate() {
        if let Some(skill) = skill
            && player.just_pressed(&Action::Hotkey(slot as u8 + 1))
        {
            uses.write(UseSkill(*skill));
        }
    }
}

/// Insert / X: sit down or get up (needs Basic Skill 3).
#[allow(clippy::type_complexity)]
fn toggle_sit(
    mut commands: Commands,
    player: Single<
        (
            Entity,
            &ActionState<Action>,
            &Skills,
            &mut SpriteAnimation,
            Has<Sitting>,
            Has<PlayingDead>,
            Has<Dead>,
            Has<Casting>,
        ),
        With<Player>,
    >,
    mut log: MessageWriter<LogMessage>,
) {
    let (entity, actions, skills, mut anim, sitting, playing_dead, dead, casting) = player.into_inner();
    if !actions.just_pressed(&Action::Sit) || dead || playing_dead || casting {
        return;
    }
    if sitting {
        commands.entity(entity).remove::<Sitting>();
        anim.restart("idle");
    } else if skills.level(SkillId::BasicSkill) < SIT_LEVEL {
        log.write(LogMessage::warn(format!(
            "Sitting needs Basic Skill level {SIT_LEVEL} (skill window: K)."
        )));
    } else if !anim.is_attacking() {
        commands.entity(entity).insert(Sitting).remove::<Busy>();
        anim.play("sit");
    }
}

/// Keeps the hotbar in step with the skills: newly learned active skills take the first free
/// slots, and skills no longer known (a class trial switching classes) leave theirs. A skill
/// taken off the bar stays off.
fn fill_hotbar(
    player: Query<&Skills, (With<Player>, Changed<Skills>)>,
    mut hotbar: ResMut<Hotbar>,
    mut offered: ResMut<HotbarOffered>,
) {
    for skills in &player {
        for slot in hotbar.0.iter_mut() {
            if slot.is_some_and(|s| !skills.knows(s)) {
                *slot = None;
            }
        }
        let learned: Vec<SkillId> = SkillId::ALL
            .into_iter()
            .filter(|id| skills.knows(*id) && !offered.0.knows(*id))
            .collect();
        offered.0 = skills.clone();
        for id in learned {
            if id.def().kind != SkillKind::Active || hotbar.0.contains(&Some(id)) {
                continue;
            }
            if let Some(free) = hotbar.0.iter_mut().find(|slot| slot.is_none()) {
                *free = Some(id);
            }
        }
    }
}

/// Holds a pose between the intent and movement steps: playing dead cancels every move and
/// order; while sitting, any move or order gets the character up first; a dash (Back Slide)
/// carries the character on its own; moving (or a walking order) brings them out of hiding;
/// moving (or any new order) breaks off a cast.
#[allow(clippy::type_complexity)]
fn hold_pose(
    mut commands: Commands,
    mut player: Query<
        (
            Entity,
            &mut MoveIntent,
            &mut SpriteAnimation,
            (Has<Sitting>, Has<PlayingDead>, Has<Casting>, Has<Hiding>, Has<Dash>),
            Option<&PlayerOrder>,
        ),
        (With<Player>, Without<Dead>),
    >,
    mut log: MessageWriter<LogMessage>,
    mut failed: MessageWriter<SkillFailed>,
) {
    for (entity, mut intent, mut anim, pose, order) in &mut player {
        let (sitting, playing_dead, casting, hiding, dashing) = pose;
        let ordered = order.is_some();
        if dashing {
            intent.0 = Vec2::ZERO;
        }
        if hiding {
            if intent.0 != Vec2::ZERO || order.is_some_and(PlayerOrder::leaves_the_fight) {
                commands.entity(entity).remove::<Hiding>();
                anim.restart("idle");
                log.write(LogMessage::info("You come out of hiding."));
            } else if anim.name != "sit" && !anim.is_attacking() {
                anim.play("sit");
            }
        }
        if playing_dead {
            intent.0 = Vec2::ZERO;
            if ordered {
                commands.entity(entity).remove::<Busy>();
            }
            if anim.name != "dead" {
                anim.play("dead");
            }
        } else if sitting && (intent.0 != Vec2::ZERO || ordered) {
            commands.entity(entity).remove::<Sitting>();
            anim.restart("idle");
        }
        if casting && (intent.0 != Vec2::ZERO || ordered) {
            commands.entity(entity).remove::<Casting>();
            log.write(LogMessage::warn("Casting interrupted."));
            failed.write(SkillFailed);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn skill_points_go_to_the_class_and_follow_prerequisites() {
        let mut skills = Skills::default();
        let mut progress = Progress {
            skill_points: 2,
            ..default()
        };
        assert!(skills.raise(SkillId::BasicSkill, &mut progress));
        assert!(skills.raise(SkillId::BasicSkill, &mut progress));
        assert!(!skills.raise(SkillId::BasicSkill, &mut progress), "out of points");
        assert_eq!((skills.level(SkillId::BasicSkill), progress.skill_points), (2, 0));

        // Quest skills are taught, not bought.
        progress.skill_points = 5;
        assert!(!skills.raise(SkillId::FirstAid, &mut progress));
        assert!(skills.learn(SkillId::FirstAid));
        assert!(!skills.learn(SkillId::FirstAid), "already known");

        // A Novice can't take a Swordman's skills; a Swordman can, once Bash is high enough.
        assert!(!skills.raise(SkillId::Bash, &mut progress));
        progress.job = Job::Swordman;
        assert!(skills.raise(SkillId::Bash, &mut progress));
        assert_eq!(
            skills.cannot_raise(SkillId::MagnumBreak, &progress).as_deref(),
            Some("Needs Bash 5.")
        );
        skills.set(SkillId::Bash, 5);
        assert!(skills.raise(SkillId::MagnumBreak, &mut progress));
        assert_eq!(progress.skill_points, 3);
        assert!(!skills.raise(SkillId::FireBolt, &mut progress), "a Mage's");

        skills.forget_class_skills();
        assert!(!skills.knows(SkillId::Bash));
        assert!(skills.knows(SkillId::FirstAid));
    }

    #[test]
    fn the_hotbar_takes_new_skills_and_cleared_slots_stay_clear() {
        let mut app = App::new();
        app.init_resource::<Hotbar>()
            .init_resource::<HotbarOffered>()
            .add_systems(Update, fill_hotbar);
        let mut skills = Skills::default();
        skills.set(SkillId::FirstAid, 1);
        skills.set(SkillId::BasicSkill, 3); // passive: never on the bar
        let player = app.world_mut().spawn((Player, skills)).id();
        app.update();
        assert_eq!(app.world().resource::<Hotbar>().0[..2], [Some(SkillId::FirstAid), None]);

        // Taken off the bar, it stays off when another skill is learned; the new one goes on.
        app.world_mut().resource_mut::<Hotbar>().0[0] = None;
        app.world_mut()
            .get_mut::<Skills>(player)
            .unwrap()
            .set(SkillId::PlayDead, 1);
        app.update();
        let bar = app.world().resource::<Hotbar>().0;
        assert_eq!(bar[0], Some(SkillId::PlayDead));
        assert!(!bar.contains(&Some(SkillId::FirstAid)));

        // A saved bar comes back as it was: what it leaves off had its turn.
        app.insert_resource(Hotbar::default());
        let known = app.world().get::<Skills>(player).unwrap().clone();
        app.insert_resource(HotbarOffered(known));
        app.world_mut().get_mut::<Skills>(player).unwrap().set_changed();
        app.update();
        assert!(app.world().resource::<Hotbar>().0.iter().all(Option::is_none));
        app.world_mut().resource_mut::<Hotbar>().0[3] = Some(SkillId::PlayDead);

        // Forgotten skills leave the bar.
        app.world_mut()
            .get_mut::<Skills>(player)
            .unwrap()
            .set(SkillId::PlayDead, 0);
        app.update();
        assert!(app.world().resource::<Hotbar>().0.iter().all(Option::is_none));
    }
}
