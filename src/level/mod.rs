//! Levels (PLAN.md §6.1, M8). A level is a `.level.ron` file: its look comes from a Blender
//! `.glb` (with `col_*` boxes baked into the walk grid) or from a level built in code, plus
//! spawners, warps and lamps. Levels load at startup (`--level <path>` picks one, `--at x,z` the
//! cell to start on), switch through warps behind a short fade, cycle with F11, and rebuild when
//! their files change (as the Blender add-on, tools/blender, exports them).
//!
//! Grid convention (shared by collision, AI and spawns): 1 world unit = 1 cell, Y is up,
//! cell (x, z) covers world [x, x+1) × [z, z+1), and north is −Z.

pub mod bake;
pub mod def;
pub mod geometry;
pub mod ground;
pub mod test_field;
pub mod textures;
pub mod walk_grid;

use std::f32::consts::FRAC_PI_2;

use bevy::{
    asset::RecursiveDependencyLoadState,
    gltf::{Gltf, GltfMesh, GltfNode},
    light::NotShadowCaster,
    prelude::*,
};

use crate::args;
use crate::look::Sun;
use crate::mobs::Spawner;
use crate::movement::SimPosition;
use crate::player::Player;
use def::{LevelDef, LevelSource, WarpDef};
use walk_grid::WalkGrid;

pub struct LevelPlugin;

impl Plugin for LevelPlugin {
    fn build(&self, app: &mut App) {
        app.init_asset::<LevelDef>()
            .init_asset_loader::<def::LevelDefLoader>()
            .add_message::<GoToLevel>()
            .add_message::<LevelEntered>()
            .init_resource::<CurrentLevel>()
            .init_resource::<HostChoosesLevel>()
            .init_resource::<PlayerSpawn>()
            .init_resource::<LevelFade>()
            .init_resource::<WarpAssets>()
            .add_systems(Startup, (spawn_fade_overlay, start_level))
            .add_systems(
                Update,
                (
                    cycle_levels,
                    hot_reload,
                    request_levels,
                    build_pending_level,
                    trigger_warps,
                    fade,
                    spin_warps,
                    hide_collision_objects,
                )
                    .chain(),
            );
    }
}

/// The level shown when no `--level` is given.
pub const START_LEVEL: &str = "levels/test_field/test_field.level.ron";
/// How long the screen takes to go black before a switch, and to come back after it.
const FADE_OUT_SECS: f32 = 0.25;
const FADE_IN_SECS: f32 = 0.45;

/// World-space point on the ground at the centre of `cell`.
pub fn cell_center(cell: IVec2) -> Vec3 {
    Vec3::new(cell.x as f32 + 0.5, 0.0, cell.y as f32 + 0.5)
}

/// Belongs to the current level: despawned when the level is left or rebuilt.
#[derive(Component, Default)]
pub struct LevelScoped;

/// Go to a level (asset path of its `.level.ron`), arriving on `spawn` or its player spawn.
#[derive(Message, Clone, Debug)]
pub struct GoToLevel {
    pub path: String,
    pub spawn: Option<IVec2>,
}

/// A level was just built. The player moves to `spawn`; `None` (a hot reload) keeps them where
/// they are if that is still walkable.
#[derive(Message, Clone, Debug)]
pub struct LevelEntered {
    pub spawn: Option<IVec2>,
}

/// Where the player (re)spawns in the current level.
#[derive(Resource, Default, Debug)]
pub struct PlayerSpawn(pub IVec2);

#[derive(Resource, Default)]
pub struct CurrentLevel {
    /// The level being shown.
    pub shown: Option<Handle<LevelDef>>,
    pending: Option<Pending>,
    /// Its files changed again while it was being rebuilt: rebuild once more after.
    rebuild_again: bool,
}

impl CurrentLevel {
    /// Whether a level is loading or about to be swapped in.
    pub fn switching(&self) -> bool {
        self.pending.is_some()
    }

    /// Starts loading a level (asset path of its `.level.ron`); it is swapped in behind a fade.
    pub fn request(&mut self, asset_server: &AssetServer, path: &str, spawn: Option<IVec2>) {
        info!("Loading level {path}");
        self.pending = Some(Pending {
            handle: asset_server.load(path.to_string()),
            path: path.to_string(),
            spawn,
            fade: true,
        });
    }

    /// The level about to be shown, or else the one shown.
    pub fn path(&self) -> Option<String> {
        match &self.pending {
            Some(pending) => Some(pending.path.clone()),
            None => self.shown.as_ref()?.path().map(|p| p.to_string()),
        }
    }
}

/// Set while playing in someone else's world: the host decides the level, so this game's own
/// [`GoToLevel`] requests (warps, NPCs) are sent to the host instead of acted on (see `net`).
#[derive(Resource, Default)]
pub struct HostChoosesLevel(pub bool);

struct Pending {
    handle: Handle<LevelDef>,
    path: String,
    spawn: Option<IVec2>,
    /// Go black first (switching levels); hot reloads swap in place.
    fade: bool,
}

impl Pending {
    /// Rebuilding the level shown, in place (its files changed).
    fn reload(handle: Handle<LevelDef>) -> Self {
        Self {
            path: handle.path().map_or(String::new(), |p| p.to_string()),
            handle,
            spawn: None,
            fade: false,
        }
    }
}

/// Black overlay used while switching levels.
#[derive(Resource)]
struct LevelFade {
    alpha: f32,
    target: f32,
}

impl Default for LevelFade {
    /// The game starts black and fades in once the first level is built.
    fn default() -> Self {
        Self {
            alpha: 1.0,
            target: 1.0,
        }
    }
}

#[derive(Component)]
struct FadeOverlay;

fn spawn_fade_overlay(mut commands: Commands) {
    commands.spawn((
        Name::new("Level Fade"),
        FadeOverlay,
        Node {
            position_type: PositionType::Absolute,
            width: Val::Percent(100.0),
            height: Val::Percent(100.0),
            ..default()
        },
        BackgroundColor(Color::BLACK),
        GlobalZIndex(100),
    ));
}

/// Where the game starts instead of [`START_LEVEL`]: where the saved character last was. The
/// flags `--level` and `--at` win over it.
#[derive(Resource, Clone, Debug)]
pub struct ResumeAt(pub GoToLevel);

fn start_level(mut go: MessageWriter<GoToLevel>, resume: Option<Res<ResumeAt>>) {
    let (level, at) = (args::value("--level"), args::value("--at"));
    if let Some(resume) = resume
        && level.is_none()
        && at.is_none()
    {
        go.write(resume.0.clone());
        return;
    }
    go.write(GoToLevel {
        path: level.unwrap_or_else(|| START_LEVEL.to_string()),
        spawn: at.and_then(|at| parse_cell(&at)),
    });
}

/// A cell written `x,z` (as `--at` takes it).
fn parse_cell(text: &str) -> Option<IVec2> {
    let (x, z) = text.split_once(',')?;
    Some(IVec2::new(x.trim().parse().ok()?, z.trim().parse().ok()?))
}

fn request_levels(
    mut requests: MessageReader<GoToLevel>,
    mut current: ResMut<CurrentLevel>,
    host_chooses: Res<HostChoosesLevel>,
    asset_server: Res<AssetServer>,
) {
    for request in requests.read() {
        if !host_chooses.0 {
            current.request(&asset_server, &request.path, request.spawn);
        }
    }
}

/// Rebuilds the current level when its `.level.ron`, walkmap or `.glb` changes on disk.
fn hot_reload(
    mut level_events: MessageReader<AssetEvent<LevelDef>>,
    mut gltf_events: MessageReader<AssetEvent<Gltf>>,
    mut current: ResMut<CurrentLevel>,
    levels: Res<Assets<LevelDef>>,
) {
    let Some(shown) = current.shown.clone() else {
        level_events.clear();
        gltf_events.clear();
        return;
    };
    let gltf = levels.get(&shown).and_then(|l| match &l.source {
        LevelSource::Gltf(h) => Some(h.id()),
        LevelSource::Builtin(_) => None,
    });
    let level_changed = level_events
        .read()
        .any(|e| matches!(e, AssetEvent::Modified { id } if *id == shown.id()));
    let gltf_changed = gltf_events
        .read()
        .any(|e| matches!(e, AssetEvent::Modified { id } if Some(*id) == gltf));
    if !(level_changed || gltf_changed) {
        return;
    }
    // The .glb and the .level.ron are often written one after the other (an export): a change
    // in the middle of a rebuild gets a rebuild of its own.
    match &current.pending {
        Some(pending) if !pending.fade => current.rebuild_again = true,
        Some(_) => {}
        None => {
            info!("Level files changed: rebuilding");
            current.pending = Some(Pending::reload(shown));
        }
    }
}

/// Swaps in the pending level once it (and everything it uses) has loaded and the screen is black.
#[allow(clippy::too_many_arguments)]
fn build_pending_level(
    mut commands: Commands,
    mut current: ResMut<CurrentLevel>,
    mut fade: ResMut<LevelFade>,
    asset_server: Res<AssetServer>,
    levels: Res<Assets<LevelDef>>,
    gltfs: Res<Assets<Gltf>>,
    gltf_nodes: Res<Assets<GltfNode>>,
    gltf_meshes: Res<Assets<GltfMesh>>,
    mut meshes: ResMut<Assets<Mesh>>,
    mut materials: ResMut<Assets<StandardMaterial>>,
    mut images: ResMut<Assets<Image>>,
    warp_assets: Res<WarpAssets>,
    shadow: Res<crate::sprite3d::BlobShadowAssets>,
    scoped: Query<Entity, With<LevelScoped>>,
    mut entered: MessageWriter<LevelEntered>,
) {
    let current = &mut *current;
    let Some(pending) = &current.pending else {
        return;
    };
    match asset_server.recursive_dependency_load_state(&pending.handle) {
        RecursiveDependencyLoadState::Loaded => {}
        RecursiveDependencyLoadState::Failed(e) => {
            error!("Level {} failed to load: {e}", pending.path);
            current.pending = None;
            fade.target = 0.0;
            return;
        }
        _ => return,
    }
    if pending.fade && fade.alpha < 1.0 {
        return;
    }
    let Some(level) = levels.get(&pending.handle) else {
        return;
    };

    for entity in &scoped {
        commands.entity(entity).despawn();
    }
    let mut grid = WalkGrid::new(level.grid_min, level.grid_size);
    grid.max_step = level.max_step;
    let root = commands
        .spawn((
            Name::new(format!("Level: {}", level.name)),
            LevelScoped,
            Transform::default(),
            Visibility::default(),
        ))
        .id();

    // Sun. Direction, colour and intensity are driven by LookSettings; its shadow cascades
    // follow the camera (see `look::fit_sun_shadows`).
    commands.spawn((
        Name::new("Sun"),
        Sun,
        DirectionalLight {
            shadow_maps_enabled: true,
            ..default()
        },
        ChildOf(root),
    ));

    match &level.source {
        LevelSource::Builtin(name) => match name.as_str() {
            "test_field" => {
                test_field::build(&mut commands, root, &mut grid, &mut meshes, &mut materials, &mut images);
                commands.insert_resource(test_field::ground_map(&grid));
            }
            other => error!("Unknown builtin level {other:?}"),
        },
        LevelSource::Gltf(handle) => {
            if let Some(gltf) = gltfs.get(handle) {
                match gltf.default_scene.clone().or_else(|| gltf.scenes.first().cloned()) {
                    Some(scene) => {
                        commands.spawn((Name::new("Level Scene"), WorldAssetRoot(scene), ChildOf(root)));
                    }
                    None => error!("{}: the glTF has no scene", pending.path),
                }
                // Floors first: colliders only block the floor they stand on.
                let floors = bake::floor_triangles(gltf, &gltf_nodes, &gltf_meshes, &meshes);
                bake::bake_heights(&mut grid, &floors);
                commands.insert_resource(ground::bake_gltf(gltf, &gltf_nodes, &gltf_meshes, &meshes, &grid));
                if level.walkmap.is_none() {
                    let boxes = bake::collision_boxes(gltf, &gltf_nodes, &gltf_meshes, &meshes);
                    bake::bake_boxes(&mut grid, &boxes);
                    info!(
                        "Baked {} floor triangles and {} col_ boxes into the walk grid",
                        floors.len(),
                        boxes.len()
                    );
                }
            }
        }
    }
    if let Some(walkmap) = &level.walkmap {
        bake::bake_walkmap(&mut grid, walkmap);
    }

    for lamp in &level.lamps {
        commands.spawn((
            Name::new("Lamp"),
            PointLight {
                color: lamp.color,
                intensity: lamp.intensity,
                range: lamp.range,
                shadow_maps_enabled: lamp.shadows,
                ..default()
            },
            Transform::from_translation(lamp.position),
            ChildOf(root),
        ));
    }
    for s in &level.spawners {
        commands.spawn((
            Name::new("Spawner"),
            Spawner::new(s.mob.clone(), s.count, s.center, s.radius, s.respawn_secs),
            Transform::from_translation(cell_center(s.center)),
            ChildOf(root),
        ));
    }
    for warp in &level.warps {
        let at = cell_center(warp.cell) + Vec3::Y * grid.cell_height(warp.cell);
        spawn_warp(&mut commands, root, warp, at, &warp_assets);
    }
    for npc in &level.npcs {
        crate::npc::spawn_npc(&mut commands, root, npc, &mut meshes, &shadow);
    }

    info!(
        "Entered {} ({} spawners, {} warps, {} NPCs)",
        level.name,
        level.spawners.len(),
        level.warps.len(),
        level.npcs.len()
    );
    // Monsters never go indoors: their copy of the grid has every room blocked, with the ring of
    // wall cells around it, so they can't stand in its doorways either.
    let mut outdoor = grid.clone();
    for room in &level.interiors {
        outdoor.block_rect(room.min - 1, room.size + 2);
    }
    commands.insert_resource(walk_grid::OutdoorGrid(outdoor));
    commands.insert_resource(grid);
    commands.insert_resource(PlayerSpawn(level.player_spawn));
    let spawn = match (pending.fade, pending.spawn) {
        (_, Some(spawn)) => Some(spawn),
        (true, None) => Some(level.player_spawn),
        (false, None) => None,
    };
    entered.write(LevelEntered { spawn });
    let shown = pending.handle.clone();
    current.shown = Some(shown.clone());
    current.pending = None;
    fade.target = 0.0;
    if std::mem::take(&mut current.rebuild_again) {
        info!("Level files changed during the rebuild: rebuilding again");
        current.pending = Some(Pending::reload(shown));
    }
}

fn fade(
    time: Res<Time>,
    current: Res<CurrentLevel>,
    mut fade: ResMut<LevelFade>,
    mut overlay: Single<(&mut BackgroundColor, &mut Visibility), With<FadeOverlay>>,
) {
    // A level switch goes black first (see `build_pending_level`).
    if current.pending.as_ref().is_some_and(|p| p.fade) {
        fade.target = 1.0;
    }
    let step = time.delta_secs()
        / if fade.target > fade.alpha {
            FADE_OUT_SECS
        } else {
            FADE_IN_SECS
        };
    fade.alpha = if fade.target > fade.alpha {
        (fade.alpha + step).min(fade.target)
    } else {
        (fade.alpha - step).max(fade.target)
    };
    let (background, visibility) = &mut *overlay;
    background.0 = Color::BLACK.with_alpha(fade.alpha);
    visibility.set_if_neq(if fade.alpha > 0.0 {
        Visibility::Inherited
    } else {
        Visibility::Hidden
    });
}

/// A warp portal: stepping on its cell takes the player to another level.
#[derive(Component, Debug)]
pub struct Warp(pub WarpDef);

#[derive(Component)]
struct WarpRing(f32);

/// Meshes and materials shared by every warp portal.
#[derive(Resource)]
struct WarpAssets {
    ring: Handle<Mesh>,
    glow: Handle<Mesh>,
    ring_material: Handle<StandardMaterial>,
    glow_material: Handle<StandardMaterial>,
}

impl FromWorld for WarpAssets {
    fn from_world(world: &mut World) -> Self {
        let glow_texture = world.resource_mut::<Assets<Image>>().add(textures::radial_gradient(32));
        let mut meshes = world.resource_mut::<Assets<Mesh>>();
        let ring = meshes.add(Annulus::new(0.36, 0.46));
        let glow = meshes.add(Plane3d::default().mesh().size(1.6, 1.6));
        let mut materials = world.resource_mut::<Assets<StandardMaterial>>();
        let ring_material = materials.add(StandardMaterial {
            base_color: Color::srgba(0.75, 0.9, 1.0, 0.85),
            emissive: LinearRgba::rgb(1.5, 3.0, 6.0),
            unlit: true,
            alpha_mode: AlphaMode::Add,
            ..default()
        });
        let glow_material = materials.add(StandardMaterial {
            base_color: Color::srgba(0.35, 0.65, 1.0, 0.9),
            base_color_texture: Some(glow_texture),
            unlit: true,
            alpha_mode: AlphaMode::Add,
            ..default()
        });
        Self {
            ring,
            glow,
            ring_material,
            glow_material,
        }
    }
}

/// RO-style warp portal: a blue glow with rings spinning over it, and a little light.
fn spawn_warp(commands: &mut Commands, root: Entity, warp: &WarpDef, at: Vec3, assets: &WarpAssets) {
    let flat = Quat::from_rotation_x(-FRAC_PI_2);
    commands
        .spawn((
            Name::new(format!("Warp to {}", warp.to)),
            Warp(warp.clone()),
            Transform::from_translation(at),
            Visibility::default(),
            ChildOf(root),
        ))
        .with_children(|portal| {
            portal.spawn((
                Mesh3d(assets.glow.clone()),
                MeshMaterial3d(assets.glow_material.clone()),
                Transform::from_xyz(0.0, 0.02, 0.0),
                NotShadowCaster,
            ));
            for (i, (height, scale, speed)) in [(0.04, 1.0, 1.6), (0.3, 0.8, -2.3), (0.6, 0.55, 3.1)]
                .into_iter()
                .enumerate()
            {
                portal.spawn((
                    Name::new(format!("Warp Ring {i}")),
                    WarpRing(speed),
                    Mesh3d(assets.ring.clone()),
                    MeshMaterial3d(assets.ring_material.clone()),
                    Transform::from_xyz(0.0, height, 0.0)
                        .with_rotation(flat)
                        .with_scale(Vec3::splat(scale)),
                    NotShadowCaster,
                ));
            }
            portal.spawn((
                PointLight {
                    color: Color::srgb(0.5, 0.75, 1.0),
                    intensity: 30_000.0,
                    range: 5.0,
                    ..default()
                },
                Transform::from_xyz(0.0, 0.8, 0.0),
            ));
        });
}

fn spin_warps(time: Res<Time>, mut rings: Query<(&WarpRing, &mut Transform)>) {
    for (ring, mut transform) in &mut rings {
        transform.rotate_y(ring.0 * time.delta_secs());
    }
}

/// Stepping onto a warp's cell starts the switch to its level.
fn trigger_warps(
    current: Res<CurrentLevel>,
    player: Single<&SimPosition, With<Player>>,
    warps: Query<&Warp>,
    mut go: MessageWriter<GoToLevel>,
) {
    if current.switching() {
        return;
    }
    let cell = WalkGrid::cell_at(player.current);
    if let Some(Warp(warp)) = warps.iter().find(|w| w.0.cell == cell) {
        info!("Warp to {}", warp.to);
        go.write(GoToLevel {
            path: warp.to.clone(),
            spawn: Some(warp.spawn),
        });
    }
}

/// `col_*` objects in level scenes are collision only.
fn hide_collision_objects(mut commands: Commands, named: Query<(Entity, &Name), Added<Name>>) {
    for (entity, name) in &named {
        if name.as_str().starts_with(bake::COLLISION_PREFIX) {
            commands.entity(entity).insert(Visibility::Hidden);
        }
    }
}

/// F11 (debug): go to the next level in `assets/levels`.
fn cycle_levels(keys: Res<ButtonInput<KeyCode>>, current: Res<CurrentLevel>, mut go: MessageWriter<GoToLevel>) {
    if !keys.just_pressed(KeyCode::F11) || current.switching() {
        return;
    }
    let levels = level_paths();
    if levels.is_empty() {
        return;
    }
    let shown = current.shown.as_ref().and_then(|h| h.path()).map(|p| p.to_string());
    let next = shown
        .and_then(|s| levels.iter().position(|l| *l == s))
        .map_or(0, |i| (i + 1) % levels.len());
    go.write(GoToLevel {
        path: levels[next].clone(),
        spawn: None,
    });
}

/// Every `.level.ron` under `assets/levels`, as asset paths, sorted.
pub fn level_paths() -> Vec<String> {
    let mut paths = Vec::new();
    let Ok(dirs) = std::fs::read_dir("assets/levels") else {
        return paths;
    };
    for dir in dirs.flatten() {
        let Ok(files) = std::fs::read_dir(dir.path()) else {
            continue;
        };
        for file in files.flatten() {
            let name = file.file_name().to_string_lossy().to_string();
            if name.ends_with(".level.ron") {
                paths.push(format!("levels/{}/{name}", dir.file_name().to_string_lossy()));
            }
        }
    }
    paths.sort();
    paths
}
