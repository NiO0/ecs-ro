//! Targeting (PLAN.md §5.4, M5).
//!
//! Controller: the right stick aims an invisible 45° cone from the player. The nearest monster
//! touching it becomes the target, and stays the target while it remains in the cone. L1/R1 cycle
//! through the cone's monsters (near to far, wrapping), using the last aim direction once the
//! stick is released. A starts the attack sequence on the target (or on the nearest monster in
//! front if nothing is targeted).
//!
//! Mouse: hovering a monster highlights it; left-click targets it and starts the attack (RO-style).
//!
//! The target ring is white while a target is only chosen (controller aiming / cycling) and turns
//! red once the attack starts. While aiming or cycling, a ring around the player with an arrow
//! shows the cone's direction, fading out shortly after.

mod cone;

use std::f32::consts::{FRAC_PI_2, FRAC_PI_8};

use bevy::{light::NotShadowCaster, prelude::*, ui::RelativeCursorPosition, window::PrimaryWindow};
use bevy_egui::input::EguiWantsInput;
use leafwing_input_manager::prelude::*;

use cone::cycle;
pub use cone::{cone_candidates, point_in_quad};

use crate::camera::{CameraRig, MainCamera, update_camera_rig};
use crate::combat::{AttackOrder, Dead, Health};
use crate::input::{Action, BlocksWorldPointer, InputOverride, pointer_over_panel};
use crate::mobs::{Dying, Mob};
use crate::movement::{Facing, Mover, SimPosition};
use crate::npc::dialogue::no_dialogue;
use crate::orders::{PlayerOrder, cancel_order, give_order};
use crate::player::Player;
use crate::sprite3d::SpriteQuad;
use crate::world_curve::{Flat, WorldCurve};

pub struct TargetingPlugin;

impl Plugin for TargetingPlugin {
    fn build(&self, app: &mut App) {
        app.init_resource::<Hovered>()
            .add_systems(Startup, (spawn_markers, spawn_aim_indicator, spawn_target_frame))
            .add_systems(
                Update,
                (update_hover, update_targeting.run_if(no_dialogue))
                    .chain()
                    .in_set(TargetingSystems),
            )
            .add_systems(
                Update,
                (place_markers, update_aim_indicator, update_target_frame)
                    .after(TargetingSystems)
                    .after(update_camera_rig),
            );
    }
}

#[derive(SystemSet, Debug, Clone, PartialEq, Eq, Hash)]
pub struct TargetingSystems;

/// Half of the 45° aiming cone.
pub const CONE_HALF_ANGLE: f32 = FRAC_PI_8;
/// How far (cells) the aiming cone reaches.
pub const CONE_RANGE: f32 = 12.0;
/// The right stick must be pushed this far to aim.
const AIM_DEADZONE: f32 = 0.5;
/// A target further than this (cells) from the player is dropped.
const DROP_RANGE: f32 = 15.0;

/// The player's selected target and aiming memory.
#[derive(Component, Reflect, Debug, Default)]
#[reflect(Component)]
pub struct Targeting {
    pub target: Option<Entity>,
    /// Last aim direction on the ground (unit vector), reused for cycling after the stick is released.
    pub aim: Option<Vec2>,
}

/// The monster under the mouse cursor.
#[derive(Resource, Default)]
pub struct Hovered(pub Option<Entity>);

type Targetable = (With<Mob>, Without<Dying>);

/// Finds the monster under the cursor by testing the drawn sprite quads, nearest to the camera first.
fn update_hover(
    mut hovered: ResMut<Hovered>,
    input_override: Res<InputOverride>,
    window: Single<&Window, With<PrimaryWindow>>,
    egui_input: Option<Res<EguiWantsInput>>,
    panels: Query<&RelativeCursorPosition, With<BlocksWorldPointer>>,
    camera: Single<(&Camera, &GlobalTransform), With<MainCamera>>,
    curve: Res<WorldCurve>,
    mobs: Query<(Entity, &Children), Targetable>,
    quads: Query<(&SpriteQuad, &GlobalTransform)>,
) {
    hovered.0 = None;
    if egui_input.is_some_and(|e| e.wants_any_pointer_input()) || pointer_over_panel(&input_override, &panels) {
        return;
    }
    let real_cursor = if input_override.scripted_mouse {
        None
    } else {
        window.cursor_position()
    };
    let Some(cursor) = input_override.cursor.or(real_cursor) else {
        return;
    };
    let (camera, camera_transform) = *camera;
    let mut best: Option<(Entity, f32)> = None;
    for (entity, children) in &mobs {
        for child in children.iter() {
            let Ok((quad, transform)) = quads.get(child) else {
                continue;
            };
            let origin = transform.translation();
            let screen: Vec<Vec2> = quad
                .corners
                .iter()
                .filter_map(|&c| curve.to_viewport(camera, camera_transform, origin + c))
                .collect();
            let Ok(corners) = <[Vec2; 4]>::try_from(screen) else {
                continue;
            };
            if point_in_quad(cursor, corners) {
                let depth = camera_transform.translation().distance(origin);
                if best.is_none_or(|(_, d)| depth < d) {
                    best = Some((entity, depth));
                }
            }
        }
    }
    hovered.0 = best.map(|(entity, _)| entity);
}

#[allow(clippy::too_many_arguments)]
fn update_targeting(
    mut commands: Commands,
    rig: Single<&CameraRig>,
    hovered: Res<Hovered>,
    mouse: Res<ButtonInput<MouseButton>>,
    player: Single<
        (
            Entity,
            &ActionState<Action>,
            &SimPosition,
            &Facing,
            &mut Targeting,
            Option<&PlayerOrder>,
        ),
        (With<Player>, Without<Dead>),
    >,
    units: Query<(Entity, &SimPosition, &Mover), Targetable>,
    names: Query<&Name>,
) {
    let (player_entity, actions, pos, facing, mut targeting, order) = player.into_inner();
    let previous_target = targeting.target;
    let here = pos.current;
    let in_cone = |dir: Vec2| {
        cone_candidates(
            here,
            dir,
            CONE_HALF_ANGLE,
            CONE_RANGE,
            units.iter().map(|(e, p, m)| (e, p.current, m.radius)),
        )
    };

    // Drop a target that died, despawned or wandered too far; Esc / B clears it on purpose.
    let target_valid = targeting
        .target
        .and_then(|t| units.get(t).ok())
        .is_some_and(|(_, p, _)| p.current.distance(here) <= DROP_RANGE);
    if !target_valid || actions.just_pressed(&Action::ClearTarget) {
        targeting.target = None;
    }

    // Right stick: aim the cone; keep the target while it stays inside, else take the nearest.
    let stick = actions.clamped_axis_pair(&Action::Aim);
    if stick.length() >= AIM_DEADZONE {
        let dir = screen_to_ground(stick, rig.target_yaw()).normalize();
        targeting.aim = Some(dir);
        let candidates = in_cone(dir);
        if targeting.target.is_none_or(|t| !candidates.contains(&t))
            && let Some(&nearest) = candidates.first()
        {
            targeting.target = Some(nearest);
        }
    }

    // L1 / R1: cycle through the cone (last aim, or facing if never aimed).
    let step = match (
        actions.just_pressed(&Action::TargetPrev),
        actions.just_pressed(&Action::TargetNext),
    ) {
        (true, false) => -1,
        (false, true) => 1,
        _ => 0,
    };
    if step != 0 {
        let dir = *targeting.aim.get_or_insert(facing.0.to_vec());
        if let Some(next) = cycle(&in_cone(dir), targeting.target, step) {
            targeting.target = Some(next);
        }
    }

    // Attack: on the target, or on the nearest monster in front.
    let mut attack = None;
    if actions.just_pressed(&Action::Attack) {
        if targeting.target.is_none() {
            targeting.target = in_cone(targeting.aim.unwrap_or(facing.0.to_vec())).first().copied();
        }
        attack = targeting.target;
    }

    // Mouse: clicking a monster targets it and attacks, like RO.
    if mouse.just_pressed(MouseButton::Left)
        && let Some(clicked) = hovered.0
    {
        targeting.target = Some(clicked);
        attack = Some(clicked);
    }

    if targeting.target != previous_target {
        let label = targeting.target.and_then(|t| names.get(t).ok());
        info!(
            "Target: {}",
            label.map_or("none".into(), |n| format!("{n} [{}]", targeting.target.unwrap()))
        );
    }
    if let Some(target) = attack {
        info!("Attack order on {target}");
        let order = PlayerOrder::Attack(AttackOrder::new(target));
        give_order(&mut commands.entity(player_entity), order);
    } else if targeting.target.is_none() && matches!(order, Some(PlayerOrder::Attack(_))) {
        cancel_order(&mut commands.entity(player_entity));
    }
}

/// A screen-space stick direction (up = away from the camera) as a ground vector `(x, z)`.
pub fn screen_to_ground(stick: Vec2, camera_yaw: f32) -> Vec2 {
    let forward = Vec2::new(-camera_yaw.sin(), -camera_yaw.cos());
    let right = Vec2::new(camera_yaw.cos(), -camera_yaw.sin());
    right * stick.x + forward * stick.y
}

/// Marks the current target: white while choosing, red while attacking it.
#[derive(Component)]
struct TargetRing {
    choosing: Handle<StandardMaterial>,
    attacking: Handle<StandardMaterial>,
}

#[derive(Component)]
struct HoverRing;

fn spawn_markers(
    mut commands: Commands,
    mut meshes: ResMut<Assets<Mesh>>,
    mut materials: ResMut<Assets<StandardMaterial>>,
) {
    let ring = meshes.add(Annulus::new(0.76, 1.0));
    let material = |color: Color| StandardMaterial {
        base_color: color,
        unlit: true,
        alpha_mode: AlphaMode::Blend,
        ..default()
    };
    let choosing = materials.add(material(Color::srgba(1.0, 1.0, 1.0, 0.95)));
    let attacking = materials.add(material(Color::srgba(1.0, 0.18, 0.12, 0.9)));
    commands.spawn((
        Name::new("Target Ring"),
        Flat,
        TargetRing {
            choosing: choosing.clone(),
            attacking,
        },
        Mesh3d(ring.clone()),
        MeshMaterial3d(choosing),
        Transform::default(),
        Visibility::Hidden,
        NotShadowCaster,
    ));
    commands.spawn((
        Name::new("Hover Ring"),
        Flat,
        HoverRing,
        Mesh3d(ring),
        MeshMaterial3d(materials.add(material(Color::srgba(1.0, 1.0, 1.0, 0.45)))),
        Transform::default(),
        Visibility::Hidden,
        NotShadowCaster,
    ));
}

fn place_markers(
    time: Res<Time>,
    hovered: Res<Hovered>,
    player: Single<(&Targeting, Option<&PlayerOrder>), With<Player>>,
    units: Query<(&Transform, &Mover), Without<TargetRing>>,
    mut target_ring: Single<
        (
            &mut Transform,
            &mut Visibility,
            &mut MeshMaterial3d<StandardMaterial>,
            &TargetRing,
        ),
        (Without<HoverRing>, Without<Mover>),
    >,
    mut hover_ring: Single<(&mut Transform, &mut Visibility), (With<HoverRing>, Without<Mover>)>,
) {
    // Annulus meshes lie in XY; this lays them on the ground.
    let flat = Quat::from_rotation_x(-FRAC_PI_2);
    let place = |marker: &mut (Mut<Transform>, Mut<Visibility>), unit: Option<Entity>, pulse: f32| match unit
        .and_then(|u| units.get(u).ok())
    {
        Some((transform, mover)) => {
            *marker.0 = Transform::from_translation(transform.translation + Vec3::Y * 0.02)
                .with_rotation(flat)
                .with_scale(Vec3::splat((mover.radius + 0.4) * pulse));
            *marker.1 = Visibility::Visible;
        }
        None => *marker.1 = Visibility::Hidden,
    };
    let (targeting, order) = *player;
    let pulse = 1.0 + 0.06 * (time.elapsed_secs() * 6.0).sin();
    let (transform, visibility, material, ring) = &mut *target_ring;
    place(
        &mut (transform.reborrow(), visibility.reborrow()),
        targeting.target,
        pulse,
    );
    let attacking = matches!(order, Some(PlayerOrder::Attack(o)) if Some(o.target) == targeting.target);
    let wanted = if attacking { &ring.attacking } else { &ring.choosing };
    if material.0 != *wanted {
        material.0 = wanted.clone();
    }
    let hover = hovered.0.filter(|&h| Some(h) != targeting.target);
    place(&mut hover_ring, hover, 1.0);
}

/// Ring around the player with an arrow showing the aiming cone's direction (controller only).
#[derive(Component)]
struct AimIndicator {
    material: Handle<StandardMaterial>,
    /// Seconds left before it has faded out.
    shown: f32,
}

/// Radius of the aim ring around the player's feet (cells).
const AIM_RING_RADIUS: f32 = 0.95;
/// How long the indicator stays after the last aim or cycle input, including the fade.
const AIM_INDICATOR_SECS: f32 = 1.2;
const AIM_FADE_SECS: f32 = 0.4;

fn spawn_aim_indicator(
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
    // Annulus and triangle meshes lie in XY; this lays them on the ground with +Y pointing to -Z.
    let flat = Quat::from_rotation_x(-FRAC_PI_2);
    commands
        .spawn((
            Name::new("Aim Indicator"),
            AimIndicator {
                material: material.clone(),
                shown: 0.0,
            },
            Transform::default(),
            Visibility::Hidden,
        ))
        .with_children(|indicator| {
            indicator.spawn((
                Mesh3d(meshes.add(Annulus::new(AIM_RING_RADIUS - 0.07, AIM_RING_RADIUS))),
                MeshMaterial3d(material.clone()),
                Transform::from_xyz(0.0, 0.03, 0.0).with_rotation(flat),
                NotShadowCaster,
                Flat,
            ));
            // Arrowhead just outside the ring, pointing along the indicator's forward (-Z).
            indicator.spawn((
                Mesh3d(meshes.add(Triangle2d::new(
                    Vec2::new(0.0, 0.3),
                    Vec2::new(-0.22, -0.08),
                    Vec2::new(0.22, -0.08),
                ))),
                MeshMaterial3d(material),
                Transform::from_xyz(0.0, 0.03, -(AIM_RING_RADIUS + 0.12)).with_rotation(flat),
                NotShadowCaster,
                Flat,
            ));
        });
}

fn update_aim_indicator(
    time: Res<Time>,
    player: Single<(&Transform, &ActionState<Action>, &Targeting), With<Player>>,
    indicator: Single<(&mut AimIndicator, &mut Transform, &mut Visibility), Without<Player>>,
    mut materials: ResMut<Assets<StandardMaterial>>,
) {
    let (player_transform, actions, targeting) = *player;
    let (mut indicator, mut transform, mut visibility) = indicator.into_inner();

    let aiming = actions.clamped_axis_pair(&Action::Aim).length() >= AIM_DEADZONE;
    let cycling = actions.just_pressed(&Action::TargetPrev) || actions.just_pressed(&Action::TargetNext);
    if aiming || cycling {
        indicator.shown = AIM_INDICATOR_SECS;
    }
    indicator.shown = (indicator.shown - time.delta_secs()).max(0.0);

    let Some(aim) = targeting.aim else {
        *visibility = Visibility::Hidden;
        return;
    };
    // Turn so the indicator's forward (-Z) points along the aim, smoothly.
    let goal = Quat::from_rotation_y((-aim.x).atan2(-aim.y));
    let snap = indicator.shown >= AIM_INDICATOR_SECS && *visibility == Visibility::Hidden;
    let turn = if snap {
        1.0
    } else {
        1.0 - (-18.0 * time.delta_secs()).exp()
    };
    transform.rotation = transform.rotation.slerp(goal, turn);
    transform.translation = player_transform.translation;

    let alpha = (indicator.shown / AIM_FADE_SECS).min(1.0) * 0.85;
    *visibility = if alpha > 0.0 {
        Visibility::Visible
    } else {
        Visibility::Hidden
    };
    if let Some(mut material) = materials.get_mut(&indicator.material)
        && (material.base_color.alpha() - alpha).abs() > 0.01
    {
        material.base_color.set_alpha(alpha);
    }
}

#[derive(Component)]
struct TargetFrame;

#[derive(Component)]
struct TargetName;

#[derive(Component)]
struct TargetHpFill;

/// The target frame's line of Monster Notes about the target (filled in by `bestiary`).
#[derive(Component)]
pub struct TargetNotes;

fn spawn_target_frame(mut commands: Commands) {
    commands
        .spawn((
            Name::new("Target Frame"),
            TargetFrame,
            Node {
                position_type: PositionType::Absolute,
                top: Val::Px(12.0),
                width: Val::Percent(100.0),
                justify_content: JustifyContent::Center,
                display: Display::None,
                ..default()
            },
        ))
        .with_children(|frame| {
            frame
                .spawn((
                    Node {
                        flex_direction: FlexDirection::Column,
                        row_gap: Val::Px(4.0),
                        padding: UiRect::axes(Val::Px(10.0), Val::Px(6.0)),
                        ..default()
                    },
                    BackgroundColor(Color::srgba(0.05, 0.05, 0.08, 0.7)),
                ))
                .with_children(|panel| {
                    panel.spawn((
                        TargetName,
                        Text::new(""),
                        TextFont::from_font_size(15.0),
                        TextColor(Color::WHITE),
                    ));
                    panel
                        .spawn((
                            Node {
                                width: Val::Px(180.0),
                                height: Val::Px(8.0),
                                ..default()
                            },
                            BackgroundColor(Color::srgb(0.25, 0.05, 0.05)),
                        ))
                        .with_child((
                            TargetHpFill,
                            Node {
                                width: Val::Percent(100.0),
                                height: Val::Percent(100.0),
                                ..default()
                            },
                            BackgroundColor(Color::srgb(0.85, 0.2, 0.15)),
                        ));
                    panel.spawn((
                        TargetNotes,
                        Text::new(""),
                        TextFont::from_font_size(12.0),
                        TextColor(Color::srgb(0.75, 0.78, 0.85)),
                    ));
                });
        });
}

fn update_target_frame(
    targeting: Single<&Targeting, With<Player>>,
    units: Query<(&Name, &Health)>,
    mut frame: Single<&mut Node, (With<TargetFrame>, Without<TargetHpFill>)>,
    mut name: Single<&mut Text, With<TargetName>>,
    mut fill: Single<&mut Node, (With<TargetHpFill>, Without<TargetFrame>)>,
) {
    match targeting.target.and_then(|t| units.get(t).ok()) {
        Some((unit_name, health)) => {
            frame.display = Display::Flex;
            let text = format!("{unit_name}   HP {}/{}", health.current, health.max);
            if name.0 != text {
                name.0 = text;
            }
            fill.width = Val::Percent(100.0 * health.current.max(0) as f32 / health.max.max(1) as f32);
        }
        None => frame.display = Display::None,
    }
}
