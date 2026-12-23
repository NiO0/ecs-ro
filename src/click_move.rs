//! Point-and-click movement, like RO: left-click the ground to walk there (along a path around
//! walls, up ramps), or hold the button to keep walking towards the cursor. A small ring marks
//! the spot. Monsters, NPCs and items under the cursor take the click first (attack, talk, pick
//! up); the move stick or keys cancel a click-walk.

use std::f32::consts::FRAC_PI_2;

use bevy::{light::NotShadowCaster, prelude::*, ui::RelativeCursorPosition, window::PrimaryWindow};
use bevy_egui::input::EguiWantsInput;

use crate::camera::MainCamera;
use crate::combat::Dead;
use crate::input::{BlocksWorldPointer, InputOverride, pointer_over_panel};
use crate::level::walk_grid::WalkGrid;
use crate::loot::{HoveredItem, ItemHoverSystems};
use crate::movement::{MoveIntent, Mover, SimPosition, SimSystems, follow_path, into_waypoints};
use crate::npc::{GameplayInput, HoveredNpc, NpcSystems, dialogue::no_dialogue};
use crate::orders::{PlayerOrder, cancel_order, give_order};
use crate::player::{Player, player_move_intent};
use crate::sprite3d::SpriteAnimation;
use crate::targeting::{Hovered, TargetingSystems};
use crate::world_curve::{Flat, WorldCurve};

pub struct ClickMovePlugin;

impl Plugin for ClickMovePlugin {
    fn build(&self, app: &mut App) {
        app.add_systems(Startup, setup_marker)
            .add_systems(
                Update,
                (
                    click_ground
                        .run_if(no_dialogue)
                        .in_set(GameplayInput)
                        .after(TargetingSystems)
                        .after(NpcSystems)
                        .after(ItemHoverSystems),
                    fade_marker,
                ),
            )
            .add_systems(
                FixedUpdate,
                walk_to_click.in_set(SimSystems::Intent).after(player_move_intent),
            );
    }
}

/// While the button is held, the destination follows the cursor this often (seconds).
const HOLD_RETARGET_SECS: f32 = 0.15;
/// A click on a blocked cell walks to the nearest open cell within this many cells instead.
const NEAREST_OPEN: i32 = 2;
/// Paths longer than this many straight steps are refused (RO limits click-walks too).
const MAX_PATH: u32 = 80;
const MARKER_SECS: f32 = 0.5;

/// An order to walk to a clicked cell (see `orders`).
#[derive(Debug)]
pub struct MoveOrder {
    cell: IVec2,
    path: Vec<IVec2>,
}

/// Where the ray through a screen point first meets the floor (a march along the ray, refined
/// by bisection), so clicks land on plateaus and ramps, not just on height 0.
pub fn floor_under_cursor(
    camera: &Camera,
    camera_transform: &GlobalTransform,
    curve: &WorldCurve,
    cursor: Vec2,
    grid: &WalkGrid,
) -> Option<Vec3> {
    let ray = camera.viewport_to_world(camera_transform, cursor).ok()?;
    // Under the floor as drawn (bent); the bend only moves points up and down, so the hit's
    // x and z are the real cell.
    let below = |t: f32| {
        let p = ray.get_point(t);
        let floor = Vec3::new(p.x, grid.height_at(p.xz()), p.z);
        p.y <= curve.bend(floor, camera_transform).y
    };
    const STEP: f32 = 0.25;
    let mut t = 0.0;
    while t < 400.0 {
        if below(t + STEP) {
            let (mut above, mut under) = (t, t + STEP);
            for _ in 0..10 {
                let mid = (above + under) / 2.0;
                if below(mid) {
                    under = mid;
                } else {
                    above = mid;
                }
            }
            let hit = ray.get_point(under);
            return Some(Vec3::new(hit.x, grid.height_at(hit.xz()), hit.z));
        }
        t += STEP;
    }
    None
}

/// The clicked cell, or the closest open cell near it if it's blocked.
fn destination(grid: &WalkGrid, clicked: IVec2) -> Option<IVec2> {
    if grid.is_walkable(clicked) {
        return Some(clicked);
    }
    (-NEAREST_OPEN..=NEAREST_OPEN)
        .flat_map(|dz| (-NEAREST_OPEN..=NEAREST_OPEN).map(move |dx| clicked + IVec2::new(dx, dz)))
        .filter(|&cell| grid.is_walkable(cell))
        .min_by_key(|&cell| (cell - clicked).length_squared())
}

#[allow(clippy::too_many_arguments)]
fn click_ground(
    mut commands: Commands,
    time: Res<Time>,
    mouse: Res<ButtonInput<MouseButton>>,
    (hovered_mob, hovered_npc, hovered_item): (Res<Hovered>, Res<HoveredNpc>, Res<HoveredItem>),
    input_override: Res<InputOverride>,
    egui_input: Option<Res<EguiWantsInput>>,
    panels: Query<&RelativeCursorPosition, With<BlocksWorldPointer>>,
    window: Single<&Window, With<PrimaryWindow>>,
    camera: Single<(&Camera, &GlobalTransform), With<MainCamera>>,
    curve: Res<WorldCurve>,
    grid: Option<Res<WalkGrid>>,
    player: Single<(Entity, &SimPosition, Option<&PlayerOrder>), (With<Player>, Without<Dead>)>,
    mut marker: Single<(&mut Transform, &mut ClickMarker, &mut Visibility)>,
    mut holding: Local<bool>,
    mut retarget: Local<f32>,
) {
    let Some(grid) = grid else {
        return;
    };
    // A click on a monster, NPC or item, or on a panel, isn't a walk.
    let over_something = hovered_mob.0.is_some() || hovered_npc.0.is_some() || hovered_item.0.is_some();
    let over_ui =
        egui_input.is_some_and(|e| e.wants_any_pointer_input()) || pointer_over_panel(&input_override, &panels);
    if mouse.just_pressed(MouseButton::Left) {
        *holding = !over_something && !over_ui;
        *retarget = 0.0;
    }
    if !mouse.pressed(MouseButton::Left) {
        *holding = false;
    }
    if !*holding {
        return;
    }
    // Holding the button: follow the cursor, re-planning a few times a second.
    *retarget -= time.delta_secs();
    if !mouse.just_pressed(MouseButton::Left) && *retarget > 0.0 {
        return;
    }
    *retarget = HOLD_RETARGET_SECS;

    let real_cursor = if input_override.scripted_mouse {
        None
    } else {
        window.cursor_position()
    };
    let Some(cursor) = input_override.cursor.or(real_cursor) else {
        return;
    };
    let (camera, camera_transform) = *camera;
    let Some(point) = floor_under_cursor(camera, camera_transform, &curve, cursor, &grid) else {
        return;
    };
    let Some(cell) = destination(&grid, WalkGrid::cell_at(point.xz())) else {
        return;
    };
    let (entity, pos, order) = *player;
    if matches!(order, Some(PlayerOrder::Walk(o)) if o.cell == cell) {
        return;
    }
    let here = WalkGrid::cell_at(pos.current);
    let Some(path) = grid.find_path(here, cell, MAX_PATH) else {
        return;
    };
    let walk = MoveOrder {
        cell,
        path: into_waypoints(path),
    };
    give_order(&mut commands.entity(entity), PlayerOrder::Walk(walk));
    // Mark the spot (on a fresh click; while holding, the marker just follows).
    let (transform, click_marker, visibility) = &mut *marker;
    let spot = crate::level::cell_center(cell) + Vec3::Y * (grid.cell_height(cell) + 0.03);
    transform.translation = spot;
    click_marker.age = if mouse.just_pressed(MouseButton::Left) {
        0.0
    } else {
        click_marker.age.min(0.2)
    };
    visibility.set_if_neq(Visibility::Visible);
}

/// Follows the planned path cell by cell. An attack swing in progress finishes first.
#[allow(clippy::type_complexity)]
fn walk_to_click(
    mut commands: Commands,
    time: Res<Time>,
    player: Single<
        (
            Entity,
            &Mover,
            &SimPosition,
            &mut MoveIntent,
            &SpriteAnimation,
            &mut PlayerOrder,
        ),
        (With<Player>, Without<Dead>),
    >,
) {
    let (entity, mover, pos, mut intent, anim, mut order) = player.into_inner();
    let PlayerOrder::Walk(order) = &mut *order else {
        return;
    };
    if anim.is_attacking() {
        return;
    }
    intent.0 = follow_path(&mut order.path, pos.current, mover.speed * time.delta_secs());
    if intent.0 == Vec2::ZERO {
        cancel_order(&mut commands.entity(entity));
    }
}

/// The ring that shows where a click sent the player.
#[derive(Component)]
struct ClickMarker {
    age: f32,
    material: Handle<StandardMaterial>,
}

fn setup_marker(
    mut commands: Commands,
    mut meshes: ResMut<Assets<Mesh>>,
    mut materials: ResMut<Assets<StandardMaterial>>,
) {
    let material = materials.add(StandardMaterial {
        base_color: Color::srgba(1.0, 1.0, 1.0, 0.0),
        unlit: true,
        alpha_mode: AlphaMode::Blend,
        ..default()
    });
    commands.spawn((
        Name::new("Click Marker"),
        ClickMarker {
            age: MARKER_SECS,
            material: material.clone(),
        },
        Mesh3d(meshes.add(Annulus::new(0.28, 0.36))),
        Flat,
        MeshMaterial3d(material),
        Transform::default(),
        Visibility::Hidden,
        NotShadowCaster,
    ));
}

/// The ring shrinks and fades out.
fn fade_marker(
    time: Res<Time>,
    marker: Single<(&mut ClickMarker, &mut Transform, &mut Visibility)>,
    mut materials: ResMut<Assets<StandardMaterial>>,
) {
    let (mut marker, mut transform, mut visibility) = marker.into_inner();
    if marker.age >= MARKER_SECS {
        visibility.set_if_neq(Visibility::Hidden);
        return;
    }
    marker.age += time.delta_secs();
    let t = (marker.age / MARKER_SECS).min(1.0);
    transform.rotation = Quat::from_rotation_x(-FRAC_PI_2);
    transform.scale = Vec3::splat(1.4 - 0.6 * t);
    if let Some(mut material) = materials.get_mut(&marker.material) {
        material.base_color.set_alpha(0.9 * (1.0 - t));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocked_clicks_go_to_the_nearest_open_cell() {
        let mut grid = WalkGrid::new(IVec2::splat(-5), IVec2::splat(10));
        grid.block_rect(IVec2::new(0, 0), IVec2::new(2, 1));
        assert_eq!(destination(&grid, IVec2::new(3, 3)), Some(IVec2::new(3, 3)));
        let near = destination(&grid, IVec2::new(0, 0)).unwrap();
        assert!(
            grid.is_walkable(near) && (near - IVec2::ZERO).length_squared() == 1,
            "{near}"
        );
        let mut walled = WalkGrid::new(IVec2::splat(-5), IVec2::splat(10));
        walled.block_rect(IVec2::splat(-5), IVec2::splat(10));
        assert_eq!(destination(&walled, IVec2::ZERO), None);
    }

    /// A click on the ground calls off whatever the player was walking up to do, but a blow
    /// already on its way still lands.
    #[test]
    fn a_new_order_replaces_the_old_one() {
        use crate::combat::{AttackOrder, Engaged, Swing};
        let mut world = World::new();
        let monster = world.spawn_empty().id();
        let swing = Swing {
            target: monster,
            until_hit: 0.2,
        };
        let attack = PlayerOrder::Attack(AttackOrder::new(monster));
        let player = world.spawn((attack, Engaged(monster), swing)).id();
        let walk = MoveOrder {
            cell: IVec2::new(2, 3),
            path: Vec::new(),
        };
        give_order(&mut world.commands().entity(player), PlayerOrder::Walk(walk));
        world.flush();
        assert!(matches!(world.get::<PlayerOrder>(player), Some(PlayerOrder::Walk(o)) if o.cell == IVec2::new(2, 3)));
        assert!(world.get::<Engaged>(player).is_none(), "still fighting");
        assert!(world.get::<Swing>(player).is_some(), "the blow was lost");
    }
}
