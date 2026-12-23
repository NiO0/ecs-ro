//! Walls and trees that hide the player fade out (PLAN.md M9). Each frame, lines of sight run
//! from the camera to the player's feet, middle and head; any level mesh they pass through turns
//! see-through, smoothly, and comes back once it no longer hides the player.
//!
//! A faded mesh gets its own alpha-blended copy of its (curved) material while it fades, so other
//! meshes sharing the material are untouched.

use bevy::{camera::primitives::Aabb, prelude::*};

use crate::camera::{MainCamera, update_camera_rig};
use crate::interior::CutAway;
use crate::player::Player;
use crate::world_curve::{CurvedMaterial, Sway};

pub struct OcclusionPlugin;

impl Plugin for OcclusionPlugin {
    fn build(&self, app: &mut App) {
        app.add_systems(
            Update,
            (find_occluders, fade_occluders).chain().after(update_camera_rig),
        );
    }
}

/// How see-through a hiding object gets.
const FADED_ALPHA: f32 = 0.4;
/// Time to fade fully out or back in.
const FADE_SECS: f32 = 0.2;
/// Heights on the player (units above the feet) the camera should always see.
const SIGHT_POINTS: [f32; 3] = [0.3, 1.4, 2.6];
/// Objects flatter than this (ground, rugs, shadows, rings) never hide anything.
const MIN_HEIGHT: f32 = 0.3;

/// A mesh that is (or was just) hiding the player, with the material it had before.
#[derive(Component)]
pub(crate) struct Faded {
    pub(crate) original: Handle<CurvedMaterial>,
    alpha: f32,
    hiding: bool,
}

#[allow(clippy::type_complexity)]
fn find_occluders(
    mut commands: Commands,
    camera: Single<&GlobalTransform, With<MainCamera>>,
    player: Single<&Transform, With<Player>>,
    mut meshes: Query<
        (
            Entity,
            &Aabb,
            &GlobalTransform,
            &MeshMaterial3d<CurvedMaterial>,
            Option<&mut Faded>,
        ),
        (With<Mesh3d>, Without<Sway>, Without<CutAway>),
    >,
    mut materials: ResMut<Assets<CurvedMaterial>>,
) {
    let eye = camera.translation();
    let feet = player.translation;
    for (entity, aabb, transform, material, faded) in &mut meshes {
        let world = transform.affine();
        let center = Vec3::from(aabb.center);
        let half = Vec3::from(aabb.half_extents);
        let m = world.matrix3;
        let height = 2.0 * (m.x_axis.y.abs() * half.x + m.y_axis.y.abs() * half.y + m.z_axis.y.abs() * half.z);
        if height < MIN_HEIGHT {
            continue;
        }
        let inverse = world.inverse();
        let local_eye = inverse.transform_point3(eye);
        let hides = SIGHT_POINTS.iter().any(|&h| {
            let target = inverse.transform_point3(feet + Vec3::Y * h);
            segment_hits_box(local_eye, target, center, half)
        });
        match (faded, hides) {
            (Some(mut faded), _) => faded.hiding = hides,
            (None, true) => {
                let Some(original) = materials.get(&material.0) else {
                    continue;
                };
                let mut see_through = original.clone();
                see_through.base.alpha_mode = AlphaMode::Blend;
                let see_through = materials.add(see_through);
                commands.entity(entity).insert((
                    Faded {
                        original: material.0.clone(),
                        alpha: 1.0,
                        hiding: true,
                    },
                    MeshMaterial3d(see_through),
                ));
            }
            (None, false) => {}
        }
    }
}

/// Eases each faded mesh towards see-through or back, restoring its own material once solid.
fn fade_occluders(
    mut commands: Commands,
    time: Res<Time>,
    mut faded: Query<(Entity, &mut Faded, &MeshMaterial3d<CurvedMaterial>), Without<CutAway>>,
    mut materials: ResMut<Assets<CurvedMaterial>>,
) {
    let step = (1.0 - FADED_ALPHA) / FADE_SECS * time.delta_secs();
    for (entity, mut faded, material) in &mut faded {
        let alpha = if faded.hiding {
            (faded.alpha - step).max(FADED_ALPHA)
        } else {
            (faded.alpha + step).min(1.0)
        };
        if !faded.hiding && alpha >= 1.0 {
            commands
                .entity(entity)
                .insert(MeshMaterial3d(faded.original.clone()))
                .remove::<Faded>();
            continue;
        }
        if alpha != faded.alpha {
            faded.alpha = alpha;
            if let Some(mut see_through) = materials.get_mut(&material.0) {
                see_through.base.base_color.set_alpha(alpha);
            }
        }
    }
}

/// Whether the segment from `a` to `b` passes through the box `center ± half` (slab test).
fn segment_hits_box(a: Vec3, b: Vec3, center: Vec3, half: Vec3) -> bool {
    let d = b - a;
    let (mut enter, mut exit) = (0.0_f32, 1.0_f32);
    for i in 0..3 {
        let (lo, hi) = (center[i] - half[i], center[i] + half[i]);
        if d[i].abs() < 1e-6 {
            if a[i] < lo || a[i] > hi {
                return false;
            }
            continue;
        }
        let (mut near, mut far) = ((lo - a[i]) / d[i], (hi - a[i]) / d[i]);
        if near > far {
            std::mem::swap(&mut near, &mut far);
        }
        enter = enter.max(near);
        exit = exit.min(far);
        if enter > exit {
            return false;
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    const WALL: (Vec3, Vec3) = (Vec3::new(0.0, 2.0, 0.0), Vec3::new(4.0, 2.0, 0.5));

    #[test]
    fn a_wall_between_camera_and_player_hides_them() {
        let camera = Vec3::new(0.0, 30.0, 35.0);
        let behind = Vec3::new(0.0, 1.4, -3.0);
        assert!(segment_hits_box(camera, behind, WALL.0, WALL.1));
    }

    #[test]
    fn walls_beside_or_behind_the_player_do_not() {
        let camera = Vec3::new(0.0, 30.0, 35.0);
        // In front of the wall (between it and the camera).
        assert!(!segment_hits_box(camera, Vec3::new(0.0, 1.4, 3.0), WALL.0, WALL.1));
        // Off to the side.
        assert!(!segment_hits_box(camera, Vec3::new(10.0, 1.4, -3.0), WALL.0, WALL.1));
    }

    #[test]
    fn a_low_wall_only_hides_the_feet() {
        let camera = Vec3::new(0.0, 30.0, 35.0);
        let low = (Vec3::new(0.0, 0.5, 0.0), Vec3::new(4.0, 0.5, 0.5));
        assert!(segment_hits_box(camera, Vec3::new(0.0, 0.3, -1.0), low.0, low.1));
        assert!(!segment_hits_box(camera, Vec3::new(0.0, 2.6, -1.0), low.0, low.1));
    }
}
