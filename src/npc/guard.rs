//! Gate guards: NPCs posted at a station who keep monsters away from it. A monster that comes
//! within `watch` cells of the post is chased down and fought, with the same swings and hits as
//! everyone else. Once it's dead, or has fled more than `leash` cells from the post, the guard
//! walks back and takes up the post again, facing the way it was placed.
//!
//! Guards come from the level's `npcs` list (`guard: Some((watch: 7.0, leash: 12.0))`); they're
//! ordinary NPCs otherwise, so they can still be talked to (standing still while they are).
//!
//! - Monsters don't hunt guards: they only go after players, so a monster a guard hits turns
//!   back home rather than fighting it. Monsters fighting NPCs is the factions step (Phase 20 in
//!   the Rust guide).
//! - Only player damage earns EXP (`progression::share_exp`), so a guard's kill gives none, and
//!   helping doesn't shrink anyone's share.
//! - Only the host (or an offline game) runs guards; on a co-op guest they stay at their posts
//!   while the host's guards fight (sending guard positions is future work).

use bevy::prelude::*;

use super::{Npc, dialogue::ActiveDialogue};
use crate::combat::formulas::{Size, Stats, WeaponKind};
use crate::combat::{AttackCooldown, Engaged, formulas::Combatant, melee_reach};
use crate::level::walk_grid::WalkGrid;
use crate::mobs::{Dying, Mob};
use crate::movement::{Dir8, Facing, MoveIntent, Mover, SimPosition, cell_center_2d, follow_path, into_waypoints};

/// A guard's post and temper, from the level file.
#[derive(Debug, Clone, Copy)]
pub struct GuardDef {
    /// Monsters this close to the post (cells) are attacked.
    pub watch: f32,
    /// A chase ends once the monster is this far from the post.
    pub leash: f32,
    pub atk: (i32, i32),
    /// Seconds between swings.
    pub attack_delay: f32,
    /// Cells per second.
    pub speed: f32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GuardState {
    /// Standing at the post.
    Posted,
    Fighting(Entity),
    /// Walking back to the post.
    Returning,
}

#[derive(Component, Debug)]
pub struct Guard {
    /// Where the post is (the centre of its cell).
    pub post: Vec2,
    watch: f32,
    leash: f32,
    pub state: GuardState,
    /// Waypoints, the next one last.
    path: Vec<IVec2>,
    /// Seconds until the chase path is planned again.
    repath: f32,
}

impl Guard {
    pub fn posted(&self) -> bool {
        self.state == GuardState::Posted
    }
}

/// Re-plan the path to a moving monster this often.
const REPATH_SECS: f32 = 0.4;
/// Close enough to the post to stand on it.
const AT_POST: f32 = 0.1;

/// What turns an NPC into a guard posted at `post`.
pub fn guard_bundle(def: &GuardDef, post: Vec2) -> impl Bundle {
    // A seasoned soldier: hits often and hard, and rarely misses a training-ground monster.
    let stats = Stats {
        level: 40,
        str: 40,
        agi: 30,
        vit: 30,
        int: 10,
        dex: 45,
        luk: 10,
    };
    (
        Guard {
            post,
            watch: def.watch,
            leash: def.leash,
            state: GuardState::Posted,
            path: Vec::new(),
            repath: 0.0,
        },
        Mover {
            speed: def.speed,
            radius: 0.35,
        },
        Combatant {
            weapon: WeaponKind::Sword,
            ..Combatant::for_monster(&stats, def.atk, 20, def.attack_delay, Size::Medium)
        },
        AttackCooldown::default(),
    )
}

/// Each guard's decision for this step: fight the monster nearest its post, or go back to it.
#[allow(clippy::type_complexity)]
pub fn keep_watch(
    mut commands: Commands,
    time: Res<Time>,
    grid: Option<Res<WalkGrid>>,
    active: Res<ActiveDialogue>,
    monsters: Query<(Entity, &SimPosition), (With<Mob>, Without<Dying>)>,
    mut guards: Query<(
        Entity,
        &mut Guard,
        &Mover,
        &SimPosition,
        &mut MoveIntent,
        &mut Facing,
        &Npc,
        Option<&Engaged>,
    )>,
) {
    let Some(grid) = grid else {
        return;
    };
    let dt = time.delta_secs();
    for (me, mut guard, mover, pos, mut intent, mut facing, npc, engaged) in &mut guards {
        intent.0 = Vec2::ZERO;
        let here = pos.current;
        let step = mover.speed * dt;
        let mut engage = None;

        // Someone's talking to this guard: it stands and listens.
        let talking = active.0.as_ref().is_some_and(|talk| talk.npc == me);
        // Keep after the current monster while it's alive and still near the post; otherwise the
        // monster nearest the guard among those near the post.
        let current = match guard.state {
            GuardState::Fighting(target) => monsters
                .get(target)
                .ok()
                .filter(|(_, p)| p.current.distance(guard.post) <= guard.leash)
                .map(|(e, p)| (e, p.current)),
            _ => None,
        };
        let target = current.or_else(|| {
            monsters
                .iter()
                .filter(|(_, p)| p.current.distance(guard.post) <= guard.watch)
                .map(|(e, p)| (e, p.current))
                .min_by(|a, b| a.1.distance_squared(here).total_cmp(&b.1.distance_squared(here)))
        });

        match (talking, target) {
            (true, _) => guard.path.clear(),
            (false, Some((target, at))) => {
                if guard.state != GuardState::Fighting(target) {
                    guard.state = GuardState::Fighting(target);
                    guard.path.clear();
                    guard.repath = 0.0;
                }
                if at.distance(here) <= melee_reach(engaged == Some(&Engaged(target))) {
                    guard.path.clear();
                    if let Some(dir) = Dir8::from_vec(at - here) {
                        facing.set_if_neq(Facing(dir));
                    }
                    engage = Some(target);
                } else {
                    guard.repath -= dt;
                    if guard.repath <= 0.0 || guard.path.is_empty() {
                        guard.repath = REPATH_SECS;
                        let budget = (guard.leash * 3.0) as u32;
                        guard.path = grid
                            .find_path(WalkGrid::cell_at(here), WalkGrid::cell_at(at), budget)
                            .map(into_waypoints)
                            .unwrap_or_default();
                    }
                    intent.0 = follow_path(&mut guard.path, here, step);
                    if guard.path.is_empty() {
                        intent.0 = (at - here).normalize_or_zero();
                    }
                }
            }
            (false, None) => {
                if matches!(guard.state, GuardState::Fighting(_)) {
                    guard.state = GuardState::Returning;
                    guard.path.clear();
                }
                if guard.state == GuardState::Returning {
                    let to_post = guard.post - here;
                    if to_post.length() <= AT_POST {
                        guard.state = GuardState::Posted;
                        facing.set_if_neq(Facing(npc.rest_facing));
                    } else {
                        if guard.path.is_empty() {
                            let post_cell = WalkGrid::cell_at(guard.post);
                            guard.path = grid
                                .find_path(WalkGrid::cell_at(here), post_cell, 200)
                                .map(into_waypoints)
                                .unwrap_or_default();
                        }
                        intent.0 = follow_path(&mut guard.path, here, step);
                        if guard.path.is_empty() {
                            // The last stretch onto the post itself (a step is shorter than the
                            // AT_POST window, so it can't overshoot for good).
                            intent.0 = to_post.normalize_or_zero();
                        }
                    }
                }
            }
        }

        match (engage, engaged) {
            (Some(target), current) if current != Some(&Engaged(target)) => {
                commands.entity(me).insert(Engaged(target));
            }
            (None, Some(_)) => {
                commands.entity(me).remove::<Engaged>();
            }
            _ => {}
        }
    }
}

/// The centre of a guard's post cell.
pub fn post_of(cell: IVec2) -> Vec2 {
    cell_center_2d(cell)
}
