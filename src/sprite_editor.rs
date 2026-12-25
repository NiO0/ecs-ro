//! Sprite location editor: places the head (F9) and the weapon (F10) on every body frame, the
//! way RO's `.act` anchors do, because ripped sheets don't carry that data. The player is frozen
//! in the chosen animation, view and frame; drag the part with the mouse or nudge it with the
//! arrow keys, pick its image from the thumbnails, and save to the body sheet's `.heads.ron` /
//! `.weapons.ron`.
//!
//! Keys while open: arrows nudge 1 px (Shift: 5 px), `[` / `]` previous / next frame, Tab
//! switches part, F9 / F10 switch to the head / weapon or close.

use bevy::{prelude::*, window::PrimaryWindow};
use bevy_egui::{EguiContexts, EguiPrimaryContextPass, EguiTextureHandle, egui, input::EguiWantsInput};

use crate::camera::{CameraRig, MainCamera, update_camera_rig};
use crate::debug::ScriptedInputSystems;
use crate::input::InputOverride;
use crate::movement::{Dir8, Facing};
use crate::player::Player;
use crate::sprite3d::{AnimationLocked, BodySheet, LayerRole, Part, SpriteAnimation, SpriteLayer, SpriteSheet, Views};
use crate::targeting::TargetingSystems;

pub struct SpriteEditorPlugin;

impl Plugin for SpriteEditorPlugin {
    fn build(&self, app: &mut App) {
        app.init_resource::<SpriteEditor>()
            .add_systems(
                Update,
                (toggle_editor, editor_keys, drag_part, pose_player)
                    .chain()
                    .after(ScriptedInputSystems)
                    .before(TargetingSystems)
                    .before(update_camera_rig),
            )
            .add_systems(
                EguiPrimaryContextPass,
                editor_panel.run_if(|e: Res<SpriteEditor>| e.open),
            );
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
    /// Cursor position last frame while dragging the part.
    drag_from: Option<Vec2>,
    /// Drag distance (sprite px) not applied yet: the part moves in whole pixels.
    drag_rest: Vec2,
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
            drag_from: None,
            drag_rest: Vec2::ZERO,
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

/// Thumbnails are scaled up by whole numbers to about this size.
const THUMBNAIL_PX: f32 = 52.0;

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
    // F9 edits the head, F10 the weapon; the key of the part being edited closes the editor.
    let Some(part) = [(KeyCode::F9, Part::Head), (KeyCode::F10, Part::Weapon)]
        .into_iter()
        .find(|(key, _)| keys.just_pressed(*key))
        .map(|(_, part)| part)
    else {
        return;
    };
    let (entity, mut anim) = player.into_inner();
    if editor.open && editor.part == part {
        editor.open = false;
        commands.entity(entity).remove::<AnimationLocked>();
        anim.restart("idle");
        input_override.stick = None;
    } else {
        editor.open = true;
        editor.part = part;
        commands.entity(entity).insert(AnimationLocked);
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
    let step = if keys.any_pressed([KeyCode::ShiftLeft, KeyCode::ShiftRight]) {
        5.0
    } else {
        1.0
    };
    let nudge = [
        (KeyCode::ArrowLeft, Vec2::new(-1.0, 0.0)),
        (KeyCode::ArrowRight, Vec2::new(1.0, 0.0)),
        (KeyCode::ArrowUp, Vec2::new(0.0, -1.0)),
        (KeyCode::ArrowDown, Vec2::new(0.0, 1.0)),
    ]
    .into_iter()
    .filter(|(key, _)| keys.just_pressed(*key))
    .map(|(_, d)| d * step)
    .sum::<Vec2>();
    if nudge != Vec2::ZERO {
        move_part(&mut sheet, &editor, nudge);
    }
}

/// Moves the edited part on the edited frame by `px` sprite pixels (y down).
fn move_part(sheet: &mut SpriteSheet, editor: &SpriteEditor, px: Vec2) {
    let mut key = sheet.attach_key(editor.part, &editor.anim, editor.strip, editor.frame);
    key.x += px.x;
    key.y += px.y;
    sheet.set_attach_key(editor.part, &editor.anim, editor.strip, editor.frame, key);
}

/// Dragging with the left mouse button anywhere in the world moves the edited part, in whole
/// sprite pixels. The click is taken from the world, so it never targets or loots.
#[allow(clippy::too_many_arguments)]
fn drag_part(
    mut editor: ResMut<SpriteEditor>,
    mut mouse: ResMut<ButtonInput<MouseButton>>,
    egui_input: Option<Res<EguiWantsInput>>,
    input_override: Res<InputOverride>,
    window: Single<&Window, With<PrimaryWindow>>,
    camera: Single<(&Camera, &GlobalTransform), With<MainCamera>>,
    player: Single<(&BodySheet, &GlobalTransform), With<Player>>,
    mut sheets: ResMut<Assets<SpriteSheet>>,
) {
    if !editor.open {
        editor.drag_from = None;
        return;
    }
    let real_cursor = if input_override.scripted_mouse {
        None
    } else {
        window.cursor_position()
    };
    let cursor = input_override.cursor.or(real_cursor);
    if mouse.just_pressed(MouseButton::Left) && !egui_input.is_some_and(|e| e.wants_any_pointer_input()) {
        mouse.clear_just_pressed(MouseButton::Left);
        editor.drag_from = cursor;
        editor.drag_rest = Vec2::ZERO;
    }
    if !mouse.pressed(MouseButton::Left) {
        editor.drag_from = None;
        return;
    }
    let (Some(from), Some(to)) = (editor.drag_from, cursor) else {
        return;
    };
    editor.drag_from = Some(to);
    let (body, player_transform) = *player;
    let Some(mut sheet) = sheets.get_mut(&body.0) else {
        return;
    };
    // Screen pixels per sprite pixel: one sprite pixel along the camera's right axis, projected.
    let (camera, camera_transform) = *camera;
    let origin = player_transform.translation();
    let one_px = origin + *camera_transform.right() / sheet.pixels_per_unit;
    let (Ok(a), Ok(b)) = (
        camera.world_to_viewport(camera_transform, origin),
        camera.world_to_viewport(camera_transform, one_px),
    ) else {
        return;
    };
    let scale = a.distance(b);
    if scale <= f32::EPSILON {
        return;
    }
    // Screen y points down, like the keys' y.
    editor.drag_rest += (to - from) / scale;
    let whole = editor.drag_rest.trunc();
    if whole != Vec2::ZERO {
        editor.drag_rest -= whole;
        move_part(&mut sheet, &editor, whole);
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
    let Some(views) = sheets
        .get(&body.0)
        .and_then(|s| s.animation(&editor.anim))
        .map(|a| a.views)
    else {
        return;
    };
    if anim.name != editor.anim || anim.frame != editor.frame || anim.speed != 0.0 {
        anim.restart(&editor.anim);
        anim.frame = editor.frame;
        anim.speed = 0.0;
    }
    // view = facing turned by the camera's yaw steps, so facing = view turned back.
    let view = strip_view(views, editor.strip) as i32;
    facing.set_if_neq(Facing(Dir8::ALL[(view - rig.yaw_step()).rem_euclid(8) as usize]));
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
    // The part's images as thumbnails: (column, uv rect, size), shown at a whole-number scale.
    let mut thumbnails = Vec::new();
    let mut texture = None;
    if let Some(layer) = part_layer(part, children, &layers)
        && let Some(part_sheet) = sheets.get(&layer.sheet)
    {
        texture = Some(contexts.add_image(EguiTextureHandle::Strong(part_sheet.image.clone())));
        let size = part_sheet.image_size;
        for col in 0..part_sheet.column_count(layer.row_offset) {
            if let Some(frame) = part_sheet.frame_at(layer.row_offset, col) {
                let (min, max) = (frame.rect.min / size, frame.rect.max / size);
                let px = frame.rect.size();
                let scale = (THUMBNAIL_PX / px.max_element()).floor().max(1.0);
                thumbnails.push((
                    col,
                    egui::Rect::from_min_max(egui::pos2(min.x, min.y), egui::pos2(max.x, max.y)),
                    egui::vec2(px.x, px.y) * scale,
                ));
            }
        }
    }
    let Some(sheet) = sheets.get(&body.0) else {
        return Ok(());
    };
    let names = sheet.animation_names();
    let views = sheet.animation(&editor.anim).map_or(Views::One, |a| a.views);
    let strip = sheet.strip(&editor.anim, editor.strip);
    let count = strip.map_or(1, |s| s.2 as usize);
    let mut key = sheet.attach_key(part, &editor.anim, editor.strip, editor.frame);
    let previous = (editor.frame > 0).then(|| sheet.attach_key(part, &editor.anim, editor.strip, editor.frame - 1));
    let save_path = sheet.attachment_path(part).to_string();

    let original = key;
    let mut fill_view = false;
    let mut save = false;
    let editor = &mut *editor;
    let title = match part {
        Part::Head => "Sprite Editor: Head (F9)",
        Part::Weapon => "Sprite Editor: Weapon (F10)",
    };
    egui::Window::new("Sprite Editor")
        .title_bar(false)
        .default_pos([12.0, 120.0])
        .default_width(320.0)
        .show(contexts.ctx_mut()?, |ui| {
            ui.strong(title);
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
            ui.label("Image:");
            egui::ScrollArea::vertical().max_height(150.0).show(ui, |ui| {
                ui.horizontal_wrapped(|ui| {
                    if ui
                        .add(egui::Button::new(none_label).selected(key.frame.is_none()))
                        .clicked()
                    {
                        key.frame = None;
                    }
                    let Some(texture) = texture else {
                        return;
                    };
                    for &(col, uv, size) in &thumbnails {
                        let image = egui::Image::new(egui::load::SizedTexture::new(texture, size)).uv(uv);
                        let button = ui
                            .add(egui::Button::image(image).selected(key.frame == Some(col)))
                            .on_hover_text(format!("column {col}"));
                        if button.clicked() {
                            key.frame = Some(col);
                        }
                    }
                });
            });
            if part == Part::Weapon && key.frame.is_none() {
                ui.weak("No weapon on this frame: pick an image to show one.");
            }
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
            ui.small("Drag in the world or use the arrows to move (Shift: 5 px) · [ ] change frame");
            ui.small("Tab switches part · F9 head · F10 weapon · same key closes");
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
        let path = crate::asset_folder::asset_folder().join(&save_path);
        // Whole tenths of a pixel, so nudging never leaves float noise like 7.6000004 in the file.
        let mut table = sheet.attachments(part).clone();
        for key in table.values_mut().flatten().flatten() {
            key.x = (key.x * 10.0).round() / 10.0;
            key.y = (key.y * 10.0).round() / 10.0;
        }
        editor.status = match ron::ser::to_string_pretty(&table, ron::ser::PrettyConfig::default())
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
