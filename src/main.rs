//! ECS RO: an HD-2D Ragnarok-style prototype. See PLAN.md for the roadmap.

mod camera;
mod combat;
mod debug;
mod input;
mod level;
mod look;
mod loot;
mod message_log;
mod mobs;
mod movement;
mod player;
mod rng;
mod sprite3d;
mod sprite_editor;
mod targeting;

use bevy::prelude::*;
use bevy::window::WindowResolution;

fn main() {
    App::new()
        .add_plugins(
            DefaultPlugins
                // Pixel art must never be smoothed.
                .set(ImagePlugin::default_nearest())
                .set(WindowPlugin {
                    primary_window: Some(Window {
                        title: "ECS RO - Test Field".into(),
                        resolution: WindowResolution::new(1600, 900),
                        ..default()
                    }),
                    ..default()
                }),
        )
        .add_plugins((
            input::ActionsPlugin,
            movement::MovementPlugin,
            sprite3d::Sprite3dPlugin,
            look::LookPlugin,
            camera::CameraRigPlugin,
            level::LevelPlugin,
            player::PlayerPlugin,
            mobs::MobsPlugin,
            combat::CombatPlugin,
            targeting::TargetingPlugin,
            debug::DebugPlugin,
            sprite_editor::SpriteEditorPlugin,
            loot::LootPlugin,
            message_log::MessageLogPlugin,
        ))
        .init_resource::<rng::GameRng>()
        .run();
}
