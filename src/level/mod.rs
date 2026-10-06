//! Levels. M1 builds the Test Field procedurally; M8 replaces it with glTF + `.level.ron` loading.
//!
//! Grid convention (shared by collision, AI and spawns): 1 world unit = 1 cell, Y is up,
//! cell (x, z) covers world [x, x+1) × [z, z+1), and north is −Z.

pub mod geometry;
pub mod test_field;
pub mod textures;
pub mod walk_grid;

use bevy::prelude::*;

pub struct LevelPlugin;

impl Plugin for LevelPlugin {
    fn build(&self, app: &mut App) {
        app.add_systems(Startup, test_field::spawn_test_field);
    }
}

/// World-space point on the ground at the centre of `cell`.
pub fn cell_center(cell: IVec2) -> Vec3 {
    Vec3::new(cell.x as f32 + 0.5, 0.0, cell.y as f32 + 0.5)
}
