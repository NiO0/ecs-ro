//! Input actions (PLAN.md §5.1): keyboard, gamepad stick and D-pad all drive the same actions,
//! so gameplay code never looks at raw keys or buttons.

use bevy::{prelude::*, ui::RelativeCursorPosition};
use leafwing_input_manager::prelude::*;

pub struct ActionsPlugin;

impl Plugin for ActionsPlugin {
    fn build(&self, app: &mut App) {
        app.add_plugins(InputManagerPlugin::<Action>::default())
            .init_resource::<InputOverride>();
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
    /// Pick up the nearest item on the ground (walking over if needed).
    Loot,
    /// Open or close the inventory window.
    Inventory,
    ToggleAutoLoot,
}

impl Action {
    /// Controller: left stick / D-pad move, right stick aims, A attacks, L1/R1 cycle targets,
    /// B clears, L2/R2 rotate the camera, X loots, Y opens the inventory, Select toggles auto-loot.
    /// Mouse and keyboard target and loot by clicking; F loots, I opens the inventory, L toggles
    /// auto-loot.
    pub fn default_input_map() -> InputMap<Self> {
        InputMap::default()
            .with_dual_axis(Action::Move, VirtualDPad::wasd())
            .with_dual_axis(Action::Move, VirtualDPad::arrow_keys())
            .with_dual_axis(Action::Move, VirtualDPad::dpad())
            .with_dual_axis(Action::Move, GamepadStick::LEFT)
            .with_dual_axis(Action::Aim, GamepadStick::RIGHT)
            .with(Action::Attack, GamepadButton::South)
            .with(Action::TargetPrev, GamepadButton::LeftTrigger)
            .with(Action::TargetNext, GamepadButton::RightTrigger)
            .with(Action::ClearTarget, GamepadButton::East)
            .with(Action::ClearTarget, KeyCode::Escape)
            .with(Action::CameraLeft, KeyCode::KeyQ)
            .with(Action::CameraLeft, GamepadButton::LeftTrigger2)
            .with(Action::CameraRight, KeyCode::KeyE)
            .with(Action::CameraRight, GamepadButton::RightTrigger2)
            .with(Action::Loot, KeyCode::KeyF)
            .with(Action::Loot, GamepadButton::West)
            .with(Action::Inventory, KeyCode::KeyI)
            .with(Action::Inventory, GamepadButton::North)
            .with(Action::ToggleAutoLoot, KeyCode::KeyL)
            .with(Action::ToggleAutoLoot, GamepadButton::Select)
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
