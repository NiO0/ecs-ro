//! 8-way movement on the walk grid (PLAN.md §5.1).
//!
//! Gameplay is simulated in `FixedUpdate` on [`SimPosition`]; the rendered `Transform`
//! is interpolated between the last two steps so motion stays smooth at any frame rate.
//! Anything with a [`Mover`] moves the same way: the player's intent comes from input,
//! mobs' intent will come from AI.

mod dir8;

pub use dir8::{snap_8, Dir8};

use bevy::prelude::*;

use crate::level::walk_grid::WalkGrid;

pub struct MovementPlugin;

impl Plugin for MovementPlugin {
    fn build(&self, app: &mut App) {
        app.configure_sets(
            FixedUpdate,
            (SimSystems::Intent, SimSystems::Movement, SimSystems::Combat).chain(),
        )
            .add_systems(FixedUpdate, apply_movement.in_set(SimSystems::Movement))
            .add_systems(
                RunFixedMainLoop,
                interpolate_transforms.in_set(RunFixedMainLoopSystems::AfterFixedMainLoop),
            );
    }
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

fn apply_movement(
    time: Res<Time>,
    grid: Option<Res<WalkGrid>>,
    mut movers: Query<(&Mover, &MoveIntent, &mut SimPosition, &mut Facing)>,
) {
    let dt = time.delta_secs();
    for (mover, intent, mut pos, mut facing) in &mut movers {
        pos.previous = pos.current;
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

fn interpolate_transforms(
    fixed_time: Res<Time<Fixed>>,
    mut query: Query<(&SimPosition, &mut Transform)>,
) {
    let alpha = fixed_time.overstep_fraction();
    for (pos, mut transform) in &mut query {
        let p = pos.previous.lerp(pos.current, alpha);
        transform.translation.x = p.x;
        transform.translation.z = p.y;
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
