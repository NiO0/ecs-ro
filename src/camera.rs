//! HD-2D camera rig: narrow-FOV perspective at a fixed pitch, orbiting the player in
//! 45° steps (so the 8 joystick directions stay grid-aligned), smooth follow and zoom,
//! and a depth-of-field focus locked onto the player for the tilt-shift look.

use std::f32::consts::FRAC_PI_4;

use bevy::{
    camera::Hdr,
    core_pipeline::tonemapping::Tonemapping,
    input::mouse::{AccumulatedMouseScroll, MouseScrollUnit},
    post_process::dof::DepthOfField,
    prelude::*,
    render::view::ColorGrading,
};
use bevy_egui::input::EguiWantsInput;
use leafwing_input_manager::prelude::ActionState;

use crate::input::Action;
use crate::look::LookSettings;

pub struct CameraRigPlugin;

impl Plugin for CameraRigPlugin {
    fn build(&self, app: &mut App) {
        app.add_systems(Startup, spawn_camera)
            .add_systems(Update, (camera_input, update_camera_rig).chain());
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
    /// Orbit angle in 45° steps; unbounded so smoothing never wraps the long way round.
    pub yaw_step: i32,
    /// Current (smoothed) yaw in radians.
    pub yaw: f32,
    pub distance: f32,
    pub target_distance: f32,
    pub focus: Vec3,
}

impl CameraRig {
    pub fn target_yaw(&self) -> f32 {
        self.yaw_step as f32 * FRAC_PI_4
    }
}

const ZOOM_MIN: f32 = 14.0;
const ZOOM_MAX: f32 = 90.0;
/// Height above the target's feet that the camera looks at and focuses on.
const FOCUS_HEIGHT: f32 = 1.0;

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
            yaw_step: 0,
            yaw: 0.0,
            distance: look.default_distance,
            target_distance: look.default_distance,
            focus: Vec3::Y * FOCUS_HEIGHT,
        },
    ));
}

fn camera_input(
    keys: Res<ButtonInput<KeyCode>>,
    actions: Query<&ActionState<Action>>,
    scroll: Res<AccumulatedMouseScroll>,
    egui_input: Option<Res<EguiWantsInput>>,
    mut rig: Single<&mut CameraRig>,
) {
    for action_state in &actions {
        if action_state.just_pressed(&Action::CameraLeft) {
            rig.yaw_step += 1;
        }
        if action_state.just_pressed(&Action::CameraRight) {
            rig.yaw_step -= 1;
        }
    }

    let mut zoom_steps = 0.0;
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
        rig.target_distance = (rig.target_distance * 0.9_f32.powf(zoom_steps)).clamp(ZOOM_MIN, ZOOM_MAX);
    }
}

pub fn update_camera_rig(
    time: Res<Time>,
    look: Res<LookSettings>,
    target: Option<Single<&Transform, (With<CameraTarget>, Without<MainCamera>)>>,
    camera: Single<(&mut CameraRig, &mut Transform, Option<&mut DepthOfField>), With<MainCamera>>,
) {
    let (mut rig, mut transform, dof) = camera.into_inner();
    let dt = time.delta_secs();

    let goal_focus = target.map_or(Vec3::ZERO, |t| t.translation) + Vec3::Y * FOCUS_HEIGHT;
    rig.focus = rig.focus.lerp(goal_focus, smoothing(10.0, dt));
    let target_yaw = rig.target_yaw();
    rig.yaw += (target_yaw - rig.yaw) * smoothing(12.0, dt);
    rig.distance += (rig.target_distance - rig.distance) * smoothing(12.0, dt);

    let pitch = look.pitch_deg.to_radians();
    let offset =
        Quat::from_rotation_y(rig.yaw) * Vec3::new(0.0, pitch.sin(), pitch.cos()) * rig.distance;
    *transform = Transform::from_translation(rig.focus + offset).looking_at(rig.focus, Vec3::Y);

    if let Some(mut dof) = dof {
        dof.focal_distance = rig.distance;
    }
}

/// Frame-rate independent exponential smoothing factor.
fn smoothing(rate: f32, dt: f32) -> f32 {
    1.0 - (-rate * dt).exp()
}
