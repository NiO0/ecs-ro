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
//! `--look "(anti_aliasing: Off, bloom: 0.3)"` overrides any LookSettings fields at startup;
//! `--fps 45` and `--vsync on|off|auto` set the frame pacing (pacing.rs), `--no-vsync` uncaps it.
//! `--weapon sword` starts with that item (`assets/items/<id>.item.ron`) in the bag and in hand.
//! `--flags`, `--quest` and `--talk` set up a moment of the story, with or without a capture (see
//! `story`).

use std::f32::consts::{FRAC_1_SQRT_2, FRAC_PI_2};
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

use bevy::{
    diagnostic::{DiagnosticsStore, FrameTimeDiagnosticsPlugin},
    prelude::*,
    render::view::screenshot::{Screenshot, ScreenshotCaptured, save_to_disk},
};
use bevy_egui::{EguiContexts, EguiPlugin, EguiPrimaryContextPass, egui};
use bevy_inspector_egui::quick::WorldInspectorPlugin;

use crate::audio::AudioSettings;
use crate::camera::{CameraRig, MainCamera, VIEW_HEIGHT_MAX, VIEW_HEIGHT_MIN, distance_for};
use crate::combat::Health;
use crate::combat::juice::CombatFeel;
use crate::dualsense::{ControllerSettings, DualSense};
use crate::equipment::Equipment;
use crate::input::{Action, InputOverride};
use crate::input::{LastInput, PadStyle};
use crate::level::{
    cell_center,
    walk_grid::{CORNERS, MonsterGrid, WalkGrid},
};
use crate::look::{AntiAliasing, LookSettings, Tonemapper, Vsync};
use crate::looks::Hairstyle;
use crate::loot::{GroundItem, Inventory, ItemStack, item_path};
use crate::mobs::ai::{AiPaused, Brain, BrainState};
use crate::mobs::{Aggro, Dying, Mob, MobDef, Spawner, kill, random_walkable_cell, spawn_mob};
use crate::movement::{Facing, Mover, SimPosition};
use crate::npc::Npc;
use crate::orders::PlayerOrder;
use crate::pacing::{FrameStats, LIMITS, Pacing};
use crate::player::Player;
use crate::rng::GameRng;
use crate::sprite3d::{BlobShadowAssets, LayerRole, SPRITE_SCALE, SpriteAnimation, SpriteLayer, SpriteSheet};
use crate::targeting::{CONE_HALF_ANGLE, CONE_RANGE, Targeting, TargetingSystems, cone_candidates};
use crate::world_curve::WorldCurve;
use leafwing_input_manager::prelude::ActionState;

pub struct DebugPlugin;

impl Plugin for DebugPlugin {
    fn build(&self, app: &mut App) {
        app.add_plugins((
            EguiPlugin::default(),
            // `--profile` averages the frame time over many more frames for steadier numbers.
            if has_flag("--profile") {
                FrameTimeDiagnosticsPlugin::new(300)
            } else {
                FrameTimeDiagnosticsPlugin::default()
            },
            WorldInspectorPlugin::new().run_if(|ui: Res<DebugUi>| ui.inspector),
        ))
        .init_resource::<DebugUi>()
        .add_systems(Startup, spawn_help_text)
        .add_systems(Update, update_help_text)
        .add_systems(
            Update,
            (
                debug_hotkeys,
                // A co-op guest's monsters belong to the host.
                mob_hotkeys.run_if(crate::net::has_authority),
                (draw_walk_grid, draw_ai, draw_targeting).run_if(|ui: Res<DebugUi>| ui.grid_overlay),
            ),
        )
        .add_systems(
            EguiPrimaryContextPass,
            look_panel.run_if(|ui: Res<DebugUi>| ui.look_panel),
        );

        // `--profile`: time every render pass on the GPU (logged with the capture's frame time).
        if has_flag("--profile") {
            app.add_plugins(bevy::render::diagnostic::RenderDiagnosticsPlugin);
        }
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

/// The help line at the bottom of the screen.
#[derive(Component)]
struct HelpText;

const KEYBOARD_HELP: &str = "WASD / click ground: move | click monster: attack | click NPC / item, F: talk / loot | I bag (double-click a weapon: equip) | C status | K skills | J quests | N monster notes | 1-9 skills | Insert/X sit | L auto-loot | P co-op | Esc clear target | Q/E, right-drag: camera | wheel zoom | H hair";
const DEBUG_HELP: &str = "F1 inspector | F2 grid/AI | F3 look | F4 spawn mob | F5 kill mobs | F6 post FX | F7 freeze AI | F8 drop test | F9/F10 head/weapon editor | F11 next level | F12 screenshot";

/// The pad's controls, named for the pad in hand (see `input::Action::default_input_map`).
fn pad_help(style: PadStyle) -> String {
    let [bottom, right, left, top] = style.face();
    let [l1, r1, l2, r2] = style.shoulders();
    let [create, options] = style.middle();
    format!(
        "Pad: left stick move | right stick aim (45 deg cone) | {l1}/{r1} cycle | {bottom} attack | {left} talk / loot | {top} bag | {right} clear | D-pad camera & zoom | hold {l2} + D-pad / face buttons: skills 1-8 | {r2}+{top}: skill 9 | {options} skills | {r2}+{options} notes | {create} status | {r2}+{create} quests | L3 sit | R3 auto-loot"
    )
}

fn help_text(style: PadStyle) -> String {
    format!("{KEYBOARD_HELP}\n{}\n{DEBUG_HELP}", pad_help(style))
}

/// The pad line follows the pad that's plugged in.
fn update_help_text(style: Res<PadStyle>, mut text: Single<&mut Text, With<HelpText>>) {
    if style.is_changed() {
        text.0 = help_text(*style);
    }
}

fn spawn_help_text(mut commands: Commands) {
    commands.spawn((
        Name::new("Help Text"),
        HelpText,
        crate::message_log::LogFloor,
        Text::new(help_text(PadStyle::default())),
        TextFont::from_font_size(12.0),
        TextColor(Color::srgba(1.0, 1.0, 1.0, 0.75)),
        // Stops short of the hotbar in the bottom-right corner.
        Node {
            position_type: PositionType::Absolute,
            left: Val::Px(12.0),
            right: Val::Px(570.0),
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
    player: Single<(&mut Hairstyle, &Children), With<Player>>,
    layers: Query<&SpriteLayer>,
    sheets: Res<Assets<SpriteSheet>>,
) {
    if keys.just_pressed(KeyCode::KeyH) {
        let (mut hair, children) = player.into_inner();
        let head = |child| layers.get(child).ok().filter(|l| l.role == LayerRole::Head);
        match children.iter().find_map(head).and_then(|l| sheets.get(&l.sheet)) {
            Some(sheet) => {
                let styles = sheet.row_count().max(1);
                hair.0 = (hair.0 % styles + 1) % styles;
                info!("Hairstyle {}", hair.0);
            }
            None => info!("This look has a head of its own: no hairstyles"),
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
        let stamp = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs());
        if let Err(e) = std::fs::create_dir_all("screenshots") {
            warn!("Cannot create screenshots folder: {e}");
        }
        commands
            .spawn(Screenshot::primary_window())
            .observe(save_to_disk(format!("screenshots/shot-{stamp}.png")));
    }
}

/// F2: blocked cells (red), grid lines, and each mover's collision circle, cell and facing.
fn draw_walk_grid(mut gizmos: Gizmos, grid: Option<Res<WalkGrid>>, movers: Query<(&SimPosition, &Mover, &Facing)>) {
    let Some(grid) = grid else {
        return;
    };
    // Gizmo rects and circles lie in their local XY plane; this lays them on the ground.
    let flat = Quat::from_rotation_x(FRAC_PI_2);
    let lift = Vec3::Y * 0.03;

    // Every cell's outline at its floor height (on flat ground this reads as a plain grid), and
    // a yellow edge wherever a step to the neighbour is too high (cliffs).
    let on_floor = |cell: IVec2| cell_center(cell) + Vec3::Y * grid.cell_height(cell) + lift;
    for z in 0..grid.size().y {
        for x in 0..grid.size().x {
            let cell = grid.min() + IVec2::new(x, z);
            let h = grid.heights(cell);
            let corner = |i: usize| {
                let c = (cell + CORNERS[i]).as_vec2();
                Vec3::new(c.x, h[i] + 0.02, c.y)
            };
            gizmos.linestrip(
                [corner(0), corner(1), corner(3), corner(2), corner(0)],
                Color::srgba(1.0, 1.0, 1.0, 0.12),
            );
            for (d, edge) in [(IVec2::X, (1, 3)), (IVec2::Y, (2, 3))] {
                let next = cell + d;
                if grid.is_walkable(cell) && grid.is_walkable(next) && !grid.can_step(cell, next) {
                    gizmos.line(
                        corner(edge.0) + lift,
                        corner(edge.1) + lift,
                        Color::srgb(1.0, 0.85, 0.1),
                    );
                }
            }
        }
    }
    for cell in grid.blocked_cells() {
        gizmos.rect(
            Isometry3d::new(on_floor(cell), flat),
            Vec2::splat(0.85),
            Color::srgb(1.0, 0.25, 0.2),
        );
    }
    for (pos, mover, facing) in &movers {
        let p = Vec3::new(pos.current.x, grid.height_at(pos.current), pos.current.y) + lift;
        let cell = WalkGrid::cell_at(pos.current);
        gizmos.rect(
            Isometry3d::new(on_floor(cell), flat),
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
    grid: MonsterGrid,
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
        match (defs.get(&handle), grid.get(), near) {
            (Some(def), Some(grid), Some(near)) => {
                if let Some(cell) = random_walkable_cell(grid, &mut rng, near, 2) {
                    spawn_mob(
                        &mut commands,
                        &mut meshes,
                        &shadow,
                        &mut rng,
                        handle.clone(),
                        def,
                        cell,
                        None,
                    );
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
            BrainState::Alert(_) | BrainState::Search(_) => Color::srgb(1.0, 0.85, 0.2),
            BrainState::Flee(_) | BrainState::Skirmish(..) => Color::srgb(0.8, 0.4, 1.0),
            BrainState::Windup(..) | BrainState::Special(_) => Color::srgb(1.0, 0.5, 0.0),
            BrainState::Exposed(_) => Color::srgb(1.0, 1.0, 1.0),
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
            gizmos.circle(
                Isometry3d::new(here, flat),
                def.view_range,
                Color::srgba(1.0, 0.2, 0.2, 0.35),
            );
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
    (pacing, stats): (Res<Pacing>, Res<FrameStats>),
    mut audio: ResMut<AudioSettings>,
    (mut controller, dualsense, last_input): (ResMut<ControllerSettings>, Res<DualSense>, Res<LastInput>),
    mut combat_feel: ResMut<CombatFeel>,
) -> Result {
    let mut volumes = *audio;
    let mut feel = *controller;
    let mut juice = *combat_feel;
    // Edit a copy so change detection (and re-applying the look) only fires on real edits.
    let mut edited = look.clone();
    let mut view_height = rig.view_height;
    let fps = diagnostics
        .get(&FrameTimeDiagnosticsPlugin::FPS)
        .and_then(|d| d.smoothed())
        .unwrap_or(0.0);

    egui::Window::new("Look (F3)")
        .default_pos([12.0, 12.0])
        .default_width(320.0)
        .show(contexts.ctx_mut()?, |ui| {
            ui.label(format!("{fps:.0} FPS"));

            egui::CollapsingHeader::new("Camera").default_open(true).show(ui, |ui| {
                ui.add(
                    egui::Slider::new(&mut edited.fov_deg, 6.0..=60.0)
                        .text("FOV (deg, narrower = less edge distortion)"),
                );
                ui.add(egui::Slider::new(&mut edited.pitch_deg, 15.0..=75.0).text("Pitch (deg)"));
                ui.add(
                    egui::Slider::new(&mut edited.world_curve, 0.0..=0.03)
                        .fixed_decimals(4)
                        .text("World curve"),
                );
                ui.add(
                    egui::Slider::new(&mut view_height, VIEW_HEIGHT_MIN..=VIEW_HEIGHT_MAX).text("Zoom (view height)"),
                );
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
                    ui.add(
                        egui::Slider::new(&mut edited.dof_sharp_zone, 0.0..=20.0)
                            .text("Sharp zone (depth around the focus)"),
                    );
                    ui.separator();
                    ui.checkbox(&mut edited.fog_enabled, "Distance fog");
                    color_row(ui, "Fog color", &mut edited.fog_color);
                    ui.add(egui::Slider::new(&mut edited.fog_start, 0.0..=150.0).text("Fog start (beyond player)"));
                    ui.add(egui::Slider::new(&mut edited.fog_end, 10.0..=300.0).text("Fog end (beyond player)"));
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
            });

            egui::CollapsingHeader::new("Quality").show(ui, |ui| {
                egui::ComboBox::from_label("Anti-aliasing")
                    .selected_text(edited.anti_aliasing.label())
                    .show_ui(ui, |ui| {
                        for aa in AntiAliasing::ALL {
                            ui.selectable_value(&mut edited.anti_aliasing, aa, aa.label());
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
                ui.checkbox(&mut edited.sun_shadows, "Sun shadows");
                ui.add(egui::Slider::new(&mut edited.shadow_cascades, 1..=4).text("Shadow cascades"));
                ui.checkbox(&mut edited.soft_shadows, "Soft shadow edges");
                ui.checkbox(&mut edited.depth_prepass, "Depth prepass (less overdraw)");
                ui.checkbox(&mut edited.water_reflections, "Water reflections");
            });

            egui::CollapsingHeader::new("Audio").show(ui, |ui| {
                ui.add(egui::Slider::new(&mut volumes.master, 0.0..=1.0).text("Master"));
                ui.add(egui::Slider::new(&mut volumes.music, 0.0..=1.0).text("Music"));
                ui.add(egui::Slider::new(&mut volumes.effects, 0.0..=1.0).text("Effects"));
            });

            egui::CollapsingHeader::new("Combat feel").show(ui, |ui| {
                ui.add(egui::Slider::new(&mut juice.hit_stop, 0.0..=2.0).text("Hit stop"));
                ui.add(egui::Slider::new(&mut juice.shake, 0.0..=2.0).text("Screen shake"));
                ui.add(egui::Slider::new(&mut juice.recoil, 0.0..=2.0).text("Recoil"));
                ui.checkbox(&mut juice.flash, "Hit flash");
                ui.checkbox(&mut juice.sparks, "Sparks");
            });

            egui::CollapsingHeader::new("Controller").show(ui, |ui| {
                ui.label(format!("DualSense: {}", dualsense.status()));
                ui.label(format!("Last input: {:?}", *last_input));
                ui.add(egui::Slider::new(&mut feel.haptics, 0.0..=1.0).text("Haptics"));
                ui.add(egui::Slider::new(&mut feel.speaker, 0.0..=1.0).text("Speaker"));
                ui.checkbox(&mut feel.lightbar, "Lightbar shows HP");
            });

            egui::CollapsingHeader::new("Frame pacing")
                .default_open(true)
                .show(ui, |ui| pacing_section(ui, &mut edited, &pacing, &stats));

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
                    view_height = edited.view_height;
                }
            });
        });

    look.set_if_neq(edited);
    audio.set_if_neq(volumes);
    controller.set_if_neq(feel);
    combat_feel.set_if_neq(juice);
    if view_height != rig.view_height {
        rig.view_height = view_height;
    }
    Ok(())
}

/// Frame limit and vsync, what they do on this display, and a graph of the last 600 frames
/// (the time each one was shown; a flat line on the target is even pacing).
fn pacing_section(ui: &mut egui::Ui, edited: &mut LookSettings, pacing: &Pacing, stats: &FrameStats) {
    let limit_label = |limit: u32| {
        if limit == 0 {
            "Display rate".to_string()
        } else {
            format!("{limit} FPS")
        }
    };
    egui::ComboBox::from_label("Frame limit")
        .selected_text(limit_label(edited.frame_limit))
        .show_ui(ui, |ui| {
            for limit in LIMITS {
                ui.selectable_value(&mut edited.frame_limit, limit, limit_label(limit));
            }
        });
    egui::ComboBox::from_label("Vsync")
        .selected_text(format!("{:?}", edited.vsync))
        .show_ui(ui, |ui| {
            for vsync in Vsync::ALL {
                ui.selectable_value(&mut edited.vsync, vsync, format!("{vsync:?}"));
            }
        });
    ui.label(format!(
        "Display: {:.2} Hz ({})",
        pacing.refresh_hz, pacing.refresh_source
    ));
    ui.label(&pacing.plan.note);
    ui.label(stats.summary());

    let (rect, _) = ui.allocate_exact_size(egui::vec2(ui.available_width(), 64.0), egui::Sense::hover());
    let painter = ui.painter_at(rect);
    painter.rect_filled(rect, 2.0, egui::Color32::from_black_alpha(90));
    let top = (stats.target_ms * 2.5).max(40.0);
    let y = |ms: f32| rect.bottom() - (ms / top).min(1.0) * rect.height();
    if stats.target_ms > 0.0 {
        painter.hline(
            rect.x_range(),
            y(stats.target_ms),
            egui::Stroke::new(1.0_f32, egui::Color32::from_rgb(90, 190, 110)),
        );
    }
    let step = rect.width() / (stats.shown.len().max(2) - 1) as f32;
    let points: Vec<egui::Pos2> = stats
        .shown
        .iter()
        .enumerate()
        .map(|(i, &ms)| egui::pos2(rect.left() + i as f32 * step, y(ms)))
        .collect();
    painter.add(egui::Shape::line(
        points,
        egui::Stroke::new(1.0_f32, egui::Color32::WHITE),
    ));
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
    /// Camera angle in degrees (`--pitch`).
    pitch: Option<f32>,
    zoom: Option<f32>,
    no_post: bool,
    look_panel: bool,
    grid: bool,
    no_vsync: bool,
    /// Scripted stick input: (screen direction, how long to hold it in 1/60 s of game time).
    /// Measured in game time, not frames, so a walk covers the same distance however fast the
    /// frames come.
    walk: Vec<(Vec2, u32)>,
    hair: Option<u32>,
    /// Starting player HP.
    hp: Option<i32>,
    /// Item id of a weapon to start with in hand.
    weapon: Option<String>,
    /// Scripted key presses: (key, frame).
    press: Vec<(KeyCode, u32)>,
    /// Scripted controller actions and mouse clicks.
    pad: Vec<PadStep>,
    elapsed: u32,
    /// Game time since the start, for the scripted walk.
    clock: f32,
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
            pitch: arg_value("--pitch").and_then(|v| v.parse().ok()),
            zoom: arg_value("--zoom").and_then(|v| v.parse().ok()),
            no_post: has_flag("--no-post"),
            look_panel: has_flag("--look-panel"),
            grid: has_flag("--grid"),
            no_vsync: has_flag("--no-vsync"),
            walk: arg_value("--walk").map_or_else(Vec::new, |s| parse_walk(&s)),
            hair: arg_value("--hair").and_then(|v| v.parse().ok()),
            hp: arg_value("--hp").and_then(|v| v.parse().ok()),
            weapon: arg_value("--weapon"),
            press: arg_value("--press").map_or_else(Vec::new, |s| parse_presses(&s)),
            pad: arg_value("--pad").map_or_else(Vec::new, |s| parse_pad(&s)),
            elapsed: 0,
            clock: 0.0,
        })
    }

    /// The scripted stick direction for the current frame, if the script is still running.
    fn scripted_stick(&self) -> Option<Vec2> {
        let ticks = (self.clock * 60.0) as u32;
        let mut end = 0;
        for &(dir, frames) in &self.walk {
            end += frames;
            if ticks < end {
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
    /// The same for the nearest NPC.
    ClickNpc { frame: u32 },
    /// Left-click the floor of a cell (point-and-click movement).
    ClickGround { cell: IVec2, frame: u32 },
    /// Hold the right mouse button from `from` to `to` (frames), moving the mouse by `delta`
    /// px each frame (camera turning / tilting).
    RightDrag { delta: Vec2, from: u32, to: u32 },
    /// Press the left mouse button at the window centre and drag 10 px right and 5 px down per
    /// frame for 10 frames (e.g. to move a part in the sprite editor).
    Drag { frame: u32 },
}

/// Parses `"aim:N@60-200,next@150,prev@180,attack@220,click@300,item@350,clear@400,rdrag:10;0@60-80"`.
fn parse_pad(script: &str) -> Vec<PadStep> {
    script
        .split(',')
        .filter_map(|step| {
            let (name, when) = step.trim().split_once('@')?;
            if let Some(cell) = name.strip_prefix("ground:") {
                let (x, z) = cell.split_once(';')?;
                return Some(PadStep::ClickGround {
                    cell: IVec2::new(x.parse().ok()?, z.parse().ok()?),
                    frame: when.parse().ok()?,
                });
            }
            if let Some(delta) = name.strip_prefix("rdrag:") {
                let (dx, dy) = delta.split_once(';')?;
                let (from, to) = when.split_once('-')?;
                return Some(PadStep::RightDrag {
                    delta: Vec2::new(dx.parse().ok()?, dy.parse().ok()?),
                    from: from.parse().ok()?,
                    to: to.parse().ok()?,
                });
            }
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
                    "npc" => return Some(PadStep::ClickNpc { frame }),
                    "drag" => return Some(PadStep::Drag { frame }),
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
                "F10" => KeyCode::F10,
                "F11" => KeyCode::F11,
                "[" => KeyCode::BracketLeft,
                "]" => KeyCode::BracketRight,
                "H" => KeyCode::KeyH,
                "Q" => KeyCode::KeyQ,
                "E" => KeyCode::KeyE,
                "F" => KeyCode::KeyF,
                "I" => KeyCode::KeyI,
                "J" => KeyCode::KeyJ,
                "L" => KeyCode::KeyL,
                "C" => KeyCode::KeyC,
                "K" => KeyCode::KeyK,
                "N" => KeyCode::KeyN,
                "X" => KeyCode::KeyX,
                "P" => KeyCode::KeyP,
                "INSERT" => KeyCode::Insert,
                "1" => KeyCode::Digit1,
                "2" => KeyCode::Digit2,
                "3" => KeyCode::Digit3,
                "4" => KeyCode::Digit4,
                "5" => KeyCode::Digit5,
                "6" => KeyCode::Digit6,
                "7" => KeyCode::Digit7,
                "8" => KeyCode::Digit8,
                "9" => KeyCode::Digit9,
                "ENTER" => KeyCode::Enter,
                "SPACE" => KeyCode::Space,
                "ESC" => KeyCode::Escape,
                "UP" => KeyCode::ArrowUp,
                "DOWN" => KeyCode::ArrowDown,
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
    mut input_override: ResMut<InputOverride>,
    mut player: Query<(&mut Health, &mut Hairstyle), With<Player>>,
    (asset_server, mut gear): (Res<AssetServer>, Query<(&mut Inventory, &mut Equipment), With<Player>>),
) {
    input_override.scripted_mouse = true;
    if let Some(id) = &capture.weapon {
        let item = asset_server.load(item_path(id));
        for (mut inventory, mut equipment) in &mut gear {
            inventory.stacks.push(ItemStack {
                item: item.clone(),
                qty: 1,
            });
            equipment.weapon = Some(item.clone());
        }
    }
    if let Some(hp) = capture.hp {
        for (mut health, _) in &mut player {
            health.current = hp.clamp(1, health.max);
        }
    }
    if let Some(hair) = capture.hair {
        for (_, mut style) in &mut player {
            style.0 = hair;
        }
    }
    ui.look_panel = capture.look_panel;
    ui.grid_overlay = capture.grid;
    if capture.no_vsync {
        // Uncapped, for measuring raw frame cost.
        look.vsync = Vsync::Off;
        look.frame_limit = 0;
    }
    rig.yaw_goal = capture.yaw_step as f32 * std::f32::consts::FRAC_PI_4;
    rig.yaw = rig.yaw_goal;
    if let Some(pitch) = capture.pitch {
        rig.pitch_goal = pitch.to_radians();
        rig.pitch = rig.pitch_goal;
    }
    // `--zoom` is a camera distance through the original 22° lens; keep that framing.
    if let Some(zoom) = capture.zoom {
        rig.view_height = zoom * 2.0 * 11f32.to_radians().tan();
        rig.target_distance = distance_for(rig.view_height, look.fov_deg);
        rig.distance = rig.target_distance;
    }
    if capture.no_post {
        look.post_enabled = false;
    }
}

/// Feeds the capture's scripted stick, keys, controller actions and clicks into the input state.
#[allow(clippy::too_many_arguments)]
fn scripted_input(
    time: Res<Time>,
    mut capture: ResMut<AutoCapture>,
    mut input_override: ResMut<InputOverride>,
    mut keys: ResMut<ButtonInput<KeyCode>>,
    mut mouse: ResMut<ButtonInput<MouseButton>>,
    mut motion: ResMut<bevy::input::mouse::AccumulatedMouseMotion>,
    mut actions: Query<&mut ActionState<Action>, With<Player>>,
    player: Query<&SimPosition, With<Player>>,
    camera: Single<(&Camera, &GlobalTransform), With<MainCamera>>,
    curve: Res<WorldCurve>,
    mobs: Query<&Transform, (With<Mob>, Without<Dying>)>,
    items: Query<&Transform, With<GroundItem>>,
    npcs: Query<&Transform, With<Npc>>,
    grid: Option<Res<WalkGrid>>,
) {
    capture.elapsed += 1;
    capture.clock += time.delta_secs();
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
            PadStep::ClickGround { cell, frame: at } if at == frame => {
                let (camera, camera_transform) = *camera;
                let floor = grid.as_ref().map_or(0.0, |g| g.cell_height(cell));
                input_override.cursor =
                    curve.to_viewport(camera, camera_transform, cell_center(cell) + Vec3::Y * floor);
                mouse.press(MouseButton::Left);
            }
            PadStep::ClickGround { frame: at, .. } if at + 1 == frame => mouse.release(MouseButton::Left),
            PadStep::ClickGround { frame: at, .. } if at + 3 == frame => input_override.cursor = None,
            PadStep::RightDrag { delta, from, to } if (from..=to).contains(&frame) => {
                if frame == from {
                    mouse.press(MouseButton::Right);
                }
                motion.delta = delta;
            }
            PadStep::RightDrag { to, .. } if to + 1 == frame => mouse.release(MouseButton::Right),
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
                    curve.to_viewport(camera, camera_transform, m.translation + Vec3::Y * 0.4 * SPRITE_SCALE)
                });
                mouse.press(MouseButton::Left);
            }
            PadStep::Click { frame: at } if at + 1 == frame => mouse.release(MouseButton::Left),
            PadStep::Click { frame: at } if at + 3 == frame => input_override.cursor = None,
            PadStep::ClickItem { frame: at } if (at..at + 10).contains(&frame) => {
                let here = player.iter().next().map_or(Vec2::ZERO, |p| p.current);
                let (camera, camera_transform) = *camera;
                let nearest = items.iter().min_by(|a, b| {
                    a.translation
                        .xz()
                        .distance(here)
                        .total_cmp(&b.translation.xz().distance(here))
                });
                input_override.cursor = nearest.and_then(|item| {
                    curve.to_viewport(
                        camera,
                        camera_transform,
                        item.translation + Vec3::Y * 0.3 * SPRITE_SCALE,
                    )
                });
            }
            PadStep::ClickNpc { frame: at } if (at..at + 10).contains(&frame) => {
                let here = player.iter().next().map_or(Vec2::ZERO, |p| p.current);
                let (camera, camera_transform) = *camera;
                let nearest = npcs.iter().min_by(|a, b| {
                    a.translation
                        .xz()
                        .distance(here)
                        .total_cmp(&b.translation.xz().distance(here))
                });
                input_override.cursor = nearest.and_then(|npc| {
                    curve.to_viewport(camera, camera_transform, npc.translation + Vec3::Y * 1.5 * SPRITE_SCALE)
                });
            }
            PadStep::ClickItem { frame: at } | PadStep::ClickNpc { frame: at } if at + 10 == frame => {
                mouse.press(MouseButton::Left)
            }
            PadStep::ClickItem { frame: at } | PadStep::ClickNpc { frame: at } if at + 11 == frame => {
                mouse.release(MouseButton::Left)
            }
            PadStep::ClickItem { frame: at } | PadStep::ClickNpc { frame: at } if at + 13 == frame => {
                input_override.cursor = None
            }
            PadStep::Drag { frame: at } if (at..=at + 10).contains(&frame) => {
                let step = (frame - at) as f32;
                input_override.cursor = Some(Vec2::new(800.0 + 10.0 * step, 450.0 + 5.0 * step));
                if frame == at {
                    mouse.press(MouseButton::Left);
                }
            }
            PadStep::Drag { frame: at } if at + 11 == frame => mouse.release(MouseButton::Left),
            PadStep::Drag { frame: at } if at + 12 == frame => input_override.cursor = None,
            _ => {}
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn auto_capture(
    mut commands: Commands,
    capture: Res<AutoCapture>,
    diagnostics: Res<DiagnosticsStore>,
    player: Query<
        (
            &SimPosition,
            &Facing,
            &Targeting,
            Option<&PlayerOrder>,
            &SpriteAnimation,
        ),
        With<Player>,
    >,
    mobs: Query<(&Name, &SimPosition, &Brain)>,
    names: Query<&Name>,
    entities: Query<()>,
    drawn: Query<&ViewVisibility, With<Mesh3d>>,
    lights: Query<(), Or<(With<PointLight>, With<DirectionalLight>)>>,
    (pacing, stats): (Res<Pacing>, Res<FrameStats>),
) {
    let Some(index) = capture.frames.iter().position(|&f| f == capture.elapsed) else {
        return;
    };
    let last = index + 1 == capture.frames.len();
    let path = if capture.frames.len() > 1 {
        let stem = capture
            .path
            .file_stem()
            .map_or_else(Default::default, |s| s.to_string_lossy().to_string());
        let ext = capture
            .path
            .extension()
            .map_or("png".into(), |e| e.to_string_lossy().to_string());
        capture.path.with_file_name(format!("{stem}-{}.{ext}", capture.elapsed))
    } else {
        capture.path.clone()
    };
    let screenshot = commands
        .spawn(Screenshot::primary_window())
        .observe(save_to_disk(path))
        .id();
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
        info!(
            "Frame pacing ({:.2} Hz display): {} {}",
            pacing.refresh_hz,
            pacing.plan.note,
            stats.summary()
        );
        if has_flag("--profile") {
            let visible = drawn.iter().filter(|v| v.get()).count();
            info!(
                "Scene: {} entities, {} meshes ({visible} visible to the camera), {} lights",
                entities.iter().count(),
                drawn.iter().count(),
                lights.iter().count()
            );
            // GPU time per render pass, most expensive first.
            let mut passes: Vec<(String, f64)> = diagnostics
                .iter()
                .filter(|d| d.path().as_str().ends_with("/elapsed_gpu"))
                .filter_map(|d| Some((d.path().as_str().to_string(), d.average()?)))
                .collect();
            passes.sort_by(|a, b| b.1.total_cmp(&a.1));
            let total: f64 = passes.iter().map(|p| p.1).sum();
            info!("GPU passes: {total:.2} ms in total");
            for (path, ms) in passes {
                info!("  {ms:6.2} ms  {path}");
            }
        }
        for (pos, facing, targeting, order, anim) in &player {
            let attack = match order {
                Some(PlayerOrder::Attack(attack)) => Some(attack),
                _ => None,
            };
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
                attack.map_or("none".to_string(), |o| format!(
                    "{} (in reach: {})",
                    name_of(o.target),
                    o.in_reach
                )),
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
