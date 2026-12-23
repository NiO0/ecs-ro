//! The shared look of the game's windows (basic info, status, skills, hotbar): dark see-through
//! panels with a thin light border, small buttons that light up under the mouse.

use bevy::prelude::*;

use crate::input::BlocksWorldPointer;

pub const PANEL: Color = Color::srgba(0.06, 0.07, 0.1, 0.94);
pub const PANEL_BORDER: Color = Color::srgba(1.0, 1.0, 1.0, 0.18);
pub const BUTTON: Color = Color::srgba(1.0, 1.0, 1.0, 0.1);
pub const BUTTON_HOVER: Color = Color::srgba(1.0, 1.0, 1.0, 0.24);
pub const BUTTON_OFF: Color = Color::srgba(1.0, 1.0, 1.0, 0.03);
pub const TEXT: Color = Color::srgb(0.93, 0.94, 0.97);
pub const TEXT_DIM: Color = Color::srgb(0.6, 0.63, 0.7);
pub const GOLD: Color = Color::srgb(1.0, 0.84, 0.35);

pub fn text(value: impl Into<String>, size: f32, color: Color) -> impl Bundle {
    (Text::new(value), TextFont::from_font_size(size), TextColor(color))
}

/// Windows draw over the labels that follow things in the world (names, HP bars, NPC bubbles,
/// damage numbers), which use the default layer.
pub const WINDOW_LAYER: GlobalZIndex = GlobalZIndex(10);

/// A panel placed at `left`, `top` (px) that the mouse can't click through; `shown` or hidden
/// until opened.
pub fn panel(left: f32, top: f32, width: f32, shown: bool) -> impl Bundle {
    (
        BlocksWorldPointer,
        Node {
            position_type: PositionType::Absolute,
            left: Val::Px(left),
            top: Val::Px(top),
            width: Val::Px(width),
            flex_direction: FlexDirection::Column,
            row_gap: Val::Px(5.0),
            padding: UiRect::all(Val::Px(10.0)),
            border: UiRect::all(Val::Px(1.0)),
            border_radius: BorderRadius::all(Val::Px(6.0)),
            display: if shown { Display::Flex } else { Display::None },
            ..default()
        },
        BackgroundColor(PANEL),
        BorderColor::all(PANEL_BORDER),
        WINDOW_LAYER,
    )
}

/// A window title with its key on the right.
pub fn title_row(parent: &mut ChildSpawnerCommands, title: &str, key: &str) {
    parent
        .spawn(Node {
            justify_content: JustifyContent::SpaceBetween,
            align_items: AlignItems::Baseline,
            margin: UiRect::bottom(Val::Px(4.0)),
            ..default()
        })
        .with_children(|row| {
            row.spawn(text(title, 16.0, Color::WHITE));
            row.spawn(text(key, 12.0, TEXT_DIM));
        });
}

/// A small button with a label.
pub fn button(marker: impl Bundle, label: &str, width: f32) -> impl Bundle {
    (
        marker,
        Button,
        Node {
            width: Val::Px(width),
            height: Val::Px(20.0),
            justify_content: JustifyContent::Center,
            align_items: AlignItems::Center,
            border_radius: BorderRadius::all(Val::Px(3.0)),
            ..default()
        },
        BackgroundColor(BUTTON),
        children![text(label, 12.0, TEXT)],
    )
}

/// A button's colour for its mouse state, dimmed when it can't be used.
pub fn button_color(interaction: Interaction, enabled: bool) -> Color {
    match (enabled, interaction) {
        (false, _) => BUTTON_OFF,
        (true, Interaction::None) => BUTTON,
        (true, _) => BUTTON_HOVER,
    }
}

/// Sets a text only when it changed, so unchanged text isn't laid out again.
pub fn set_text(text: &mut Text, value: String) {
    if text.0 != value {
        text.0 = value;
    }
}

/// Shows a hidden window or hides a shown one.
pub fn toggle(node: &mut Node) {
    node.display = match node.display {
        Display::None => Display::Flex,
        _ => Display::None,
    };
}
