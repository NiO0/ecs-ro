//! Walls and trees that hide the player fade out (PLAN.md M9). Each frame, lines of sight run
//! from the camera to the player's feet, middle and head; any level mesh they pass through turns
//! see-through, smoothly, and comes back once it no longer hides the player.
//!
//! An object made of several materials is several meshes: they fade together, so a house never
//! leaves its door hanging in the air. The land itself (`floor_*`, `cliff*` and `water*` objects)
//! never fades, and nothing does while the player is in a room: its cut-away walls do the job there.
//!
//! A faded mesh gets its own alpha-blended copy of its (curved) material while it fades, so other
//! meshes sharing the material are untouched.

use bevy::{camera::primitives::Aabb, ecs::entity::EntityHashSet, gltf::GltfMaterialName, prelude::*};

use crate::camera::{MainCamera, update_camera_rig};
use crate::interior::{CutAway, Indoors};
use crate::level::bake::FLOOR_PREFIX;
use crate::player::Player;
use crate::sprite3d::SPRITE_SCALE;
use crate::world_curve::{CurvedMaterial, OutOfSight, Sway};

pub struct OcclusionPlugin;

impl Plugin for OcclusionPlugin {
    fn build(&self, app: &mut App) {
        app.add_systems(
            Update,
            (mark_land, find_occluders, fade_occluders)
                .chain()
                .after(update_camera_rig),
        );
    }
}

/// How solid the things that hide the player stay, all of them together.
const FADED_ALPHA: f32 = 0.4;
/// Time to fade fully out or back in.
const FADE_SECS: f32 = 0.2;
/// Heights on the player (units above the feet) the camera should always see.
const SIGHT_POINTS: [f32; 3] = [0.3 * SPRITE_SCALE, 1.4 * SPRITE_SCALE, 2.6 * SPRITE_SCALE];
/// Objects flatter than this (ground, rugs, shadows, rings) never hide anything.
const MIN_HEIGHT: f32 = 0.3;

/// A mesh that is (or was just) hiding the player, with the material it had before.
#[derive(Component)]
pub(crate) struct Faded {
    pub(crate) original: Handle<CurvedMaterial>,
    alpha: f32,
    /// What `alpha` eases towards: 1 once it no longer hides the player.
    goal: f32,
}

/// How solid each of `count` objects in a row may stay, so that the player shows through all of
/// them as well as through a single one (an inn's roof, front and back wall, or a thick wood).
fn shared_alpha(count: usize) -> f32 {
    1.0 - (1.0 - FADED_ALPHA).powf(1.0 / count.max(1) as f32)
}

/// What the land's objects are named with: these never fade.
const LAND: [&str; 3] = [FLOOR_PREFIX, "cliff", "water"];

/// A mesh of the land: the ground, a cliff or a sheet of water.
#[derive(Component)]
pub(crate) struct Land;

/// Finds the meshes of a loaded level's land. (The object is the mesh's parent: the
/// glTF loader makes one child per material.)
fn mark_land(mut commands: Commands, parts: Query<(Entity, &ChildOf), Added<GltfMaterialName>>, names: Query<&Name>) {
    for (entity, object) in &parts {
        if names
            .get(object.parent())
            .is_ok_and(|n| LAND.iter().any(|prefix| n.as_str().starts_with(prefix)))
        {
            commands.entity(entity).insert(Land);
        }
    }
}

#[allow(clippy::type_complexity)]
fn find_occluders(
    mut commands: Commands,
    camera: Single<&GlobalTransform, With<MainCamera>>,
    player: Single<&Transform, With<Player>>,
    indoors: Res<Indoors>,
    mut meshes: Query<
        (
            Entity,
            &Aabb,
            &GlobalTransform,
            &MeshMaterial3d<CurvedMaterial>,
            Option<&mut Faded>,
            Option<&ChildOf>,
            Has<GltfMaterialName>,
        ),
        (
            With<Mesh3d>,
            Without<Sway>,
            Without<CutAway>,
            Without<Land>,
            Without<OutOfSight>,
        ),
    >,
    mut materials: ResMut<Assets<CurvedMaterial>>,
    mut hiding: Local<EntityHashSet>,
) {
    let eye = camera.translation();
    let feet = player.translation;
    // The object a mesh is part of: its parent, for a level's meshes.
    let object = |entity: Entity, parent: Option<&ChildOf>, gltf: bool| match parent {
        Some(parent) if gltf => parent.parent(),
        _ => entity,
    };
    hiding.clear();
    for (entity, aabb, transform, _, _, parent, gltf) in &meshes {
        if indoors.room.is_some() {
            break;
        }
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
        if hides {
            hiding.insert(object(entity, parent, gltf));
        }
    }
    let see_through_goal = shared_alpha(hiding.len());
    for (entity, _, _, material, faded, parent, gltf) in &mut meshes {
        let hides = hiding.contains(&object(entity, parent, gltf));
        match (faded, hides) {
            (Some(mut faded), _) => faded.goal = if hides { see_through_goal } else { 1.0 },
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
                        goal: see_through_goal,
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
        let alpha = if faded.alpha > faded.goal {
            (faded.alpha - step).max(faded.goal)
        } else {
            (faded.alpha + step).min(faded.goal)
        };
        if alpha >= 1.0 {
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
    fn the_player_shows_through_many_things_as_well_as_through_one() {
        assert!((shared_alpha(1) - FADED_ALPHA).abs() < 1e-6);
        for count in 1..8 {
            let shows = (1.0 - shared_alpha(count)).powi(count as i32);
            assert!((shows - (1.0 - FADED_ALPHA)).abs() < 1e-5, "{count}: {shows}");
        }
        assert_eq!(shared_alpha(0), shared_alpha(1));
    }

    /// A house in front of the player fades whole, door and all; the ground, a cliff and a house
    /// to the side stay solid; and indoors nothing fades.
    #[test]
    fn a_house_fades_as_one_and_the_land_never_does() {
        let mut app = App::new();
        app.add_plugins((MinimalPlugins, AssetPlugin::default()))
            .init_asset::<CurvedMaterial>()
            .init_resource::<Indoors>()
            .add_systems(Update, (mark_land, find_occluders).chain());
        let world = app.world_mut();
        world.spawn((MainCamera, GlobalTransform::from_xyz(0.0, 20.0, 20.0)));
        world.spawn((Player, Transform::default()));
        let material = world
            .resource_mut::<Assets<CurvedMaterial>>()
            .add(CurvedMaterial::default());
        // An object at x with a big mesh, and a small one off to its side that hides nothing.
        let mut object = |name: &str, x: f32| {
            let parent = world.spawn((Name::new(name.to_string()), Transform::default())).id();
            [(0.0, 2.0), (4.0, 0.3)].map(|(aside, half)| {
                world
                    .spawn((
                        ChildOf(parent),
                        GltfMaterialName("plaster".into()),
                        Mesh3d::default(),
                        MeshMaterial3d(material.clone()),
                        GlobalTransform::from_xyz(x + aside, 2.0, 4.0),
                        Aabb {
                            center: Vec3::ZERO.into(),
                            half_extents: Vec3::splat(half).into(),
                        },
                    ))
                    .id()
            })
        };
        let house = object("house", 0.0);
        let solid = [
            object("house_1", 20.0),
            object("floor_ground", 0.0),
            object("cliff_2", 0.0),
        ];
        app.update();
        app.update();
        let faded = |app: &App, meshes: &[Entity]| -> Vec<bool> {
            meshes
                .iter()
                .map(|&e| app.world().get::<Faded>(e).is_some_and(|f| f.goal < 1.0))
                .collect()
        };
        assert_eq!(faded(&app, &house), [true, true]);
        for meshes in solid {
            assert_eq!(faded(&app, &meshes), [false, false]);
        }
        app.world_mut().resource_mut::<Indoors>().room = Some(0);
        app.update();
        assert_eq!(faded(&app, &house), [false, false]);
    }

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
