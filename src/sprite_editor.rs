//! F9 sprite editor: places the head and the weapon on every body frame, the way RO's `.act`
//! anchors do, because ripped sheets don't carry that data. The player is frozen in the chosen
//! animation, view and frame; nudge the part with the arrow keys, pick its image, and save to the
//! body sheet's `.heads.ron` / `.weapons.ron`.
//!
//! Keys while open: arrows nudge 1 px, `[` / `]` previous / next frame, Tab switches part,
//! F9 closes.

use bevy::prelude::*;
use bevy_egui::{egui, input::EguiWantsInput, EguiContexts, EguiPrimaryContextPass};

use crate::camera::{update_camera_rig, CameraRig};
use crate::debug::ScriptedInputSystems;
use crate::input::InputOverride;
use crate::movement::{Dir8, Facing};
use crate::player::Player;
use crate::sprite3d::{
    AnimationLocked, BodySheet, LayerRole, Part, SpriteAnimation, SpriteLayer, SpriteSheet, Views,
};

pub struct SpriteEditorPlugin;

impl Plugin for SpriteEditorPlugin {
    fn build(&self, app: &mut App) {
        app.init_resource::<SpriteEditor>()
            .add_systems(
                Update,
                (toggle_editor, editor_keys, pose_player)
                    .chain()
                    .after(ScriptedInputSystems)
                    .before(update_camera_rig),
            )
            .add_systems(EguiPrimaryContextPass, editor_panel.run_if(|e: Res<SpriteEditor>| e.open));
    }
}

#[derive(Resource)]
struct SpriteEditor {
    open: bool,
    part: Part,
    anim: String,
    strip: usize,
    frame: usize,
    status: String,
}

impl Default for SpriteEditor {
    fn default() -> Self {
        Self {
            open: false,
            part: Part::Head,
            anim: "attack".into(),
            strip: 0,
            frame: 0,
            status: String::new(),
        }
    }
}

/// Labels for the view strips of each kind of animation.
fn strip_labels(views: Views) -> &'static [&'static str] {
    match views {
        Views::One => &["all"],
        Views::Two => &["front", "back"],
        Views::Five => &["S", "SW", "W", "NW", "N"],
        Views::Eight => &["S", "SW", "W", "NW", "N", "NE", "E", "SE"],
    }
}

/// The direction (relative to the camera) that shows each strip unmirrored.
fn strip_view(views: Views, strip: usize) -> Dir8 {
    match views {
        Views::One => Dir8::S,
        Views::Two => [Dir8::SW, Dir8::NW][strip.min(1)],
        Views::Five => [Dir8::S, Dir8::SW, Dir8::W, Dir8::NW, Dir8::N][strip.min(4)],
        Views::Eight => Dir8::ALL[strip.min(7)],
    }
}

fn layer_role(part: Part) -> LayerRole {
    match part {
        Part::Head => LayerRole::Head,
        Part::Weapon => LayerRole::Weapon,
    }
}

fn toggle_editor(
    mut commands: Commands,
    keys: Res<ButtonInput<KeyCode>>,
    mut editor: ResMut<SpriteEditor>,
    mut input_override: ResMut<InputOverride>,
    player: Single<(Entity, &mut SpriteAnimation), With<Player>>,
) {
    if !keys.just_pressed(KeyCode::F9) {
        return;
    }
    let (entity, mut anim) = player.into_inner();
    editor.open = !editor.open;
    if editor.open {
        commands.entity(entity).insert(AnimationLocked);
    } else {
        commands.entity(entity).remove::<AnimationLocked>();
        anim.restart("idle");
        input_override.stick = None;
    }
}

/// The player's layer drawing a part (its sheet and variant row).
fn part_layer<'a>(part: Part, children: &Children, layers: &'a Query<&SpriteLayer>) -> Option<&'a SpriteLayer> {
    children
        .iter()
        .filter_map(|c| layers.get(c).ok())
        .find(|l| l.role == layer_role(part))
}

/// Arrows nudge the part, `[` / `]` change frame, Tab switches part (unless typing in the panel).
fn editor_keys(
    keys: Res<ButtonInput<KeyCode>>,
    egui_input: Option<Res<EguiWantsInput>>,
    mut editor: ResMut<SpriteEditor>,
    player: Single<&BodySheet, With<Player>>,
    mut sheets: ResMut<Assets<SpriteSheet>>,
) {
    if !editor.open || egui_input.is_some_and(|e| e.wants_any_keyboard_input()) {
        return;
    }
    let Some(mut sheet) = sheets.get_mut(&player.0) else {
        return;
    };
    if keys.just_pressed(KeyCode::Tab) {
        editor.part = Part::ALL[(editor.part as usize + 1) % Part::COUNT];
    }
    let count = sheet.strip(&editor.anim, editor.strip).map_or(1, |s| s.2 as usize);
    if keys.just_pressed(KeyCode::BracketRight) {
        editor.frame = (editor.frame + 1) % count;
    }
    if keys.just_pressed(KeyCode::BracketLeft) {
        editor.frame = (editor.frame + count - 1) % count;
    }
    let nudge = [
        (KeyCode::ArrowLeft, Vec2::new(-1.0, 0.0)),
        (KeyCode::ArrowRight, Vec2::new(1.0, 0.0)),
        (KeyCode::ArrowUp, Vec2::new(0.0, -1.0)),
        (KeyCode::ArrowDown, Vec2::new(0.0, 1.0)),
    ]
    .into_iter()
    .filter(|(key, _)| keys.just_pressed(*key))
    .map(|(_, d)| d)
    .sum::<Vec2>();
    if nudge != Vec2::ZERO {
        let mut key = sheet.attach_key(editor.part, &editor.anim, editor.strip, editor.frame);
        key.x += nudge.x;
        key.y += nudge.y;
        sheet.set_attach_key(editor.part, &editor.anim, editor.strip, editor.frame, key);
    }
}

/// Holds the player in the edited pose, facing so the edited view shows unmirrored.
fn pose_player(
    editor: Res<SpriteEditor>,
    mut input_override: ResMut<InputOverride>,
    sheets: Res<Assets<SpriteSheet>>,
    rig: Single<&CameraRig>,
    player: Single<(&BodySheet, &mut SpriteAnimation, &mut Facing), (With<Player>, With<AnimationLocked>)>,
) {
    if !editor.open {
        return;
    }
    input_override.stick = Some(Vec2::ZERO);
    let (body, mut anim, mut facing) = player.into_inner();
    let Some(views) = sheets.get(&body.0).and_then(|s| s.animation(&editor.anim)).map(|a| a.views) else {
        return;
    };
    if anim.name != editor.anim || anim.frame != editor.frame || anim.speed != 0.0 {
        anim.restart(&editor.anim);
        anim.frame = editor.frame;
        anim.speed = 0.0;
    }
    // view = facing turned by the camera's yaw steps, so facing = view turned back.
    let view = strip_view(views, editor.strip) as i32;
    facing.set_if_neq(Facing(Dir8::ALL[(view - rig.yaw_step).rem_euclid(8) as usize]));
}

fn editor_panel(
    mut contexts: EguiContexts,
    mut editor: ResMut<SpriteEditor>,
    mut sheets: ResMut<Assets<SpriteSheet>>,
    player: Single<(&BodySheet, &Children), With<Player>>,
    layers: Query<&SpriteLayer>,
) -> Result {
    let (body, children) = *player;
    let part = editor.part;
    let part_columns = part_layer(part, children, &layers)
        .and_then(|l| sheets.get(&l.sheet).map(|s| s.column_count(l.row_offset)))
        .unwrap_or(0);
    let Some(sheet) = sheets.get(&body.0) else {
        return Ok(());
    };
    let names = sheet.animation_names();
    let views = sheet.animation(&editor.anim).map_or(Views::One, |a| a.views);
    let strip = sheet.strip(&editor.anim, editor.strip);
    let count = strip.map_or(1, |s| s.2 as usize);
    let mut key = sheet.attach_key(part, &editor.anim, editor.strip, editor.frame);
    let previous =
        (editor.frame > 0).then(|| sheet.attach_key(part, &editor.anim, editor.strip, editor.frame - 1));
    let save_path = sheet.attachment_path(part).to_string();

    let original = key;
    let mut fill_view = false;
    let mut save = false;
    let editor = &mut *editor;
    egui::Window::new("Sprite Editor (F9)")
        .default_pos([12.0, 120.0])
        .default_width(300.0)
        .show(contexts.ctx_mut()?, |ui| {
            ui.horizontal(|ui| {
                ui.label("Part:");
                for p in Part::ALL {
                    ui.selectable_value(&mut editor.part, p, p.label());
                }
            });
            egui::ComboBox::from_label("Animation")
                .selected_text(&editor.anim)
                .show_ui(ui, |ui| {
                    for name in &names {
                        if ui.selectable_label(*name == editor.anim, name).clicked() {
                            editor.anim = name.clone();
                            editor.strip = 0;
                            editor.frame = 0;
                        }
                    }
                });
            ui.horizontal(|ui| {
                ui.label("View:");
                for (i, label) in strip_labels(views).iter().enumerate() {
                    if ui.selectable_label(editor.strip == i, *label).clicked() {
                        editor.strip = i;
                        editor.frame = editor.frame.min(count.saturating_sub(1));
                    }
                }
            });
            ui.horizontal(|ui| {
                if ui.button("◀").clicked() {
                    editor.frame = (editor.frame + count - 1) % count;
                }
                ui.label(format!("Frame {} / {}", editor.frame + 1, count));
                if ui.button("▶").clicked() {
                    editor.frame = (editor.frame + 1) % count;
                }
                if let Some((row, first, _)) = strip {
                    ui.label(format!("(body {}.{})", row, first + editor.frame as u32));
                }
            });
            ui.separator();
            ui.horizontal(|ui| {
                ui.label(format!("{} x", part.label()));
                ui.add(egui::DragValue::new(&mut key.x).speed(0.25).fixed_decimals(1));
                ui.label("y");
                ui.add(egui::DragValue::new(&mut key.y).speed(0.25).fixed_decimals(1));
            });
            // Heads fall back to their own frame; weapons are hidden without an image.
            let none_label = match part {
                Part::Head => "auto",
                Part::Weapon => "none",
            };
            egui::ComboBox::from_label("Image")
                .selected_text(key.frame.map_or(none_label.to_string(), |c| format!("column {c}")))
                .show_ui(ui, |ui| {
                    ui.selectable_value(&mut key.frame, None, none_label);
                    for c in 0..part_columns {
                        ui.selectable_value(&mut key.frame, Some(c), format!("column {c}"));
                    }
                });
            ui.horizontal(|ui| {
                ui.checkbox(&mut key.flip, "Flip");
                ui.checkbox(&mut key.behind, "Behind body");
            });
            ui.horizontal(|ui| {
                if let Some(previous) = previous
                    && ui.button("Copy previous frame").clicked()
                {
                    key = previous;
                }
                if ui.button("Fill whole view").clicked() {
                    fill_view = true;
                }
            });
            ui.separator();
            ui.horizontal(|ui| {
                if ui.button("Save").clicked() {
                    save = true;
                }
                ui.label(&editor.status);
            });
            ui.small("Arrows nudge 1 px · [ ] change frame · Tab switches part · F9 closes");
        });

    let Some(mut sheet) = sheets.get_mut(&body.0) else {
        return Ok(());
    };
    if key != original {
        sheet.set_attach_key(part, &editor.anim, editor.strip, editor.frame, key);
    }
    if fill_view {
        for f in 0..count {
            sheet.set_attach_key(part, &editor.anim, editor.strip, f, key);
        }
    }
    if save {
        let path = std::path::Path::new("assets").join(&save_path);
        editor.status = match ron::ser::to_string_pretty(sheet.attachments(part), ron::ser::PrettyConfig::default())
            .map_err(|e| e.to_string())
            .and_then(|text| std::fs::write(&path, text).map_err(|e| e.to_string()))
        {
            Ok(()) => format!("Saved {}", path.display()),
            Err(e) => format!("Save failed: {e}"),
        };
        info!("{}", editor.status);
    }
    Ok(())
}
