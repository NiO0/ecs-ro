//! ECS RO: an HD-2D Ragnarok-style prototype. See PLAN.md for the roadmap.

mod args;
mod asset_folder;
mod audio;
mod bestiary;
mod camera;
mod click_move;
mod combat;
mod debug;
mod dualsense;
mod equipment;
mod input;
mod interior;
mod level;
mod look;
mod looks;
mod loot;
mod message_log;
mod mobs;
mod movement;
mod net;
mod npc;
mod occlusion;
mod orders;
mod pacing;
mod player;
mod progression;
mod rng;
mod save;
mod skills;
mod sprite3d;
mod sprite_editor;
mod stealth;
mod story;
mod targeting;
mod ui_style;
mod validate;
mod water;
mod world_curve;

use bevy::prelude::*;
use bevy::window::WindowResolution;

fn main() {
    // `--validate`: check every content file under assets/ and exit.
    if std::env::args().any(|a| a == "--validate") {
        std::process::exit(validate::report());
    }
    // `--size 1280x720`: window size (for performance tests).
    let size = std::env::args()
        .skip_while(|a| a != "--size")
        .nth(1)
        .and_then(|s| {
            let (w, h) = s.split_once('x')?;
            Some((w.parse().ok()?, h.parse().ok()?))
        })
        .unwrap_or((1600, 900));
    App::new()
        .add_plugins(
            DefaultPlugins
                // Pixel art must never be smoothed.
                .set(ImagePlugin::default_nearest())
                .set(AssetPlugin {
                    file_path: asset_folder::asset_folder().to_string_lossy().into_owned(),
                    ..default()
                })
                .set(WindowPlugin {
                    primary_window: Some(Window {
                        title: "ECS RO - Test Field".into(),
                        resolution: WindowResolution::new(size.0, size.1),
                        ..default()
                    }),
                    ..default()
                }),
        )
        // Before the plugins whose settings it reads from the disk.
        .add_plugins(save::SavePlugin)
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
            pacing::PacingPlugin,
        ))
        // Tuples hold at most 15 plugins.
        .add_plugins((
            loot::LootPlugin,
            message_log::MessageLogPlugin,
            occlusion::OcclusionPlugin,
            (npc::NpcPlugin, story::StoryPlugin),
            click_move::ClickMovePlugin,
            (world_curve::WorldCurvePlugin, water::WaterPlugin),
            net::NetPlugin,
            progression::ProgressionPlugin,
            skills::SkillsPlugin,
            (equipment::EquipmentPlugin, looks::LooksPlugin),
            interior::InteriorPlugin,
            audio::SoundPlugin,
            dualsense::DualSensePlugin,
            stealth::StealthPlugin,
            bestiary::BestiaryPlugin,
        ))
        .insert_resource(rng::GameRng::for_launch())
        .run();
}
