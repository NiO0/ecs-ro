//! The Test Field: a flat 48×48-cell level with one zone per core system (PLAN.md §7).
//! Built procedurally until the glTF level pipeline lands in M8.
//!
//! Scale follows RO: a cell is small (about half a metre), so a character is ~3 cells tall
//! and props are sized against that.

use std::f32::consts::{FRAC_PI_2, TAU};

use bevy::{
    light::{CascadeShadowConfigBuilder, NotShadowCaster},
    prelude::*,
};

use super::{
    cell_center,
    geometry::{flat_shaded, with_world_uvs},
    textures::{self, rand01},
    walk_grid::WalkGrid,
};
use crate::look::{Lamp, Sun};
use crate::mobs::Spawner;

pub const HALF_SIZE: i32 = 24;
pub const PLAYER_SPAWN: IVec2 = IVec2::new(0, 0);
const LAMP_CELL: IVec2 = IVec2::new(-3, -3);
const DUMMY_CELL: IVec2 = IVec2::new(0, 13);

#[derive(Clone, Copy)]
enum Surface {
    BorderWall,
    Brick,
    Crate,
}

/// An axis-aligned box covering whole cells. M3 bakes these into the walk grid.
struct Block {
    min: IVec2,
    size: IVec2,
    height: f32,
    surface: Surface,
}

const fn block(x: i32, z: i32, w: i32, d: i32, height: f32, surface: Surface) -> Block {
    Block {
        min: IVec2::new(x, z),
        size: IVec2::new(w, d),
        height,
        surface,
    }
}

const BLOCKS: &[Block] = &[
    // Border walls: low, so they never hide the player.
    block(-24, -24, 48, 1, 1.6, Surface::BorderWall),
    block(-24, 23, 48, 1, 1.6, Surface::BorderWall),
    block(-24, -23, 1, 46, 1.6, Surface::BorderWall),
    block(23, -23, 1, 46, 1.6, Surface::BorderWall),
    // Obstacle course (west).
    block(-18, -2, 1, 1, 1.0, Surface::Crate),
    block(-16, -2, 1, 1, 1.0, Surface::Crate),
    block(-17, 0, 1, 1, 1.0, Surface::Crate),
    block(-14, 0, 2, 2, 2.0, Surface::Crate),
    // Diagonal gap: these two crates touch only at a corner (corner-cutting test).
    block(-12, 4, 1, 1, 1.0, Surface::Crate),
    block(-11, 5, 1, 1, 1.0, Surface::Crate),
    // Pillars.
    block(-19, 4, 1, 1, 5.0, Surface::Brick),
    block(-19, 7, 1, 1, 5.0, Surface::Brick),
    block(-15, 7, 1, 1, 5.0, Surface::Brick),
    // L-wall (wall sliding test).
    block(-9, -3, 1, 6, 3.0, Surface::Brick),
    block(-8, 2, 3, 1, 3.0, Surface::Brick),
    // 1-cell corridor along row z = 11.
    block(-18, 10, 6, 1, 3.0, Surface::Brick),
    block(-18, 12, 6, 1, 3.0, Surface::Brick),
    // Occlusion test (east): a tall wall the camera can end up behind.
    block(9, 2, 8, 1, 7.0, Surface::Brick),
    block(13, -2, 1, 1, 5.0, Surface::Brick),
];

#[derive(Clone, Copy)]
enum Ground {
    Plaza,
    Meadow,
    Dirt,
    Slab,
}

struct Patch {
    min: IVec2,
    size: IVec2,
    ground: Ground,
}

const fn patch(x: i32, z: i32, w: i32, d: i32, ground: Ground) -> Patch {
    Patch {
        min: IVec2::new(x, z),
        size: IVec2::new(w, d),
        ground,
    }
}

const PATCHES: &[Patch] = &[
    patch(-4, -4, 8, 8, Ground::Plaza),     // spawn plaza
    patch(6, -20, 15, 14, Ground::Meadow),  // slime meadow (NE)
    patch(-20, -20, 14, 12, Ground::Dirt),  // wolf den (NW)
    patch(-4, 10, 8, 6, Ground::Dirt),      // training dummy pad (S)
    patch(6, 11, 4, 3, Ground::Slab),       // item test pad
];

const TREES: &[(i32, i32)] = &[
    (-22, -22), (-21, -15), (-22, -6), (-22, 15), (-21, 21), (-14, 21), (-7, 21), (8, 21),
    (15, 21), (21, 18), (21, 9), (21, -4), (21, -13), (21, -21), (13, -22), (3, -22),
    (-4, -21), (-12, -22),
];
const DEAD_TREES: &[(i32, i32)] = &[(-17, -17), (-10, -13), (-15, -10)];

/// (monster, count, centre cell, radius, respawn seconds)
const SPAWNERS: &[(&str, usize, IVec2, i32, f32)] = &[
    // Slime meadow (NE): passive monsters for targeting and looting.
    ("mobs/drops.mob.ron", 6, IVec2::new(13, -13), 6, 5.0),
    // Wolf den (NW): aggressive monsters that chase around the dead trees and rocks.
    ("mobs/angry_drops.mob.ron", 2, IVec2::new(-13, -14), 5, 8.0),
];
const ROCKS: &[(i32, i32)] = &[
    (-13, -17), (-8, -18), (-18, -12), (10, -16), (17, -9), (5, 18), (-12, 17),
];

/// Bakes every blocking object (blocks, trees, rocks, lamp, dummy) into the walk grid.
pub fn walk_grid() -> WalkGrid {
    let mut grid = WalkGrid::new(IVec2::splat(-HALF_SIZE), IVec2::splat(HALF_SIZE * 2));
    for b in BLOCKS {
        grid.block_rect(b.min, b.size);
    }
    for &(x, z) in TREES.iter().chain(DEAD_TREES).chain(ROCKS) {
        grid.block(IVec2::new(x, z));
    }
    grid.block(LAMP_CELL);
    grid.block(DUMMY_CELL);
    grid
}

struct Materials {
    grass: Handle<StandardMaterial>,
    outer_grass: Handle<StandardMaterial>,
    meadow: Handle<StandardMaterial>,
    dirt: Handle<StandardMaterial>,
    plaza: Handle<StandardMaterial>,
    slab: Handle<StandardMaterial>,
    border_wall: Handle<StandardMaterial>,
    brick: Handle<StandardMaterial>,
    crate_wood: Handle<StandardMaterial>,
    bark: Handle<StandardMaterial>,
    dead_bark: Handle<StandardMaterial>,
    leaves: [Handle<StandardMaterial>; 2],
    rock: Handle<StandardMaterial>,
    iron: Handle<StandardMaterial>,
    lantern: Handle<StandardMaterial>,
    straw: Handle<StandardMaterial>,
}

impl Materials {
    fn new(materials: &mut Assets<StandardMaterial>, images: &mut Assets<Image>) -> Self {
        let mut textured = |image: Image, tint: Color| {
            materials.add(StandardMaterial {
                base_color: tint,
                base_color_texture: Some(images.add(image)),
                perceptual_roughness: 0.95,
                reflectance: 0.15,
                ..default()
            })
        };
        let grass = textured(textures::grass(1, false), Color::WHITE);
        let outer_grass = textured(textures::grass(2, false), Color::srgb(0.78, 0.84, 0.8));
        let meadow = textured(textures::grass(3, true), Color::srgb(1.05, 1.08, 1.0));
        let dirt = textured(textures::dirt(4), Color::WHITE);
        let plaza = textured(textures::stone_tiles(5, 16, &textures::PLAZA_STONE), Color::WHITE);
        let slab = textured(textures::stone_tiles(6, 32, &textures::SLAB_STONE), Color::WHITE);
        let border_wall = textured(textures::bricks(7, &textures::MOSSY_BRICK), Color::WHITE);
        let brick = textured(textures::bricks(8, &textures::CASTLE_BRICK), Color::WHITE);
        let crate_wood = textured(textures::crate_wood(9), Color::WHITE);
        let lantern = materials.add(StandardMaterial {
            base_color: Color::srgb(1.0, 0.85, 0.6),
            emissive: LinearRgba::rgb(24.0, 13.0, 5.0),
            ..default()
        });

        let mut flat = |color: Color| {
            materials.add(StandardMaterial {
                base_color: color,
                perceptual_roughness: 0.9,
                reflectance: 0.15,
                ..default()
            })
        };
        Self {
            grass,
            outer_grass,
            meadow,
            dirt,
            plaza,
            slab,
            border_wall,
            brick,
            crate_wood,
            bark: flat(Color::srgb(0.36, 0.25, 0.16)),
            dead_bark: flat(Color::srgb(0.42, 0.38, 0.33)),
            leaves: [flat(Color::srgb(0.22, 0.45, 0.2)), flat(Color::srgb(0.3, 0.55, 0.23))],
            rock: flat(Color::srgb(0.5, 0.5, 0.48)),
            iron: flat(Color::srgb(0.12, 0.12, 0.14)),
            lantern,
            straw: flat(Color::srgb(0.78, 0.66, 0.38)),
        }
    }
}

pub fn spawn_test_field(
    mut commands: Commands,
    mut meshes: ResMut<Assets<Mesh>>,
    mut materials: ResMut<Assets<StandardMaterial>>,
    mut images: ResMut<Assets<Image>>,
    asset_server: Res<AssetServer>,
) {
    commands.insert_resource(walk_grid());
    let mats = Materials::new(&mut materials, &mut images);
    let root = commands
        .spawn((Name::new("Test Field"), Transform::default(), Visibility::default()))
        .id();

    for &(mob, count, center, radius, respawn_secs) in SPAWNERS {
        commands.spawn((
            Name::new(format!("Spawner ({mob})")),
            Spawner::new(asset_server.load(mob), count, center, radius, respawn_secs),
            Transform::from_translation(cell_center(center)),
            ChildOf(root),
        ));
    }

    // Sun. Direction, colour and intensity are driven by LookSettings.
    commands.spawn((
        Name::new("Sun"),
        Sun,
        DirectionalLight {
            shadow_maps_enabled: true,
            ..default()
        },
        CascadeShadowConfigBuilder {
            num_cascades: 2,
            minimum_distance: 5.0,
            first_cascade_far_bound: 45.0,
            maximum_distance: 120.0,
            ..default()
        }
        .build(),
        ChildOf(root),
    ));

    // Ground: the playable field plus a darker field around it so the horizon is never empty.
    let size = (HALF_SIZE * 2) as f32;
    commands.spawn((
        Name::new("Ground"),
        Mesh3d(meshes.add(with_world_uvs(
            Plane3d::default().mesh().size(size, size).build(),
            Vec3::ZERO,
            2.0,
        ))),
        MeshMaterial3d(mats.grass.clone()),
        ChildOf(root),
    ));
    commands.spawn((
        Name::new("Outer Ground"),
        Mesh3d(meshes.add(with_world_uvs(
            Plane3d::default().mesh().size(260.0, 260.0).build(),
            Vec3::ZERO,
            2.0,
        ))),
        MeshMaterial3d(mats.outer_grass.clone()),
        Transform::from_xyz(0.0, -0.02, 0.0),
        ChildOf(root),
    ));

    for p in PATCHES {
        let size = p.size.as_vec2();
        let center = Vec3::new(p.min.x as f32 + size.x / 2.0, 0.004, p.min.y as f32 + size.y / 2.0);
        let material = match p.ground {
            Ground::Plaza => &mats.plaza,
            Ground::Meadow => &mats.meadow,
            Ground::Dirt => &mats.dirt,
            Ground::Slab => &mats.slab,
        };
        commands.spawn((
            Name::new("Ground Patch"),
            Mesh3d(meshes.add(with_world_uvs(
                Plane3d::default().mesh().size(size.x, size.y).build(),
                center,
                2.0,
            ))),
            MeshMaterial3d(material.clone()),
            Transform::from_translation(center),
            ChildOf(root),
        ));
    }

    for b in BLOCKS {
        let size = Vec3::new(b.size.x as f32, b.height, b.size.y as f32);
        let center = Vec3::new(b.min.x as f32, 0.0, b.min.y as f32) + size / 2.0;
        let (material, units_per_tile) = match b.surface {
            Surface::BorderWall => (&mats.border_wall, 2.0),
            Surface::Brick => (&mats.brick, 2.0),
            Surface::Crate => (&mats.crate_wood, 1.0),
        };
        commands.spawn((
            Name::new("Block"),
            Mesh3d(meshes.add(with_world_uvs(Mesh::from(Cuboid::from_size(size)), center, units_per_tile))),
            MeshMaterial3d(material.clone()),
            Transform::from_translation(center),
            ChildOf(root),
        ));
    }

    // Trees inside the walls, plus a ring outside them for depth.
    let foliage = meshes.add(flat_shaded(Sphere::new(1.0).mesh().ico(1).expect("valid ico")));
    let trunk = meshes.add(Cylinder::new(0.18, 1.4));
    let spawn_tree = |commands: &mut Commands, pos: Vec3, seed: i32| {
        let scale = 1.9 + rand01(seed, 1, 11) * 0.8;
        let turn = rand01(seed, 2, 11) * TAU;
        commands
            .spawn((
                Name::new("Tree"),
                Transform::from_translation(pos)
                    .with_rotation(Quat::from_rotation_y(turn))
                    .with_scale(Vec3::splat(scale)),
                Visibility::default(),
                ChildOf(root),
            ))
            .with_children(|tree| {
                tree.spawn((
                    Mesh3d(trunk.clone()),
                    MeshMaterial3d(mats.bark.clone()),
                    Transform::from_xyz(0.0, 0.7, 0.0),
                ));
                tree.spawn((
                    Mesh3d(foliage.clone()),
                    MeshMaterial3d(mats.leaves[0].clone()),
                    Transform::from_xyz(0.0, 2.0, 0.0).with_scale(Vec3::new(1.3, 1.1, 1.3)),
                ));
                tree.spawn((
                    Mesh3d(foliage.clone()),
                    MeshMaterial3d(mats.leaves[1].clone()),
                    Transform::from_xyz(0.15, 2.85, -0.1).with_scale(Vec3::splat(0.8)),
                ));
            });
    };
    for (i, &(x, z)) in TREES.iter().enumerate() {
        spawn_tree(&mut commands, cell_center(IVec2::new(x, z)), i as i32);
    }
    for i in 0..70 {
        let angle = i as f32 / 70.0 * TAU + rand01(i, 3, 12) * 0.08;
        let radius = 29.0 + rand01(i, 4, 12) * 16.0;
        let pos = Vec3::new(angle.cos() * radius, 0.0, angle.sin() * radius);
        spawn_tree(&mut commands, pos, 100 + i);
    }

    let branch = meshes.add(Cylinder::new(0.07, 0.9));
    for &(x, z) in DEAD_TREES {
        commands
            .spawn((
                Name::new("Dead Tree"),
                Transform::from_translation(cell_center(IVec2::new(x, z))).with_scale(Vec3::splat(2.0)),
                Visibility::default(),
                ChildOf(root),
            ))
            .with_children(|tree| {
                tree.spawn((
                    Mesh3d(trunk.clone()),
                    MeshMaterial3d(mats.dead_bark.clone()),
                    Transform::from_xyz(0.0, 0.7, 0.0).with_scale(Vec3::new(0.8, 1.3, 0.8)),
                ));
                for (side, height) in [(1.0, 1.2), (-1.0, 1.6)] {
                    tree.spawn((
                        Mesh3d(branch.clone()),
                        MeshMaterial3d(mats.dead_bark.clone()),
                        Transform::from_xyz(side * 0.3, height, 0.0)
                            .with_rotation(Quat::from_rotation_z(-side * 0.8)),
                    ));
                }
            });
    }

    let rock = meshes.add(flat_shaded(Sphere::new(1.0).mesh().ico(0).expect("valid ico")));
    for (i, &(x, z)) in ROCKS.iter().enumerate() {
        let i = i as i32;
        commands.spawn((
            Name::new("Rock"),
            Mesh3d(rock.clone()),
            MeshMaterial3d(mats.rock.clone()),
            Transform::from_translation(cell_center(IVec2::new(x, z)) + Vec3::Y * 0.25)
                .with_rotation(Quat::from_rotation_y(rand01(i, 5, 13) * TAU))
                .with_scale(Vec3::new(0.55, 0.4, 0.45) * (1.3 + rand01(i, 6, 13) * 0.7)),
            ChildOf(root),
        ));
    }

    // Lamp post on the plaza: tests point lights, point-light shadows and bloom.
    // The lantern hangs from a side arm so the pole never sits under the light.
    let lantern_pos = Vec3::new(0.6, 2.65, 0.0);
    commands
        .spawn((
            Name::new("Lamp Post"),
            Transform::from_translation(cell_center(LAMP_CELL)).with_scale(Vec3::splat(1.7)),
            Visibility::default(),
            ChildOf(root),
        ))
        .with_children(|lamp| {
            for (mesh, pos) in [
                (meshes.add(Cuboid::new(0.4, 0.2, 0.4)), Vec3::new(0.0, 0.1, 0.0)),
                (meshes.add(Cylinder::new(0.07, 3.0)), Vec3::new(0.0, 1.5, 0.0)),
                (meshes.add(Cuboid::new(0.75, 0.06, 0.06)), Vec3::new(0.33, 2.95, 0.0)),
            ] {
                lamp.spawn((
                    Mesh3d(mesh),
                    MeshMaterial3d(mats.iron.clone()),
                    Transform::from_translation(pos),
                ));
            }
            lamp.spawn((
                Mesh3d(meshes.add(Cuboid::new(0.28, 0.34, 0.28))),
                MeshMaterial3d(mats.lantern.clone()),
                Transform::from_translation(lantern_pos),
                NotShadowCaster,
            ));
            lamp.spawn((
                Mesh3d(meshes.add(Cuboid::new(0.38, 0.07, 0.38))),
                MeshMaterial3d(mats.iron.clone()),
                Transform::from_translation(lantern_pos + Vec3::Y * 0.2),
                NotShadowCaster,
            ));
            lamp.spawn((
                Lamp,
                PointLight {
                    range: 16.0,
                    radius: 0.12,
                    shadow_maps_enabled: true,
                    ..default()
                },
                Transform::from_translation(lantern_pos),
            ));
        });

    // Training dummy: a straw-stuffed post.
    commands
        .spawn((
            Name::new("Training Dummy"),
            Transform::from_translation(cell_center(DUMMY_CELL)).with_scale(Vec3::splat(1.8)),
            Visibility::default(),
            ChildOf(root),
        ))
        .with_children(|dummy| {
            dummy.spawn((
                Mesh3d(meshes.add(Cylinder::new(0.1, 1.7))),
                MeshMaterial3d(mats.bark.clone()),
                Transform::from_xyz(0.0, 0.85, 0.0),
            ));
            dummy.spawn((
                Mesh3d(meshes.add(Cylinder::new(0.28, 0.75))),
                MeshMaterial3d(mats.straw.clone()),
                Transform::from_xyz(0.0, 1.25, 0.0),
            ));
            dummy.spawn((
                Mesh3d(meshes.add(Cylinder::new(0.06, 1.2))),
                MeshMaterial3d(mats.bark.clone()),
                Transform::from_xyz(0.0, 1.4, 0.0).with_rotation(Quat::from_rotation_z(FRAC_PI_2)),
            ));
            dummy.spawn((
                Mesh3d(meshes.add(Sphere::new(0.24))),
                MeshMaterial3d(mats.straw.clone()),
                Transform::from_xyz(0.0, 1.85, 0.0),
            ));
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn walk_grid_matches_layout() {
        let grid = walk_grid();
        assert!(grid.is_walkable(PLAYER_SPAWN));
        assert!(!grid.is_walkable(LAMP_CELL));
        assert!(!grid.is_walkable(DUMMY_CELL));
        // Diagonal-gap crates are blocked, the cells beside them are not.
        assert!(!grid.is_walkable(IVec2::new(-12, 4)) && !grid.is_walkable(IVec2::new(-11, 5)));
        assert!(grid.is_walkable(IVec2::new(-11, 4)) && grid.is_walkable(IVec2::new(-12, 5)));
        // The 1-cell corridor is open along its whole length.
        assert!((-18..-12).all(|x| grid.is_walkable(IVec2::new(x, 11))));
        assert!((-18..-12).all(|x| !grid.is_walkable(IVec2::new(x, 10))));
        // Border walls.
        assert!(!grid.is_walkable(IVec2::new(0, -24)) && !grid.is_walkable(IVec2::new(23, 0)));
    }

    #[test]
    fn decorations_sit_inside_the_walls() {
        for &(x, z) in TREES.iter().chain(DEAD_TREES).chain(ROCKS) {
            assert!(x > -HALF_SIZE && x < HALF_SIZE - 1 && z > -HALF_SIZE && z < HALF_SIZE - 1, "({x}, {z})");
        }
    }
}
