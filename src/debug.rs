//! Debug toolkit (PLAN.md §5.8): F1 world inspector, F2 walk-grid/AI overlay, F3 look panel,
//! F4 spawn a monster, F5 kill all monsters, F6 post-processing toggle, F7 freeze AI, F12 screenshot, and command-line captures for automated checks:
//!
//! `cargo dev -- --screenshot out.png [--frames 240 | --frames "100,110,120"] [--yaw 1] [--zoom 20] [--no-post]
//!   [--look-panel] [--grid] [--no-vsync] [--walk "N:60,NE:40"] [--hair 3] [--press "F5:120"]
//!   [--pad "aim:N@60-200,next@150,prev@180,attack@220,click@300,clear@400"] [--hp 10]`
//!
//! `--pad` drives controller actions (aim holds the right stick in a screen direction over a
//! frame range; next/prev = R1/L1, attack = A, clear = B) and `click` left-clicks the monster
//! nearest the player through the real mouse-picking path.
//!
//! `--walk` holds the move stick in screen directions (N = up) for the given frame counts
//! and the capture logs the player's final position.
//! `--look "(msaa_samples: 1, bloom: 0.3)"` overrides any LookSettings fields at startup.

use std::f32::consts::{FRAC_1_SQRT_2, FRAC_PI_2};
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

use bevy::{
    diagnostic::{DiagnosticsStore, FrameTimeDiagnosticsPlugin},
    prelude::*,
    render::view::screenshot::{save_to_disk, Screenshot, ScreenshotCaptured},
    window::{PresentMode, PrimaryWindow},
};
use bevy_egui::{egui, EguiContexts, EguiPlugin, EguiPrimaryContextPass};
use bevy_inspector_egui::quick::WorldInspectorPlugin;

use crate::camera::{CameraRig, MainCamera};
use crate::combat::{AttackOrder, Health};
use crate::input::{Action, InputOverride};
use crate::level::{cell_center, walk_grid::WalkGrid};
use crate::look::{LookSettings, Tonemapper};
use crate::mobs::ai::{AiPaused, Brain, BrainState};
use crate::loot::GroundItem;
use crate::mobs::{kill, random_walkable_cell, spawn_mob, Aggro, Dying, Mob, MobDef, Spawner};
use crate::movement::{Facing, Mover, SimPosition};
use crate::player::Player;
use crate::rng::GameRng;
use crate::sprite3d::{BlobShadowAssets, LayerRole, SpriteAnimation, SpriteLayer, SpriteSheet};
use crate::targeting::{cone_candidates, Targeting, TargetingSystems, CONE_HALF_ANGLE, CONE_RANGE};
use leafwing_input_manager::prelude::ActionState;

pub struct DebugPlugin;

impl Plugin for DebugPlugin {
    fn build(&self, app: &mut App) {
        app.add_plugins((
            EguiPlugin::default(),
            FrameTimeDiagnosticsPlugin::default(),
            WorldInspectorPlugin::new().run_if(|ui: Res<DebugUi>| ui.inspector),
        ))
        .init_resource::<DebugUi>()
        .add_systems(Startup, spawn_help_text)
        .add_systems(
            Update,
            (
                debug_hotkeys,
                mob_hotkeys,
                (draw_walk_grid, draw_ai, draw_targeting).run_if(|ui: Res<DebugUi>| ui.grid_overlay),
            ),
        )
        .add_systems(
            EguiPrimaryContextPass,
            look_panel.run_if(|ui: Res<DebugUi>| ui.look_panel),
        );

        if let Some(text) = arg_value("--look") {
            match ron::from_str::<LookSettings>(&text) {
                Ok(look) => {
                    app.insert_resource(look);
                }
                Err(e) => warn!("Ignoring --look, invalid RON: {e}"),
            }
        }
        if let Some(capture) = AutoCapture::from_args() {
            app.insert_resource(capture)
                .add_systems(PostStartup, apply_capture_options)
                .add_systems(
                    Update,
                    (scripted_input.in_set(ScriptedInputSystems), auto_capture)
                        .chain()
                        .before(debug_hotkeys)
                        .before(mob_hotkeys)
                        .before(TargetingSystems),
                );
        }
    }
}

/// Scripted capture input; systems that read input order themselves after it.
#[derive(SystemSet, Debug, Clone, PartialEq, Eq, Hash)]
pub struct ScriptedInputSystems;

#[derive(Resource, Default)]
pub struct DebugUi {
    pub inspector: bool,
    pub grid_overlay: bool,
    pub look_panel: bool,
}

fn spawn_help_text(mut commands: Commands) {
    commands.spawn((
        Name::new("Help Text"),
        Text::new(concat!(
            "WASD move | click monster: target + attack | click item / F: loot | I inventory | L auto-loot | Esc clear target | Q/E rotate | wheel zoom | H hairstyle\n",
            "Pad: LS move | RS aim (45 deg cone) | L1/R1 cycle | A attack | X loot | Y inventory | B clear | L2/R2 rotate\n",
            "F1 inspector | F2 grid/AI | F3 look | F4 spawn mob | F5 kill mobs | F6 post FX | F7 freeze AI | F8 drop test | F9 sprite editor | F12 screenshot",
        )),
        TextFont::from_font_size(14.0),
        TextColor(Color::srgba(1.0, 1.0, 1.0, 0.85)),
        Node {
            position_type: PositionType::Absolute,
            left: Val::Px(12.0),
            bottom: Val::Px(10.0),
            ..default()
        },
    ));
}

fn debug_hotkeys(
    mut commands: Commands,
    keys: Res<ButtonInput<KeyCode>>,
    mut ui: ResMut<DebugUi>,
    mut look: ResMut<LookSettings>,
    mut layers: Query<&mut SpriteLayer>,
    sheets: Res<Assets<SpriteSheet>>,
) {
    if keys.just_pressed(KeyCode::KeyH) {
        for mut layer in &mut layers {
            if let (LayerRole::Head, Some(sheet)) = (layer.role, sheets.get(&layer.sheet)) {
                layer.row_offset = (layer.row_offset + 1) % sheet.row_count().max(1);
                info!("Hairstyle {}", layer.row_offset);
            }
        }
    }
    if keys.just_pressed(KeyCode::F1) {
        ui.inspector = !ui.inspector;
    }
    if keys.just_pressed(KeyCode::F2) {
        ui.grid_overlay = !ui.grid_overlay;
    }
    if keys.just_pressed(KeyCode::F3) {
        ui.look_panel = !ui.look_panel;
    }
    if keys.just_pressed(KeyCode::F6) {
        look.post_enabled = !look.post_enabled;
    }
    if keys.just_pressed(KeyCode::F12) {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |d| d.as_secs());
        if let Err(e) = std::fs::create_dir_all("screenshots") {
            warn!("Cannot create screenshots folder: {e}");
        }
        commands
            .spawn(Screenshot::primary_window())
            .observe(save_to_disk(format!("screenshots/shot-{stamp}.png")));
    }
}

/// F2: blocked cells (red), grid lines, and each mover's collision circle, cell and facing.
fn draw_walk_grid(
    mut gizmos: Gizmos,
    grid: Option<Res<WalkGrid>>,
    movers: Query<(&SimPosition, &Mover, &Facing)>,
) {
    let Some(grid) = grid else {
        return;
    };
    // Gizmo rects and circles lie in their local XY plane; this lays them on the ground.
    let flat = Quat::from_rotation_x(FRAC_PI_2);
    let lift = Vec3::Y * 0.03;

    let center = grid.min().as_vec2() + grid.size().as_vec2() / 2.0;
    gizmos.grid(
        Isometry3d::new(Vec3::new(center.x, 0.02, center.y), flat),
        grid.size().as_uvec2(),
        Vec2::ONE,
        Color::srgba(1.0, 1.0, 1.0, 0.12),
    );
    for cell in grid.blocked_cells() {
        gizmos.rect(
            Isometry3d::new(cell_center(cell) + lift, flat),
            Vec2::splat(0.85),
            Color::srgb(1.0, 0.25, 0.2),
        );
    }
    for (pos, mover, facing) in &movers {
        let p = Vec3::new(pos.current.x, 0.0, pos.current.y) + lift;
        let cell = WalkGrid::cell_at(pos.current);
        gizmos.rect(
            Isometry3d::new(cell_center(cell) + lift, flat),
            Vec2::splat(0.95),
            Color::srgb(0.3, 1.0, 0.4),
        );
        gizmos.circle(Isometry3d::new(p, flat), mover.radius, Color::srgb(1.0, 0.9, 0.2));
        let dir = facing.0.to_vec();
        gizmos.arrow(p, p + Vec3::new(dir.x, 0.0, dir.y) * 0.9, Color::srgb(1.0, 0.9, 0.2));
    }
}

/// Monster the F4 key spawns next to the player.
const DEBUG_MOB: &str = "mobs/drops.mob.ron";

/// F4 spawns a monster near the player, F5 kills every monster (they play their death
/// animation; spawners refill after their delay), F7 freezes or resumes all AI.
#[allow(clippy::too_many_arguments)]
fn mob_hotkeys(
    mut commands: Commands,
    keys: Res<ButtonInput<KeyCode>>,
    asset_server: Res<AssetServer>,
    defs: Res<Assets<MobDef>>,
    grid: Option<Res<WalkGrid>>,
    mut rng: ResMut<GameRng>,
    mut meshes: ResMut<Assets<Mesh>>,
    shadow: Res<BlobShadowAssets>,
    mut paused: ResMut<AiPaused>,
    player: Query<&SimPosition, With<Player>>,
    mut mobs: Query<(Entity, &mut SpriteAnimation), (With<Mob>, Without<Dying>)>,
) {
    if keys.just_pressed(KeyCode::F4) {
        let handle: Handle<MobDef> = asset_server.load(DEBUG_MOB);
        let near = player.iter().next().map(|p| WalkGrid::cell_at(p.current));
        match (defs.get(&handle), grid, near) {
            (Some(def), Some(grid), Some(near)) => {
                if let Some(cell) = random_walkable_cell(&grid, &mut rng, near, 2) {
                    spawn_mob(&mut commands, &mut meshes, &shadow, &mut rng, handle.clone(), def, cell, None);
                    info!("Spawned {} at {cell}", def.name);
                }
            }
            _ => warn!("{DEBUG_MOB} is not loaded yet"),
        }
    }
    if keys.just_pressed(KeyCode::F5) {
        let mut count = 0;
        for (entity, mut anim) in &mut mobs {
            kill(&mut commands, entity, &mut anim);
            count += 1;
        }
        info!("Killed {count} monsters");
    }
    if keys.just_pressed(KeyCode::F7) {
        paused.0 = !paused.0;
        info!("AI {}", if paused.0 { "frozen" } else { "running" });
    }
}

/// F2 (with the grid): spawner areas, aggro ranges, and each monster's state and path.
fn draw_ai(
    mut gizmos: Gizmos,
    defs: Res<Assets<MobDef>>,
    spawners: Query<&Spawner>,
    mobs: Query<(&Mob, &Brain, &SimPosition)>,
) {
    let flat = Quat::from_rotation_x(FRAC_PI_2);
    let lift = Vec3::Y * 0.05;
    let ground = |p: Vec2| Vec3::new(p.x, 0.0, p.y) + lift;

    for spawner in &spawners {
        gizmos.circle(
            Isometry3d::new(cell_center(spawner.center) + lift, flat),
            spawner.radius as f32 + 0.5,
            Color::srgba(0.4, 0.7, 1.0, 0.6),
        );
    }
    for (mob, brain, pos) in &mobs {
        let here = ground(pos.current);
        let color = match brain.state {
            BrainState::Idle => Color::srgb(0.7, 0.7, 0.7),
            BrainState::Wander => Color::srgb(0.3, 1.0, 0.4),
            BrainState::Chase(_) => Color::srgb(1.0, 0.2, 0.2),
            BrainState::Return => Color::srgb(0.3, 0.6, 1.0),
        };
        gizmos.circle(Isometry3d::new(here, flat), 0.6, color);
        let mut from = here;
        for &cell in brain.path.iter().rev() {
            let to = cell_center(cell) + lift;
            gizmos.line(from, to, color);
            from = to;
        }
        if let Some(def) = defs.get(&mob.def)
            && def.aggro == Aggro::Aggressive
        {
            gizmos.circle(Isometry3d::new(here, flat), def.view_range, Color::srgba(1.0, 0.2, 0.2, 0.35));
        }
    }
}

/// F2: the controller's aiming cone and the monsters inside it (invisible in normal play).
fn draw_targeting(
    mut gizmos: Gizmos,
    player: Single<(&SimPosition, &Targeting), With<Player>>,
    units: Query<(Entity, &SimPosition, &Mover), (With<Mob>, Without<Dying>)>,
) {
    let (pos, targeting) = *player;
    let Some(aim) = targeting.aim else {
        return;
    };
    let ground = |p: Vec2| Vec3::new(p.x, 0.06, p.y);
    let color = Color::srgba(1.0, 0.85, 0.2, 0.8);
    let origin = pos.current;
    let edge = |angle: f32| origin + Vec2::from_angle(angle).rotate(aim) * CONE_RANGE;
    let arc: Vec<Vec3> = (0..=8)
        .map(|i| ground(edge(-CONE_HALF_ANGLE + CONE_HALF_ANGLE * 2.0 * i as f32 / 8.0)))
        .collect();
    gizmos.line(ground(origin), arc[0], color);
    gizmos.line(ground(origin), arc[8], color);
    gizmos.linestrip(arc, color);
    let flat = Quat::from_rotation_x(FRAC_PI_2);
    let candidates = cone_candidates(
        origin,
        aim,
        CONE_HALF_ANGLE,
        CONE_RANGE,
        units.iter().map(|(e, p, m)| (e, p.current, m.radius)),
    );
    for (i, entity) in candidates.iter().enumerate() {
        if let Ok((_, p, m)) = units.get(*entity) {
            // Nearest candidate gets the biggest marker.
            let size = m.radius + 0.35 - 0.05 * i.min(4) as f32;
            gizmos.circle(Isometry3d::new(ground(p.current), flat), size, color);
        }
    }
}

fn look_panel(
    mut contexts: EguiContexts,
    mut look: ResMut<LookSettings>,
    mut rig: Single<&mut CameraRig>,
    diagnostics: Res<DiagnosticsStore>,
) -> Result {
    // Edit a copy so change detection (and re-applying the look) only fires on real edits.
    let mut edited = look.clone();
    let mut distance = rig.target_distance;
    let fps = diagnostics
        .get(&FrameTimeDiagnosticsPlugin::FPS)
        .and_then(|d| d.smoothed())
        .unwrap_or(0.0);

    egui::Window::new("Look (F3)")
        .default_pos([12.0, 12.0])
        .default_width(320.0)
        .show(contexts.ctx_mut()?, |ui| {
            ui.label(format!("{fps:.0} FPS"));

            egui::CollapsingHeader::new("Camera")
                .default_open(true)
                .show(ui, |ui| {
                    ui.add(egui::Slider::new(&mut edited.fov_deg, 8.0..=60.0).text("FOV (deg)"));
                    ui.add(egui::Slider::new(&mut edited.pitch_deg, 15.0..=75.0).text("Pitch (deg)"));
                    ui.add(egui::Slider::new(&mut distance, 14.0..=90.0).text("Distance"));
                });

            egui::CollapsingHeader::new("Post-processing")
                .default_open(true)
                .show(ui, |ui| {
                    ui.checkbox(&mut edited.post_enabled, "Enabled (F6)");
                    egui::ComboBox::from_label("Tonemapper")
                        .selected_text(format!("{:?}", edited.tonemapper))
                        .show_ui(ui, |ui| {
                            for t in Tonemapper::ALL {
                                ui.selectable_value(&mut edited.tonemapper, t, format!("{t:?}"));
                            }
                        });
                    ui.add(egui::Slider::new(&mut edited.exposure, -3.0..=3.0).text("Exposure (EV)"));
                    ui.add(egui::Slider::new(&mut edited.saturation, 0.0..=2.0).text("Saturation"));
                    ui.add(egui::Slider::new(&mut edited.contrast, 0.5..=1.5).text("Contrast"));
                    ui.add(egui::Slider::new(&mut edited.temperature, -0.5..=0.5).text("Temperature"));
                    ui.add(egui::Slider::new(&mut edited.bloom, 0.0..=0.6).text("Bloom"));
                    ui.add(egui::Slider::new(&mut edited.vignette, 0.0..=1.0).text("Vignette"));
                    ui.separator();
                    ui.checkbox(&mut edited.dof_enabled, "Depth of field (tilt-shift)");
                    ui.checkbox(&mut edited.dof_bokeh, "Bokeh mode (slower)");
                    ui.add(
                        egui::Slider::new(&mut edited.dof_f_stops, 0.05..=8.0)
                            .logarithmic(true)
                            .text("Aperture (f-stops)"),
                    );
                    ui.add(egui::Slider::new(&mut edited.dof_max_blur_px, 0.0..=64.0).text("Max blur (px)"));
                    ui.separator();
                    ui.checkbox(&mut edited.fog_enabled, "Distance fog");
                    color_row(ui, "Fog color", &mut edited.fog_color);
                    ui.add(egui::Slider::new(&mut edited.fog_start, 0.0..=150.0).text("Fog start"));
                    ui.add(egui::Slider::new(&mut edited.fog_end, 10.0..=300.0).text("Fog end"));
                });

            egui::CollapsingHeader::new("Lighting").show(ui, |ui| {
                ui.add(
                    egui::Slider::new(&mut edited.sun_illuminance, 0.0..=40_000.0)
                        .logarithmic(true)
                        .text("Sun (lux)"),
                );
                color_row(ui, "Sun color", &mut edited.sun_color);
                ui.add(egui::Slider::new(&mut edited.sun_azimuth_deg, -180.0..=180.0).text("Sun azimuth"));
                ui.add(egui::Slider::new(&mut edited.sun_elevation_deg, 5.0..=89.0).text("Sun elevation"));
                ui.separator();
                color_row(ui, "Ambient color", &mut edited.ambient_color);
                ui.add(egui::Slider::new(&mut edited.ambient_brightness, 0.0..=3000.0).text("Ambient"));
                ui.separator();
                ui.add(
                    egui::Slider::new(&mut edited.lamp_intensity, 0.0..=4_000_000.0)
                        .logarithmic(true)
                        .text("Lamp (lumens)"),
                );
                color_row(ui, "Lamp color", &mut edited.lamp_color);
            });

            egui::CollapsingHeader::new("Quality").show(ui, |ui| {
                egui::ComboBox::from_label("MSAA")
                    .selected_text(format!("{}x", edited.msaa_samples))
                    .show_ui(ui, |ui| {
                        for samples in [1, 2, 4] {
                            ui.selectable_value(&mut edited.msaa_samples, samples, format!("{samples}x"));
                        }
                    });
                egui::ComboBox::from_label("Shadow map")
                    .selected_text(format!("{}", edited.shadow_map_size))
                    .show_ui(ui, |ui| {
                        for size in [1024, 2048, 4096] {
                            ui.selectable_value(&mut edited.shadow_map_size, size, format!("{size}"));
                        }
                    });
                ui.checkbox(&mut edited.lamp_shadows, "Lamp shadows");
            });

            ui.separator();
            ui.horizontal(|ui| {
                if ui.button("Log as RON").clicked() {
                    match ron::ser::to_string_pretty(&edited, ron::ser::PrettyConfig::default()) {
                        Ok(text) => info!("LookSettings:\n{text}"),
                        Err(e) => warn!("Cannot serialize LookSettings: {e}"),
                    }
                }
                if ui.button("Reset").clicked() {
                    edited = LookSettings::default();
                    distance = edited.default_distance;
                }
            });
        });

    look.set_if_neq(edited);
    if distance != rig.target_distance {
        rig.target_distance = distance;
    }
    Ok(())
}

fn color_row(ui: &mut egui::Ui, label: &str, color: &mut [f32; 3]) {
    ui.horizontal(|ui| {
        ui.color_edit_button_rgb(color);
        ui.label(label);
    });
}

/// Command-line screenshot request: capture after `frames` frames, then exit.
#[derive(Resource)]
struct AutoCapture {
    path: PathBuf,
    /// Frames to capture (the last one exits). With several, each file gets a `-<frame>` suffix.
    frames: Vec<u32>,
    yaw_step: i32,
    zoom: Option<f32>,
    no_post: bool,
    look_panel: bool,
    grid: bool,
    no_vsync: bool,
    /// Scripted stick input: (screen direction, frames to hold it).
    walk: Vec<(Vec2, u32)>,
    hair: Option<u32>,
    /// Starting player HP.
    hp: Option<i32>,
    /// Scripted key presses: (key, frame).
    press: Vec<(KeyCode, u32)>,
    /// Scripted controller actions and mouse clicks.
    pad: Vec<PadStep>,
    elapsed: u32,
}

impl AutoCapture {
    fn from_args() -> Option<Self> {
        Some(Self {
            path: arg_value("--screenshot")?.into(),
            frames: arg_value("--frames").map_or_else(
                || vec![240],
                |v| {
                    let mut frames: Vec<u32> = v.split(',').filter_map(|f| f.trim().parse().ok()).collect();
                    frames.sort_unstable();
                    frames
                },
            ),
            yaw_step: arg_value("--yaw").and_then(|v| v.parse().ok()).unwrap_or(0),
            zoom: arg_value("--zoom").and_then(|v| v.parse().ok()),
            no_post: has_flag("--no-post"),
            look_panel: has_flag("--look-panel"),
            grid: has_flag("--grid"),
            no_vsync: has_flag("--no-vsync"),
            walk: arg_value("--walk").map_or_else(Vec::new, |s| parse_walk(&s)),
            hair: arg_value("--hair").and_then(|v| v.parse().ok()),
            hp: arg_value("--hp").and_then(|v| v.parse().ok()),
            press: arg_value("--press").map_or_else(Vec::new, |s| parse_presses(&s)),
            pad: arg_value("--pad").map_or_else(Vec::new, |s| parse_pad(&s)),
            elapsed: 0,
        })
    }

    /// The scripted stick direction for the current frame, if the script is still running.
    fn scripted_stick(&self) -> Option<Vec2> {
        let mut end = 0;
        for &(dir, frames) in &self.walk {
            end += frames;
            if self.elapsed < end {
                return Some(dir);
            }
        }
        None
    }
}

#[derive(Debug, Clone, Copy)]
enum PadStep {
    /// Hold the right stick in a screen direction from `from` to `to` (frames, inclusive).
    Aim { dir: Vec2, from: u32, to: u32 },
    /// Press a button action on one frame.
    Press { action: Action, frame: u32 },
    /// Left-click the monster nearest the player.
    Click { frame: u32 },
    /// Hover the ground item nearest the player from `frame`, click it 10 frames later.
    ClickItem { frame: u32 },
}

/// Parses `"aim:N@60-200,next@150,prev@180,attack@220,click@300,item@350,clear@400"`.
fn parse_pad(script: &str) -> Vec<PadStep> {
    script
        .split(',')
        .filter_map(|step| {
            let (name, when) = step.trim().split_once('@')?;
            let step = if let Some(dir) = name.strip_prefix("aim:") {
                let (from, to) = when.split_once('-')?;
                PadStep::Aim {
                    dir: screen_dir(dir)?,
                    from: from.parse().ok()?,
                    to: to.parse().ok()?,
                }
            } else {
                let frame = when.parse().ok()?;
                let action = match name {
                    "next" => Action::TargetNext,
                    "prev" => Action::TargetPrev,
                    "attack" => Action::Attack,
                    "clear" => Action::ClearTarget,
                    "click" => return Some(PadStep::Click { frame }),
                    "item" => return Some(PadStep::ClickItem { frame }),
                    _ => {
                        warn!("Unknown --pad step {name:?}");
                        return None;
                    }
                };
                PadStep::Press { action, frame }
            };
            Some(step)
        })
        .collect()
}

/// A screen direction name (N = up) as a unit vector.
fn screen_dir(name: &str) -> Option<Vec2> {
    let d = FRAC_1_SQRT_2;
    Some(match name.to_ascii_uppercase().as_str() {
        "N" => Vec2::new(0.0, 1.0),
        "NE" => Vec2::new(d, d),
        "E" => Vec2::new(1.0, 0.0),
        "SE" => Vec2::new(d, -d),
        "S" => Vec2::new(0.0, -1.0),
        "SW" => Vec2::new(-d, -d),
        "W" => Vec2::new(-1.0, 0.0),
        "NW" => Vec2::new(-d, d),
        "STOP" => Vec2::ZERO,
        _ => return None,
    })
}

/// Parses `"F5:120,F7:300"` into (key, frame) presses.
fn parse_presses(script: &str) -> Vec<(KeyCode, u32)> {
    script
        .split(',')
        .filter_map(|step| {
            let (name, frame) = step.trim().split_once(':')?;
            let key = match name.to_ascii_uppercase().as_str() {
                "F1" => KeyCode::F1,
                "F2" => KeyCode::F2,
                "F3" => KeyCode::F3,
                "F4" => KeyCode::F4,
                "F5" => KeyCode::F5,
                "F6" => KeyCode::F6,
                "F7" => KeyCode::F7,
                "F8" => KeyCode::F8,
                "F9" => KeyCode::F9,
                "[" => KeyCode::BracketLeft,
                "]" => KeyCode::BracketRight,
                "H" => KeyCode::KeyH,
                "Q" => KeyCode::KeyQ,
                "E" => KeyCode::KeyE,
                "F" => KeyCode::KeyF,
                "I" => KeyCode::KeyI,
                "L" => KeyCode::KeyL,
                "TAB" => KeyCode::Tab,
                _ => {
                    warn!("Unknown --press key {name:?}");
                    return None;
                }
            };
            Some((key, frame.parse().ok()?))
        })
        .collect()
}

/// Parses `"N:60,NE:40,stop:10"` into screen-space stick directions (N = up) and durations.
fn parse_walk(script: &str) -> Vec<(Vec2, u32)> {
    script
        .split(',')
        .filter_map(|step| {
            let (name, frames) = step.trim().split_once(':')?;
            let Some(dir) = screen_dir(name) else {
                warn!("Unknown --walk direction {name:?}");
                return None;
            };
            Some((dir, frames.parse().ok()?))
        })
        .collect()
}

fn arg_value(flag: &str) -> Option<String> {
    let mut args = std::env::args().skip_while(|a| a != flag);
    args.next()?;
    args.next()
}

fn has_flag(flag: &str) -> bool {
    std::env::args().any(|a| a == flag)
}

fn apply_capture_options(
    capture: Res<AutoCapture>,
    mut rig: Single<&mut CameraRig>,
    mut look: ResMut<LookSettings>,
    mut ui: ResMut<DebugUi>,
    mut window: Single<&mut Window, With<PrimaryWindow>>,
    mut layers: Query<&mut SpriteLayer>,
    mut input_override: ResMut<InputOverride>,
    mut player_health: Query<&mut Health, With<Player>>,
) {
    input_override.scripted_mouse = true;
    if let Some(hp) = capture.hp {
        for mut health in &mut player_health {
            health.current = hp.clamp(1, health.max);
        }
    }
    if let Some(hair) = capture.hair {
        for mut layer in &mut layers {
            if layer.role == LayerRole::Head {
                layer.row_offset = hair;
            }
        }
    }
    ui.look_panel = capture.look_panel;
    ui.grid_overlay = capture.grid;
    if capture.no_vsync {
        window.present_mode = PresentMode::AutoNoVsync;
    }
    rig.yaw_step = capture.yaw_step;
    rig.yaw = rig.target_yaw();
    if let Some(zoom) = capture.zoom {
        rig.target_distance = zoom;
        rig.distance = zoom;
    }
    if capture.no_post {
        look.post_enabled = false;
    }
}

/// Feeds the capture's scripted stick, keys, controller actions and clicks into the input state.
#[allow(clippy::too_many_arguments)]
fn scripted_input(
    mut capture: ResMut<AutoCapture>,
    mut input_override: ResMut<InputOverride>,
    mut keys: ResMut<ButtonInput<KeyCode>>,
    mut mouse: ResMut<ButtonInput<MouseButton>>,
    mut actions: Query<&mut ActionState<Action>, With<Player>>,
    player: Query<&SimPosition, With<Player>>,
    camera: Single<(&Camera, &GlobalTransform), With<MainCamera>>,
    mobs: Query<&Transform, (With<Mob>, Without<Dying>)>,
    items: Query<&Transform, With<GroundItem>>,
) {
    capture.elapsed += 1;
    let frame = capture.elapsed;
    input_override.stick = capture.scripted_stick();
    for &(key, at) in &capture.press {
        if at == frame {
            keys.press(key);
        } else if at + 1 == frame {
            keys.release(key);
        }
    }
    let Ok(mut actions) = actions.single_mut() else {
        return;
    };
    for step in capture.pad.clone() {
        match step {
            PadStep::Aim { dir, from, to } if (from..=to).contains(&frame) => {
                actions.set_axis_pair(&Action::Aim, dir);
            }
            PadStep::Press { action, frame: at } if at == frame => actions.press(&action),
            PadStep::Press { action, frame: at } if at + 1 == frame => actions.release(&action),
            PadStep::Click { frame: at } if at == frame => {
                let here = player
                    .iter()
                    .next()
                    .map_or(Vec3::ZERO, |p| Vec3::new(p.current.x, 0.0, p.current.y));
                let (camera, camera_transform) = *camera;
                let nearest = mobs
                    .iter()
                    .min_by(|a, b| a.translation.distance(here).total_cmp(&b.translation.distance(here)));
                input_override.cursor = nearest.and_then(|m| {
                    camera
                        .world_to_viewport(camera_transform, m.translation + Vec3::Y * 0.4)
                        .ok()
                });
                mouse.press(MouseButton::Left);
            }
            PadStep::Click { frame: at } if at + 1 == frame => mouse.release(MouseButton::Left),
            PadStep::Click { frame: at } if at + 3 == frame => input_override.cursor = None,
            PadStep::ClickItem { frame: at } if (at..at + 10).contains(&frame) => {
                let here = player.iter().next().map_or(Vec2::ZERO, |p| p.current);
                let (camera, camera_transform) = *camera;
                let nearest = items.iter().min_by(|a, b| {
                    a.translation.xz().distance(here).total_cmp(&b.translation.xz().distance(here))
                });
                input_override.cursor = nearest.and_then(|item| {
                    camera
                        .world_to_viewport(camera_transform, item.translation + Vec3::Y * 0.3)
                        .ok()
                });
            }
            PadStep::ClickItem { frame: at } if at + 10 == frame => mouse.press(MouseButton::Left),
            PadStep::ClickItem { frame: at } if at + 11 == frame => mouse.release(MouseButton::Left),
            PadStep::ClickItem { frame: at } if at + 13 == frame => input_override.cursor = None,
            _ => {}
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn auto_capture(
    mut commands: Commands,
    capture: Res<AutoCapture>,
    diagnostics: Res<DiagnosticsStore>,
    player: Query<(&SimPosition, &Facing, &Targeting, Option<&AttackOrder>, &SpriteAnimation), With<Player>>,
    mobs: Query<(&Name, &SimPosition, &Brain)>,
    names: Query<&Name>,
) {
    let Some(index) = capture.frames.iter().position(|&f| f == capture.elapsed) else {
        return;
    };
    let last = index + 1 == capture.frames.len();
    let path = if capture.frames.len() > 1 {
        let stem = capture.path.file_stem().map_or_else(Default::default, |s| s.to_string_lossy().to_string());
        let ext = capture.path.extension().map_or("png".into(), |e| e.to_string_lossy().to_string());
        capture.path.with_file_name(format!("{stem}-{}.{ext}", capture.elapsed))
    } else {
        capture.path.clone()
    };
    let screenshot = commands.spawn(Screenshot::primary_window()).observe(save_to_disk(path)).id();
    if last {
        commands
            .entity(screenshot)
            .observe(|_: On<ScreenshotCaptured>, mut exit: MessageWriter<AppExit>| {
                exit.write(AppExit::Success);
            });
        if let Some(ms) = diagnostics
            .get(&FrameTimeDiagnosticsPlugin::FRAME_TIME)
            .and_then(|d| d.average())
        {
            info!("Average frame time: {ms:.2} ms ({:.0} FPS)", 1000.0 / ms);
        }
        for (pos, facing, targeting, order, anim) in &player {
            info!(
                "Player at ({:.3}, {:.3}), cell {}, facing {:?}, animation {:?}",
                pos.current.x,
                pos.current.y,
                WalkGrid::cell_at(pos.current),
                facing.0,
                anim.name
            );
            let name_of = |e: Entity| names.get(e).map_or("?".to_string(), |n| format!("{n} [{e}]"));
            info!(
                "Target: {}, aim: {:?}, attack order: {}",
                targeting.target.map_or("none".to_string(), name_of),
                targeting.aim,
                order.map_or("none".to_string(), |o| format!("{} (in reach: {})", name_of(o.target), o.in_reach)),
            );
        }
        for (name, pos, brain) in &mobs {
            info!(
                "{name} at ({:.1}, {:.1}) {:?}, {} waypoints left",
                pos.current.x,
                pos.current.y,
                brain.state,
                brain.path.len()
            );
        }
    }
}
