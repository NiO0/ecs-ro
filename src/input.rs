//! Input actions (PLAN.md §5.1): keyboard, mouse and gamepad all drive the same actions, so
//! gameplay code never looks at raw keys or buttons.
//!
//! It also keeps track of which kind of pad is plugged in ([`PadStyle`]: PlayStation buttons are
//! named Cross, Circle, Square and Triangle, Xbox ones A, B, X and Y) and whether the player last
//! used it or the keyboard and mouse ([`LastInput`]), so prompts show the right buttons.

use bevy::{input::mouse::AccumulatedMouseMotion, prelude::*, ui::RelativeCursorPosition};
use leafwing_input_manager::prelude::*;

pub struct ActionsPlugin;

impl Plugin for ActionsPlugin {
    fn build(&self, app: &mut App) {
        // `--pad-prompts` starts with the pad's prompts showing (scripted captures press actions,
        // not pad buttons).
        let last = if std::env::args().any(|a| a == "--pad-prompts") {
            LastInput::Pad
        } else {
            LastInput::KeyboardMouse
        };
        app.add_plugins(InputManagerPlugin::<Action>::default())
            .init_resource::<InputOverride>()
            .init_resource::<PadStyle>()
            .insert_resource(last)
            .add_systems(
                PreUpdate,
                (detect_pads, track_last_input).after(bevy::input::InputSystems),
            );
    }
}

/// Which buttons the plugged-in pad has (the last one connected).
#[derive(Resource, Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum PadStyle {
    /// No pad, or one we don't recognise: Xbox names, as Bevy uses.
    #[default]
    Xbox,
    PlayStation,
}

impl PadStyle {
    /// The names of the face buttons: bottom, right, left, top.
    pub fn face(self) -> [&'static str; 4] {
        match self {
            PadStyle::PlayStation => ["Cross", "Circle", "Square", "Triangle"],
            PadStyle::Xbox => ["A", "B", "X", "Y"],
        }
    }

    /// Shoulder and trigger names: L1, R1, L2, R2.
    pub fn shoulders(self) -> [&'static str; 4] {
        match self {
            PadStyle::PlayStation => ["L1", "R1", "L2", "R2"],
            PadStyle::Xbox => ["LB", "RB", "LT", "RT"],
        }
    }

    /// The two buttons in the middle: (Create / View, Options / Menu).
    pub fn middle(self) -> [&'static str; 2] {
        match self {
            PadStyle::PlayStation => ["Create", "Options"],
            PadStyle::Xbox => ["View", "Menu"],
        }
    }
}

/// What the player touched last: prompts follow it.
#[derive(Resource, Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum LastInput {
    #[default]
    KeyboardMouse,
    Pad,
}

/// Sony's USB vendor id.
const SONY: u16 = 0x054C;

/// Names a newly connected pad (and logs it, which also tells whether Bevy sees it at all).
fn detect_pads(pads: Query<(&Gamepad, Option<&Name>), Added<Gamepad>>, mut style: ResMut<PadStyle>) {
    for (pad, name) in &pads {
        let vendor = pad.vendor_id();
        info!(
            "Gamepad connected: {} (vendor {:04x?}, product {:04x?})",
            name.map_or("unnamed", |n| n.as_str()),
            vendor,
            pad.product_id()
        );
        style.set_if_neq(if vendor == Some(SONY) {
            PadStyle::PlayStation
        } else {
            PadStyle::Xbox
        });
    }
}

fn track_last_input(
    keys: Res<ButtonInput<KeyCode>>,
    mouse: Res<ButtonInput<MouseButton>>,
    motion: Res<AccumulatedMouseMotion>,
    pads: Query<&Gamepad>,
    mut last: ResMut<LastInput>,
) {
    let pad_used = pads.iter().any(|pad| {
        pad.get_just_pressed().next().is_some() || pad.left_stick().length() > 0.5 || pad.right_stick().length() > 0.5
    });
    if pad_used {
        last.set_if_neq(LastInput::Pad);
    } else if keys.get_just_pressed().next().is_some()
        || mouse.get_just_pressed().next().is_some()
        || motion.delta.length() > 4.0
    {
        last.set_if_neq(LastInput::KeyboardMouse);
    }
}

#[derive(Actionlike, Clone, Copy, Debug, PartialEq, Eq, Hash, Reflect)]
pub enum Action {
    /// 8-way movement; screen-relative (up = away from the camera).
    #[actionlike(DualAxis)]
    Move,
    /// Controller targeting: the right stick aims a 45° cone; the nearest monster in it is targeted.
    #[actionlike(DualAxis)]
    Aim,
    /// Start the attack sequence on the current target.
    Attack,
    /// Cycle to the previous (nearer) monster in the targeting cone.
    TargetPrev,
    /// Cycle to the next (farther) monster in the targeting cone.
    TargetNext,
    ClearTarget,
    CameraLeft,
    CameraRight,
    /// Pad zoom (the mouse wheel zooms too, read directly by the camera).
    ZoomIn,
    ZoomOut,
    /// Talk to a nearby NPC; with nobody near, pick up the nearest item (walking over if needed).
    Interact,
    /// Open or close the inventory window.
    Inventory,
    ToggleAutoLoot,
    /// Open or close the status window (stats and levels).
    Status,
    /// Open or close the skill window.
    SkillList,
    /// Open or close the Monster Notes (see `bestiary`).
    Notes,
    /// Open or close the quest log (see `story`).
    Quests,
    /// Sit down or get up (needs Basic Skill 3).
    Sit,
    /// Use the skill in hotbar slot 1–9.
    Hotkey(u8),
}

impl Action {
    /// Controller (PlayStation names; Xbox in brackets): the left stick moves, the right stick
    /// aims, Cross (A) attacks, L1/R1 cycle targets, Circle (B) clears, Square (X) talks and
    /// loots, Triangle (Y) opens the bag. The D-pad turns (left / right) and zooms (up / down) the
    /// camera. Holding L2 (LT) makes the D-pad and face buttons use hotbar skills 1–8, like a
    /// console MMO's cross hotbar (D-pad up, right, down, left: 1–4; Triangle, Circle, Cross,
    /// Square: 5–8); R2 (RT) + Triangle (Y) uses 9. Options (Menu) opens the skills, Create
    /// (View) the status; with R2 (RT) held they open the Monster Notes and the quest log. Pressing
    /// the left stick sits, the right one toggles auto-loot.
    /// Mouse and keyboard target and loot by clicking; F loots, I opens the inventory, L toggles
    /// auto-loot, C, K, J and N open the status, the skills, the quest log and the Monster Notes,
    /// Insert or X sits, 1–9 use skills.
    pub fn default_input_map() -> InputMap<Self> {
        let digits = [
            KeyCode::Digit1,
            KeyCode::Digit2,
            KeyCode::Digit3,
            KeyCode::Digit4,
            KeyCode::Digit5,
            KeyCode::Digit6,
            KeyCode::Digit7,
            KeyCode::Digit8,
            KeyCode::Digit9,
        ];
        let mut map = InputMap::default();
        for (slot, key) in (1..).zip(digits) {
            map.insert(Action::Hotkey(slot), key);
        }
        let held = GamepadButton::LeftTrigger2;
        let cross_hotbar = [
            GamepadButton::DPadUp,
            GamepadButton::DPadRight,
            GamepadButton::DPadDown,
            GamepadButton::DPadLeft,
            GamepadButton::North,
            GamepadButton::East,
            GamepadButton::South,
            GamepadButton::West,
        ];
        for (slot, button) in (1..).zip(cross_hotbar) {
            // The longer chord wins a clash, so L2 + Cross uses a skill without also attacking.
            map.insert(Action::Hotkey(slot), ButtonlikeChord::new([held, button]));
        }
        map.insert(
            Action::Hotkey(9),
            ButtonlikeChord::new([GamepadButton::RightTrigger2, GamepadButton::North]),
        );
        map.insert(
            Action::Notes,
            ButtonlikeChord::new([GamepadButton::RightTrigger2, GamepadButton::Start]),
        );
        map.insert(
            Action::Quests,
            ButtonlikeChord::new([GamepadButton::RightTrigger2, GamepadButton::Select]),
        );
        map.with_dual_axis(Action::Move, VirtualDPad::wasd())
            .with_dual_axis(Action::Move, VirtualDPad::arrow_keys())
            .with_dual_axis(Action::Move, GamepadStick::LEFT)
            .with_dual_axis(Action::Aim, GamepadStick::RIGHT)
            .with(Action::Attack, GamepadButton::South)
            .with(Action::TargetPrev, GamepadButton::LeftTrigger)
            .with(Action::TargetNext, GamepadButton::RightTrigger)
            .with(Action::ClearTarget, GamepadButton::East)
            .with(Action::ClearTarget, KeyCode::Escape)
            .with(Action::CameraLeft, KeyCode::KeyQ)
            .with(Action::CameraLeft, GamepadButton::DPadLeft)
            .with(Action::CameraRight, KeyCode::KeyE)
            .with(Action::CameraRight, GamepadButton::DPadRight)
            .with(Action::ZoomIn, GamepadButton::DPadUp)
            .with(Action::ZoomOut, GamepadButton::DPadDown)
            .with(Action::Interact, KeyCode::KeyF)
            .with(Action::Interact, GamepadButton::West)
            .with(Action::Inventory, KeyCode::KeyI)
            .with(Action::Inventory, GamepadButton::North)
            .with(Action::ToggleAutoLoot, KeyCode::KeyL)
            .with(Action::ToggleAutoLoot, GamepadButton::RightThumb)
            .with(Action::Status, KeyCode::KeyC)
            .with(Action::Status, GamepadButton::Select)
            .with(Action::SkillList, KeyCode::KeyK)
            .with(Action::Notes, KeyCode::KeyN)
            .with(Action::Quests, KeyCode::KeyJ)
            .with(Action::SkillList, GamepadButton::Start)
            .with(Action::Sit, KeyCode::Insert)
            .with(Action::Sit, KeyCode::KeyX)
            .with(Action::Sit, GamepadButton::LeftThumb)
    }
}

/// Replaces live input when set; used by scripted captures and tests.
#[derive(Resource, Default)]
pub struct InputOverride {
    /// Move stick.
    pub stick: Option<Vec2>,
    /// Mouse cursor position in window coordinates.
    pub cursor: Option<Vec2>,
    /// Ignore the real mouse entirely (scripted runs), so only `cursor` counts.
    pub scripted_mouse: bool,
}

/// A UI panel the mouse can't click through into the world.
#[derive(Component, Default)]
#[require(RelativeCursorPosition)]
pub struct BlocksWorldPointer;

/// Whether the real mouse is over a panel that blocks world clicks (never in scripted runs).
pub fn pointer_over_panel(
    input_override: &InputOverride,
    panels: &Query<&RelativeCursorPosition, With<BlocksWorldPointer>>,
) -> bool {
    !input_override.scripted_mouse && panels.iter().any(|p| p.cursor_over())
}
