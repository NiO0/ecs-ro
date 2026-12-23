//! HD-2D camera rig: narrow-FOV perspective orbiting the player, smooth follow and zoom, and a
//! depth-of-field focus locked onto the player for the tilt-shift look.
//!
//! Rotate in 45° steps with Q / E (pad D-pad left / right), or freely by dragging with the right mouse
//! button: left / right turns the view, up / down lowers / raises the camera angle. Moving and
//! aiming are always relative to the camera, whatever its angle.

use std::f32::consts::FRAC_PI_4;

use bevy::{
    camera::Hdr,
    core_pipeline::tonemapping::Tonemapping,
    input::mouse::{AccumulatedMouseMotion, AccumulatedMouseScroll, MouseScrollUnit},
    post_process::dof::DepthOfField,
    prelude::*,
    render::view::ColorGrading,
    ui::RelativeCursorPosition,
};
use bevy_egui::input::EguiWantsInput;
use leafwing_input_manager::prelude::ActionState;

use crate::input::{Action, BlocksWorldPointer, InputOverride, pointer_over_panel};
use crate::look::LookSettings;

pub struct CameraRigPlugin;

impl Plugin for CameraRigPlugin {
    fn build(&self, app: &mut App) {
        app.add_systems(Startup, spawn_camera)
            // After scripted input, so scripted captures can drive the camera too.
            .add_systems(
                Update,
                (camera_input, update_camera_rig)
                    .chain()
                    .after(crate::debug::ScriptedInputSystems),
            );
    }
}

/// The single gameplay camera.
#[derive(Component)]
pub struct MainCamera;

/// The entity the camera follows and keeps in focus.
#[derive(Component)]
pub struct CameraTarget;

#[derive(Component, Reflect, Debug)]
#[reflect(Component)]
pub struct CameraRig {
    /// Orbit angle the camera is turning to, in radians; unbounded so smoothing never wraps
    /// the long way round.
    pub yaw_goal: f32,
    /// Current (smoothed) yaw in radians.
    pub yaw: f32,
    /// Camera angle above the horizon, in radians: where it's heading, and where it is.
    pub pitch_goal: f32,
    pub pitch: f32,
    /// Camera distance from the focus: the actual one, and where it's heading (the view height
    /// and field of view decide it).
    pub distance: f32,
    pub target_distance: f32,
    /// Visible world height around the player; the mouse wheel zooms this.
    pub view_height: f32,
    pub focus: Vec3,
    /// Look here instead of at the player (a building's room, see `interior.rs`).
    pub focus_override: Option<Vec3>,
    /// The angle and zoom are fixed (indoors): rotating and zooming do nothing.
    pub locked: bool,
    /// Screen shake "trauma" (0..1): blows add to it, it fades; the shake grows with its square.
    pub shake: f32,
    /// A quick zoom-in that springs back (0..1), for big blows.
    pub punch: f32,
}

impl CameraRig {
    /// Adds screen shake (it tops out at 1).
    pub fn add_shake(&mut self, amount: f32) {
        self.shake = (self.shake + amount).min(1.0);
    }
}

impl CameraRig {
    pub fn target_yaw(&self) -> f32 {
        self.yaw_goal
    }

    /// The nearest 45° step of the yaw (0 = looking north), for code that needs a grid direction.
    pub fn yaw_step(&self) -> i32 {
        (self.yaw_goal / FRAC_PI_4).round() as i32
    }
}

/// Zoom range as visible world height around the player.
pub const VIEW_HEIGHT_MIN: f32 = 5.4;
pub const VIEW_HEIGHT_MAX: f32 = 35.0;
/// Camera angle range (degrees above the horizon) for mouse dragging.
pub const PITCH_MIN_DEG: f32 = 15.0;
pub const PITCH_MAX_DEG: f32 = 60.0;
/// Right-drag sensitivity, radians per pixel of mouse movement.
const DRAG_YAW: f32 = 0.006;
const DRAG_PITCH: f32 = 0.004;
/// Height above the target's feet that the camera looks at and focuses on.
pub const FOCUS_HEIGHT: f32 = 1.0;

fn spawn_camera(mut commands: Commands, look: Res<LookSettings>) {
    commands.spawn((
        Name::new("Main Camera"),
        MainCamera,
        Camera3d::default(),
        Hdr,
        Projection::Perspective(PerspectiveProjection {
            fov: look.fov_deg.to_radians(),
            ..default()
        }),
        Tonemapping::default(),
        ColorGrading::default(),
        CameraRig {
            yaw_goal: 0.0,
            yaw: 0.0,
            pitch_goal: look.pitch_deg.to_radians(),
            pitch: look.pitch_deg.to_radians(),
            distance: distance_for(look.view_height, look.fov_deg),
            target_distance: distance_for(look.view_height, look.fov_deg),
            view_height: look.view_height,
            focus: Vec3::Y * FOCUS_HEIGHT,
            focus_override: None,
            locked: false,
            shake: 0.0,
            punch: 0.0,
        },
    ));
}

#[allow(clippy::too_many_arguments)]
fn camera_input(
    keys: Res<ButtonInput<KeyCode>>,
    mouse: Res<ButtonInput<MouseButton>>,
    motion: Res<AccumulatedMouseMotion>,
    actions: Query<&ActionState<Action>>,
    scroll: Res<AccumulatedMouseScroll>,
    egui_input: Option<Res<EguiWantsInput>>,
    input_override: Res<InputOverride>,
    panels: Query<&RelativeCursorPosition, With<BlocksWorldPointer>>,
    look: Res<LookSettings>,
    talking: Res<crate::npc::dialogue::ActiveDialogue>,
    mut rig: Single<&mut CameraRig>,
    mut dragging: Local<bool>,
    mut look_pitch: Local<Option<f32>>,
) {
    if rig.locked {
        *dragging = false;
        return;
    }
    // Q / E (pad D-pad left / right): turn to the next 45° step on that side (from a free angle
    // too). D-pad up / down zoom. In a conversation the D-pad picks a reply instead.
    let step = rig.yaw_goal / FRAC_PI_4;
    let mut pad_zoom = 0.0;
    for action_state in actions.iter().filter(|_| !talking.is_open()) {
        if action_state.just_pressed(&Action::CameraLeft) {
            rig.yaw_goal = ((step + 1e-3).floor() + 1.0) * FRAC_PI_4;
        }
        if action_state.just_pressed(&Action::CameraRight) {
            rig.yaw_goal = ((step - 1e-3).ceil() - 1.0) * FRAC_PI_4;
        }
        if action_state.just_pressed(&Action::ZoomIn) {
            pad_zoom += 1.0;
        }
        if action_state.just_pressed(&Action::ZoomOut) {
            pad_zoom -= 1.0;
        }
    }

    // Right-drag: left / right turns the view, up / down lowers / raises the camera angle.
    // A drag only starts in the game view, not over the debug or game panels.
    let over_ui = egui_input.as_ref().is_some_and(|e| e.wants_any_pointer_input())
        || pointer_over_panel(&input_override, &panels);
    if mouse.just_pressed(MouseButton::Right) {
        *dragging = !over_ui;
    }
    if !mouse.pressed(MouseButton::Right) {
        *dragging = false;
    }
    if *dragging && motion.delta != Vec2::ZERO {
        rig.yaw_goal -= motion.delta.x * DRAG_YAW;
        rig.pitch_goal = (rig.pitch_goal + motion.delta.y * DRAG_PITCH)
            .clamp(PITCH_MIN_DEG.to_radians(), PITCH_MAX_DEG.to_radians());
    }
    // Changing the F3 panel's pitch (or a --look override) sets the angle too; other look
    // changes leave the dragged angle alone.
    if *look_pitch != Some(look.pitch_deg) {
        *look_pitch = Some(look.pitch_deg);
        rig.pitch_goal = look.pitch_deg.to_radians();
    }

    let mut zoom_steps = pad_zoom;
    if !egui_input.is_some_and(|e| e.wants_any_pointer_input()) {
        zoom_steps += match scroll.unit {
            MouseScrollUnit::Line => scroll.delta.y,
            MouseScrollUnit::Pixel => scroll.delta.y / 40.0,
        };
    }
    if keys.just_pressed(KeyCode::Equal) {
        zoom_steps += 1.0;
    }
    if keys.just_pressed(KeyCode::Minus) {
        zoom_steps -= 1.0;
    }
    if zoom_steps != 0.0 {
        rig.view_height = (rig.view_height * 0.9_f32.powf(zoom_steps)).clamp(VIEW_HEIGHT_MIN, VIEW_HEIGHT_MAX);
    }
}

/// Camera distance that shows `view_height` world units around the focus through a lens of
/// `fov_deg` (vertical).
pub fn distance_for(view_height: f32, fov_deg: f32) -> f32 {
    view_height / (2.0 * (fov_deg.to_radians() / 2.0).tan())
}

pub fn update_camera_rig(
    time: Res<Time>,
    look: Res<LookSettings>,
    target: Option<Single<&Transform, (With<CameraTarget>, Without<MainCamera>)>>,
    camera: Single<
        (
            &mut CameraRig,
            &mut Transform,
            Option<&mut DepthOfField>,
            Option<&mut DistanceFog>,
        ),
        With<MainCamera>,
    >,
) {
    let (mut rig, mut transform, dof, fog) = camera.into_inner();
    rig.target_distance = distance_for(rig.view_height, look.fov_deg);
    let dt = time.delta_secs();

    let goal_focus = rig
        .focus_override
        .unwrap_or_else(|| target.map_or(Vec3::ZERO, |t| t.translation) + Vec3::Y * FOCUS_HEIGHT);
    rig.focus = rig.focus.lerp(goal_focus, smoothing(10.0, dt));
    rig.yaw += (rig.yaw_goal - rig.yaw) * smoothing(12.0, dt);
    rig.pitch += (rig.pitch_goal - rig.pitch) * smoothing(12.0, dt);
    rig.distance += (rig.target_distance - rig.distance) * smoothing(12.0, dt);

    let pitch = rig.pitch;
    rig.punch = (rig.punch - dt * PUNCH_FADE).max(0.0);
    let distance = rig.distance * (1.0 - PUNCH_ZOOM * rig.punch * rig.punch);
    let offset = Quat::from_rotation_y(rig.yaw) * Vec3::new(0.0, pitch.sin(), pitch.cos()) * distance;
    *transform = Transform::from_translation(rig.focus + offset).looking_at(rig.focus, Vec3::Y);

    // Screen shake: smooth noise, scaled by trauma squared and by how much of the world is in
    // view (so it reads the same at every zoom).
    rig.shake = (rig.shake - dt * SHAKE_FADE).max(0.0);
    if rig.shake > 0.0 {
        let t = time.elapsed_secs();
        let amount = rig.shake * rig.shake * rig.view_height * SHAKE_SIZE;
        let noise = |a: f32, b: f32| (t * a).sin() * 0.6 + (t * b + 1.7).sin() * 0.4;
        let (right, up) = (*transform.right(), *transform.up());
        transform.translation += (right * noise(53.0, 37.0) + up * noise(47.0, 29.0)) * amount;
    }

    if let Some(mut dof) = dof {
        dof.focal_distance = rig.distance;
    }
    // Fog starts beyond the player, wherever the camera is.
    if let Some(mut fog) = fog {
        let falloff = FogFalloff::Linear {
            start: rig.distance + look.fog_start,
            end: rig.distance + look.fog_end,
        };
        if !matches!((&fog.falloff, &falloff), (FogFalloff::Linear { start: a, .. }, FogFalloff::Linear { start: b, .. }) if (a - b).abs() < 0.01)
        {
            fog.falloff = falloff;
        }
    }
}

/// How fast screen shake and the zoom punch fade (per second), how far the shake moves the camera
/// (a share of the visible height at full trauma), and how far the punch zooms in.
const SHAKE_FADE: f32 = 2.4;
const SHAKE_SIZE: f32 = 0.012;
const PUNCH_FADE: f32 = 5.0;
const PUNCH_ZOOM: f32 = 0.05;

/// Frame-rate independent exponential smoothing factor.
fn smoothing(rate: f32, dt: f32) -> f32 {
    1.0 - (-rate * dt).exp()
}
