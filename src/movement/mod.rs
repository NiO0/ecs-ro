//! 8-way movement on the walk grid (PLAN.md §5.1).
//!
//! Gameplay is simulated in `FixedUpdate` on [`SimPosition`]; the rendered `Transform`
//! is interpolated between the last two steps so motion stays smooth at any frame rate.
//! Anything with a [`Mover`] moves the same way: the player's intent comes from input,
//! mobs' intent will come from AI.

mod dir8;

pub use dir8::{Dir8, snap_8};

use bevy::prelude::*;

use crate::level::walk_grid::{OutdoorGrid, WalkGrid};

pub struct MovementPlugin;

impl Plugin for MovementPlugin {
    fn build(&self, app: &mut App) {
        app.configure_sets(
            FixedUpdate,
            (SimSystems::Intent, SimSystems::Movement, SimSystems::Combat).chain(),
        )
        .add_systems(
            FixedUpdate,
            (apply_movement, run_dashes).chain().in_set(SimSystems::Movement),
        )
        .add_systems(
            RunFixedMainLoop,
            interpolate_transforms.in_set(RunFixedMainLoopSystems::AfterFixedMainLoop),
        );
    }
}

/// A quick dash (a skill's leap, a monster's lunge): the unit moves at `velocity` (cells per
/// second) for `remaining` cells, sliding along walls, instead of walking. It ends early at a
/// wall.
#[derive(Component, Debug, Clone, Copy)]
pub struct Dash {
    pub velocity: Vec2,
    pub remaining: f32,
}

/// Moves dashing units after the walkers (a dash overrides walking for its moment).
fn run_dashes(
    mut commands: Commands,
    time: Res<Time>,
    grid: Option<Res<WalkGrid>>,
    outdoor: Option<Res<OutdoorGrid>>,
    mut dashers: Query<(Entity, &mut Dash, &Mover, &mut SimPosition, Has<StaysOutdoors>)>,
) {
    let dt = time.delta_secs();
    for (entity, mut dash, mover, mut pos, stays_outdoors) in &mut dashers {
        let grid = match (&outdoor, stays_outdoors) {
            (Some(outdoor), true) => Some(&outdoor.0),
            _ => grid.as_deref(),
        };
        let speed = dash.velocity.length();
        let step = (speed * dt).min(dash.remaining);
        if step <= 1e-4 || speed <= 1e-4 {
            commands.entity(entity).remove::<Dash>();
            continue;
        }
        let delta = dash.velocity / speed * step;
        let from = pos.current;
        pos.current = match grid {
            Some(grid) => grid.slide(pos.current, delta, mover.radius),
            None => pos.current + delta,
        };
        dash.remaining -= step;
        // Stopped short by a wall: the dash is over.
        if pos.current.distance(from) < step * 0.3 || dash.remaining <= 0.0 {
            commands.entity(entity).remove::<Dash>();
        }
    }
}

/// Frozen for a moment by a blow landing (see `combat::juice`): the unit doesn't move and its
/// sprite holds its frame, so the blow seems to land with weight.
#[derive(Component, Debug, Clone, Copy)]
pub struct HitStop {
    pub remaining: f32,
    /// The one struck trembles in place; the striker just holds still.
    pub tremble: bool,
}

/// Ordering of the fixed-step simulation.
#[derive(SystemSet, Debug, Clone, PartialEq, Eq, Hash)]
pub enum SimSystems {
    /// Decide what each unit wants to do (input, AI).
    Intent,
    /// Move units.
    Movement,
    /// Swing, hit, die.
    Combat,
}

/// A unit that walks on the grid.
#[derive(Component, Reflect, Clone, Copy, Debug)]
#[reflect(Component)]
#[require(MoveIntent, Facing)]
pub struct Mover {
    /// Cells per second.
    pub speed: f32,
    /// Collision circle radius in cells.
    pub radius: f32,
}

/// A unit that never steps into buildings (monsters): it collides with the
/// [`OutdoorGrid`], where every room's cells are blocked.
#[derive(Component, Default)]
pub struct StaysOutdoors;

/// Desired ground direction `(x, z)` for this step; zero means stand still.
#[derive(Component, Reflect, Clone, Copy, Debug, Default)]
#[reflect(Component)]
pub struct MoveIntent(pub Vec2);

#[derive(Component, Reflect, Clone, Copy, Debug, Default, PartialEq, Eq)]
#[reflect(Component)]
pub struct Facing(pub Dir8);

/// Simulated ground position `(x, z)`; the Transform is interpolated from it.
#[derive(Component, Reflect, Clone, Copy, Debug)]
#[reflect(Component)]
pub struct SimPosition {
    pub current: Vec2,
    pub previous: Vec2,
}

impl SimPosition {
    pub fn at(pos: Vec2) -> Self {
        Self {
            current: pos,
            previous: pos,
        }
    }
}

/// Centre of a cell on the ground plane `(x, z)`.
pub fn cell_center_2d(cell: IVec2) -> Vec2 {
    cell.as_vec2() + 0.5
}

/// Steers towards the next waypoint's centre (waypoints stored next-last), dropping waypoints
/// as they are reached. `step` is how far the unit moves this tick. Returns the move direction.
pub fn follow_path(path: &mut Vec<IVec2>, here: Vec2, step: f32) -> Vec2 {
    while let Some(&next) = path.last() {
        let to = cell_center_2d(next) - here;
        if to.length() > step.max(0.05) {
            return to.normalize();
        }
        path.pop();
    }
    Vec2::ZERO
}

/// Turns a path from `WalkGrid::find_path` (start cell first) into waypoints for
/// [`follow_path`]: next waypoint last, start cell dropped.
pub fn into_waypoints(mut cells: Vec<IVec2>) -> Vec<IVec2> {
    cells.reverse();
    cells.pop();
    cells
}

pub fn apply_movement(
    time: Res<Time>,
    grid: Option<Res<WalkGrid>>,
    outdoor: Option<Res<OutdoorGrid>>,
    mut movers: Query<(
        &Mover,
        &MoveIntent,
        &mut SimPosition,
        &mut Facing,
        Has<StaysOutdoors>,
        Has<HitStop>,
    )>,
) {
    let dt = time.delta_secs();
    for (mover, intent, mut pos, mut facing, stays_outdoors, frozen) in &mut movers {
        let grid = match (&outdoor, stays_outdoors) {
            (Some(outdoor), true) => Some(&outdoor.0),
            _ => grid.as_deref(),
        };
        pos.previous = pos.current;
        if frozen {
            continue;
        }
        let Some(dir) = Dir8::from_vec(intent.0) else {
            continue;
        };
        // Face the intended direction even when a wall stops the move.
        facing.set_if_neq(Facing(dir));
        let delta = intent.0.normalize() * mover.speed * dt;
        pos.current = match &grid {
            Some(grid) => grid.slide(pos.current, delta, mover.radius),
            None => pos.current + delta,
        };
    }
}

/// Places units between their last two simulated positions, standing on the floor there.
fn interpolate_transforms(
    fixed_time: Res<Time<Fixed>>,
    grid: Option<Res<WalkGrid>>,
    mut query: Query<(&SimPosition, &mut Transform)>,
) {
    let alpha = fixed_time.overstep_fraction();
    for (pos, mut transform) in &mut query {
        let p = pos.previous.lerp(pos.current, alpha);
        transform.translation.x = p.x;
        transform.translation.z = p.y;
        transform.translation.y = grid.as_ref().map_or(0.0, |g| g.height_at(p));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn follow_path_walks_waypoints_in_order() {
        let mut path = into_waypoints(vec![IVec2::new(0, 0), IVec2::new(1, 0), IVec2::new(2, 0)]);
        assert_eq!(path, vec![IVec2::new(2, 0), IVec2::new(1, 0)]);
        // Standing on (0, 0): head east towards (1, 0).
        assert_eq!(follow_path(&mut path, Vec2::new(0.5, 0.5), 0.1), Vec2::X);
        // At (1, 0)'s centre: that waypoint is done, keep going to (2, 0).
        assert_eq!(follow_path(&mut path, Vec2::new(1.5, 0.5), 0.1), Vec2::X);
        assert_eq!(path, vec![IVec2::new(2, 0)]);
        assert_eq!(follow_path(&mut path, Vec2::new(2.49, 0.5), 0.1), Vec2::ZERO);
        assert!(path.is_empty());
    }
}
