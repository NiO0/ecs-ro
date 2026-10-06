//! Monster AI (PLAN.md §5.6): idle, then wander to a random spot near home. Aggressive monsters
//! chase the player on sight (passive ones once hit), re-plan their path as the player moves, and
//! fight once in melee reach. Chasers claim different cells around their target so they surround
//! it instead of stacking. They walk home when the player leaves their leash or falls.
//! Runs in the fixed-step simulation.

use std::collections::HashMap;

use bevy::prelude::*;

use super::{random_walkable_cell, Aggro, Dying, Mob, MobDef};
use crate::combat::{melee_reach, Dead, Engaged};
use crate::level::walk_grid::WalkGrid;
use crate::movement::{
    cell_center_2d, follow_path, into_waypoints, Dir8, Facing, MoveIntent, Mover, SimPosition, SimSystems,
};
use crate::player::Player;
use crate::rng::GameRng;

pub struct AiPlugin;

impl Plugin for AiPlugin {
    fn build(&self, app: &mut App) {
        app.init_resource::<AiPaused>()
            .add_systems(FixedUpdate, think.in_set(SimSystems::Intent));
    }
}

/// When set (F7), every monster stands still.
#[derive(Resource, Default)]
pub struct AiPaused(pub bool);

#[derive(Reflect, Clone, Copy, Debug, PartialEq)]
pub enum BrainState {
    Idle,
    Wander,
    Chase(Entity),
    Return,
}

#[derive(Component, Reflect, Debug)]
#[reflect(Component)]
pub struct Brain {
    pub state: BrainState,
    pub home: IVec2,
    pub wander_radius: i32,
    /// Seconds until the next idle decision or chase re-path.
    pub timer: f32,
    /// Remaining waypoints; the next one is last.
    pub path: Vec<IVec2>,
    /// The cell next to the target this monster is heading for while chasing.
    pub goal: Option<IVec2>,
}

impl Brain {
    pub fn new(home: IVec2, wander_radius: i32, first_wait: f32) -> Self {
        Self {
            state: BrainState::Idle,
            home,
            wander_radius,
            timer: first_wait,
            path: Vec::new(),
            goal: None,
        }
    }

    /// Stores a path from `find_path` (start cell first) as waypoints.
    fn set_path(&mut self, cells: Vec<IVec2>) {
        self.path = into_waypoints(cells);
    }
}

/// A chase ends once the target is this far from the monster's home.
const LEASH: f32 = 14.0;
const CHASE_REPATH_SECS: f32 = 0.5;

#[allow(clippy::too_many_arguments)]
fn think(
    mut commands: Commands,
    time: Res<Time>,
    paused: Res<AiPaused>,
    grid: Option<Res<WalkGrid>>,
    defs: Res<Assets<MobDef>>,
    mut rng: ResMut<GameRng>,
    players: Query<(Entity, &SimPosition), (With<Player>, Without<Dead>)>,
    mut mobs: Query<
        (
            Entity,
            &Mob,
            &Mover,
            &mut Brain,
            &SimPosition,
            &mut MoveIntent,
            &mut Facing,
            Option<&Engaged>,
        ),
        Without<Dying>,
    >,
) {
    let Some(grid) = grid else {
        return;
    };
    let dt = time.delta_secs();

    // Where every monster stands and which cell each chaser has claimed, so they spread out.
    let cells: Vec<(Entity, IVec2)> = mobs
        .iter()
        .map(|(e, _, _, _, pos, ..)| (e, WalkGrid::cell_at(pos.current)))
        .collect();
    let mut claims: HashMap<IVec2, Entity> = mobs
        .iter()
        .filter_map(|(e, _, _, brain, ..)| brain.goal.map(|g| (g, e)))
        .collect();

    for (me, mob, mover, mut brain, pos, mut intent, mut facing, engaged) in &mut mobs {
        intent.0 = Vec2::ZERO;
        let mut engage = None;
        if !paused.0 {
            let here = pos.current;
            let cell = WalkGrid::cell_at(here);
            let step = mover.speed * dt;
            let taken = |c: IVec2, claims: &HashMap<IVec2, Entity>| {
                cells.iter().any(|&(e, at)| e != me && at == c) || claims.get(&c).is_some_and(|&e| e != me)
            };

            // Aggressive monsters notice a player in view range.
            if matches!(brain.state, BrainState::Idle | BrainState::Wander)
                && let Some(def) = defs.get(&mob.def)
                && def.aggro == Aggro::Aggressive
                && let Some((target, _)) =
                    players.iter().find(|(_, p)| p.current.distance(here) <= def.view_range)
            {
                brain.state = BrainState::Chase(target);
                brain.path.clear();
                brain.timer = 0.0;
            }

            match brain.state {
                BrainState::Idle => {
                    brain.timer -= dt;
                    if brain.timer <= 0.0 {
                        let radius = brain.wander_radius;
                        let path = random_walkable_cell(&grid, &mut rng, brain.home, radius)
                            .and_then(|goal| grid.find_path(cell, goal, radius as u32 * 3));
                        match path {
                            Some(path) if path.len() > 1 => {
                                brain.set_path(path);
                                brain.state = BrainState::Wander;
                            }
                            _ => brain.timer = 1.0,
                        }
                    }
                }
                BrainState::Wander => {
                    intent.0 = follow_path(&mut brain.path, here, step);
                    if brain.path.is_empty() {
                        brain.state = BrainState::Idle;
                        brain.timer = rng.range_f32(2.0, 5.0);
                    }
                }
                BrainState::Chase(target) => {
                    let target_pos = players.get(target).ok().map(|(_, p)| p.current);
                    match target_pos {
                        Some(t) if t.distance(cell_center_2d(brain.home)) <= LEASH => {
                            // Another monster got to this cell first: find another spot.
                            let crowded = cells
                                .iter()
                                .any(|&(e, at)| e != me && at == cell && e.index() < me.index());
                            let reach = melee_reach(engaged == Some(&Engaged(target)));
                            if t.distance(here) <= reach && !crowded {
                                brain.path.clear();
                                if let Some(dir) = Dir8::from_vec(t - here) {
                                    facing.set_if_neq(Facing(dir));
                                }
                                engage = Some(target);
                            } else {
                                brain.timer -= dt;
                                let goal_lost = brain.goal.is_some_and(|g| taken(g, &claims));
                                if brain.timer <= 0.0 || brain.path.is_empty() || goal_lost {
                                    brain.timer = CHASE_REPATH_SECS;
                                    if let Some(old) = brain.goal.take()
                                        && claims.get(&old) == Some(&me)
                                    {
                                        claims.remove(&old);
                                    }
                                    let target_cell = WalkGrid::cell_at(t);
                                    brain.goal = free_cell_beside(&grid, target_cell, here, |c| taken(c, &claims));
                                    if let Some(goal) = brain.goal {
                                        claims.insert(goal, me);
                                    }
                                    let goal = brain.goal.unwrap_or(target_cell);
                                    match grid.find_path(cell, goal, LEASH as u32 * 3) {
                                        Some(path) => brain.set_path(path),
                                        None => brain.path.clear(),
                                    }
                                }
                                intent.0 = follow_path(&mut brain.path, here, step);
                                if brain.path.is_empty() {
                                    // At the goal cell (or no path): close the last gap directly.
                                    intent.0 = (t - here).normalize_or_zero();
                                }
                            }
                        }
                        _ => {
                            brain.state = BrainState::Return;
                            brain.path.clear();
                            brain.goal = None;
                        }
                    }
                }
                BrainState::Return => {
                    if brain.path.is_empty() {
                        match grid.find_path(cell, brain.home, 200) {
                            Some(path) if path.len() > 1 => brain.set_path(path),
                            _ => {
                                brain.state = BrainState::Idle;
                                brain.timer = rng.range_f32(1.0, 3.0);
                            }
                        }
                    }
                    intent.0 = follow_path(&mut brain.path, here, step);
                }
            }
        }
        if !matches!(brain.state, BrainState::Chase(_)) {
            brain.goal = None;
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

/// The free walkable cell next to `target` closest to `from`, if any.
fn free_cell_beside(grid: &WalkGrid, target: IVec2, from: Vec2, taken: impl Fn(IVec2) -> bool) -> Option<IVec2> {
    (-1..=1)
        .flat_map(|dz| (-1..=1).map(move |dx| target + IVec2::new(dx, dz)))
        .filter(|&c| c != target && grid.is_walkable(c) && !taken(c))
        .min_by(|a, b| {
            let da = cell_center_2d(*a).distance_squared(from);
            let db = cell_center_2d(*b).distance_squared(from);
            da.total_cmp(&db)
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn free_cell_beside_skips_taken_and_blocked_cells() {
        let mut grid = WalkGrid::new(IVec2::splat(-5), IVec2::splat(10));
        grid.block(IVec2::new(1, 0));
        let from = Vec2::new(3.5, 0.5); // east of the target
        // Nearest free neighbour of (0, 0) seen from the east: (1, 0) is blocked, so a diagonal.
        let first = free_cell_beside(&grid, IVec2::ZERO, from, |_| false).unwrap();
        assert!(first == IVec2::new(1, 1) || first == IVec2::new(1, -1), "{first}");
        // With that one taken, the other diagonal.
        let second = free_cell_beside(&grid, IVec2::ZERO, from, |c| c == first).unwrap();
        assert!(second.x == 1 && second != first, "{second}");
        // Everything taken: nothing.
        assert_eq!(free_cell_beside(&grid, IVec2::ZERO, from, |_| true), None);
    }

    #[test]
    fn set_path_drops_the_start_cell() {
        let mut brain = Brain::new(IVec2::ZERO, 3, 0.0);
        brain.set_path(vec![IVec2::new(0, 0), IVec2::new(1, 0), IVec2::new(2, 1)]);
        assert_eq!(brain.path, vec![IVec2::new(2, 1), IVec2::new(1, 0)]);
    }
}
