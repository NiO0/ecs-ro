//! Loot UI: the inventory window (I / pad Y) with crisp item icons, counts, weight and an
//! auto-loot switch, and the name of the ground item under the mouse. Double-clicking a weapon
//! equips it (or puts it away); the equipped one is marked "E".

use bevy::prelude::*;
use leafwing_input_manager::prelude::*;

use super::{AutoLoot, GroundItem, HoveredItem, Inventory, ItemDef, ItemIcon};
use crate::camera::{MainCamera, update_camera_rig};
use crate::combat::Stats;
use crate::equipment::{Equipment, ToggleEquip};
use crate::input::{Action, BlocksWorldPointer};
use crate::player::Player;
use crate::sprite3d::SpriteQuad;
use crate::world_curve::WorldCurve;

pub struct LootUiPlugin;

impl Plugin for LootUiPlugin {
    fn build(&self, app: &mut App) {
        app.add_systems(Startup, (spawn_inventory_window, spawn_item_label))
            .add_systems(
                Update,
                (
                    toggle_inventory,
                    auto_loot_button,
                    equip_on_double_click,
                    sync_inventory_window,
                    place_item_label.after(update_camera_rig),
                )
                    .chain()
                    .after(super::update_item_hover),
            );
    }
}

const COLUMNS: usize = 6;
const SLOTS: usize = 24;
/// Icons are 24 px, shown at exactly twice their size so they stay sharp.
const ICON_SIZE: f32 = 48.0;
const SLOT_SIZE: f32 = 54.0;
const SLOT_GAP: f32 = 4.0;
const PANEL: Color = Color::srgba(0.06, 0.07, 0.1, 0.88);
const SLOT: Color = Color::srgba(1.0, 1.0, 1.0, 0.06);
const SLOT_HOVER: Color = Color::srgba(1.0, 1.0, 1.0, 0.16);

#[derive(Component)]
struct InventoryWindow;

#[derive(Component)]
struct WeightText;

#[derive(Component)]
struct InventorySlot(usize);

#[derive(Component)]
struct SlotIcon;

#[derive(Component)]
struct SlotCount;

/// The "E" on the equipped item's slot.
#[derive(Component)]
struct SlotEquipped;

/// Two clicks on the same slot within this many seconds are a double-click.
const DOUBLE_CLICK_SECS: f32 = 0.4;

#[derive(Component)]
struct ItemInfo;

#[derive(Component)]
struct AutoLootButton;

/// The name floating over the ground item under the mouse.
#[derive(Component)]
struct ItemLabel;

fn text(value: impl Into<String>, size: f32, color: Color) -> impl Bundle {
    (Text::new(value), TextFont::from_font_size(size), TextColor(color))
}

fn spawn_inventory_window(mut commands: Commands) {
    let grid_width = COLUMNS as f32 * SLOT_SIZE + (COLUMNS - 1) as f32 * SLOT_GAP;
    commands
        .spawn((
            Name::new("Inventory Window"),
            InventoryWindow,
            BlocksWorldPointer,
            Node {
                position_type: PositionType::Absolute,
                right: Val::Px(16.0),
                top: Val::Px(110.0),
                flex_direction: FlexDirection::Column,
                row_gap: Val::Px(8.0),
                padding: UiRect::all(Val::Px(10.0)),
                border: UiRect::all(Val::Px(1.0)),
                border_radius: BorderRadius::all(Val::Px(6.0)),
                display: Display::None,
                ..default()
            },
            BackgroundColor(PANEL),
            BorderColor::all(Color::srgba(1.0, 1.0, 1.0, 0.18)),
            crate::ui_style::WINDOW_LAYER,
        ))
        .with_children(|window| {
            window
                .spawn(Node {
                    width: Val::Px(grid_width),
                    justify_content: JustifyContent::SpaceBetween,
                    align_items: AlignItems::Baseline,
                    ..default()
                })
                .with_children(|header| {
                    header.spawn(text("Inventory", 17.0, Color::WHITE));
                    header.spawn((WeightText, text("", 13.0, Color::srgb(0.75, 0.78, 0.85))));
                });
            window
                .spawn(Node {
                    width: Val::Px(grid_width),
                    flex_wrap: FlexWrap::Wrap,
                    row_gap: Val::Px(SLOT_GAP),
                    column_gap: Val::Px(SLOT_GAP),
                    ..default()
                })
                .with_children(|grid| {
                    for i in 0..SLOTS {
                        grid.spawn((
                            InventorySlot(i),
                            Interaction::default(),
                            Node {
                                width: Val::Px(SLOT_SIZE),
                                height: Val::Px(SLOT_SIZE),
                                justify_content: JustifyContent::Center,
                                align_items: AlignItems::Center,
                                border_radius: BorderRadius::all(Val::Px(4.0)),
                                ..default()
                            },
                            BackgroundColor(SLOT),
                        ))
                        .with_children(|slot| {
                            slot.spawn((
                                SlotIcon,
                                ImageNode::default(),
                                Node {
                                    width: Val::Px(ICON_SIZE),
                                    height: Val::Px(ICON_SIZE),
                                    display: Display::None,
                                    ..default()
                                },
                            ));
                            slot.spawn((
                                SlotEquipped,
                                text("E", 12.0, Color::srgb(1.0, 0.84, 0.35)),
                                TextShadow {
                                    offset: Vec2::splat(1.0),
                                    color: Color::BLACK,
                                },
                                Node {
                                    position_type: PositionType::Absolute,
                                    left: Val::Px(3.0),
                                    top: Val::Px(1.0),
                                    ..default()
                                },
                                Visibility::Hidden,
                            ));
                            slot.spawn((
                                SlotCount,
                                text("", 13.0, Color::WHITE),
                                TextShadow {
                                    offset: Vec2::splat(1.0),
                                    color: Color::BLACK,
                                },
                                Node {
                                    position_type: PositionType::Absolute,
                                    right: Val::Px(3.0),
                                    bottom: Val::Px(1.0),
                                    ..default()
                                },
                            ));
                        });
                    }
                });
            window.spawn((
                ItemInfo,
                text("", 13.0, Color::srgb(0.85, 0.87, 0.92)),
                Node {
                    width: Val::Px(grid_width),
                    min_height: Val::Px(34.0),
                    ..default()
                },
            ));
            window
                .spawn((
                    AutoLootButton,
                    Button,
                    Node {
                        padding: UiRect::axes(Val::Px(10.0), Val::Px(4.0)),
                        align_self: AlignSelf::FlexStart,
                        border_radius: BorderRadius::all(Val::Px(4.0)),
                        ..default()
                    },
                    BackgroundColor(SLOT),
                ))
                .with_child(text("", 13.0, Color::WHITE));
        });
}

fn spawn_item_label(mut commands: Commands) {
    commands.spawn((
        Name::new("Item Label"),
        ItemLabel,
        text("", 14.0, Color::WHITE),
        TextShadow {
            offset: Vec2::splat(1.5),
            color: Color::srgba(0.0, 0.0, 0.0, 0.9),
        },
        TextLayout {
            justify: Justify::Center,
            ..default()
        },
        Node {
            position_type: PositionType::Absolute,
            width: Val::Px(200.0),
            ..default()
        },
        Visibility::Hidden,
    ));
}

fn toggle_inventory(
    player: Single<&ActionState<Action>, With<Player>>,
    mut window: Single<&mut Node, With<InventoryWindow>>,
) {
    if player.just_pressed(&Action::Inventory) {
        window.display = match window.display {
            Display::None => Display::Flex,
            _ => Display::None,
        };
    }
}

fn auto_loot_button(
    buttons: Query<&Interaction, (Changed<Interaction>, With<AutoLootButton>)>,
    mut auto_loot: ResMut<AutoLoot>,
) {
    if buttons.iter().any(|i| *i == Interaction::Pressed) {
        auto_loot.0 = !auto_loot.0;
    }
}

/// Double-clicking an item equips it (if it is a weapon) or puts the equipped one away.
fn equip_on_double_click(
    time: Res<Time>,
    slots: Query<(&Interaction, &InventorySlot), Changed<Interaction>>,
    player: Single<&Inventory, With<Player>>,
    mut last_click: Local<Option<(usize, f32)>>,
    mut equip: MessageWriter<ToggleEquip>,
) {
    let now = time.elapsed_secs();
    for (interaction, slot) in &slots {
        if *interaction != Interaction::Pressed {
            continue;
        }
        let double = last_click.is_some_and(|(previous, at)| previous == slot.0 && now - at <= DOUBLE_CLICK_SECS);
        if double {
            *last_click = None;
            if let Some(stack) = player.stacks.get(slot.0) {
                equip.write(ToggleEquip(stack.item.clone()));
            }
        } else {
            *last_click = Some((slot.0, now));
        }
    }
}

/// Fills the slots from the player's inventory (while the window is open).
#[allow(clippy::type_complexity)]
fn sync_inventory_window(
    window: Single<&Node, With<InventoryWindow>>,
    player: Single<(&Inventory, &Stats, &Equipment), With<Player>>,
    items: Res<Assets<ItemDef>>,
    auto_loot: Res<AutoLoot>,
    mut slots: Query<(&InventorySlot, &Interaction, &mut BackgroundColor, &Children), Without<AutoLootButton>>,
    mut icons: Query<(&mut ImageNode, &mut Node), (With<SlotIcon>, Without<InventoryWindow>)>,
    mut marks: Query<&mut Visibility, With<SlotEquipped>>,
    mut texts: ParamSet<(
        Query<&mut Text, With<SlotCount>>,
        Single<&mut Text, With<WeightText>>,
        Single<&mut Text, With<ItemInfo>>,
        Query<&mut Text>,
    )>,
    button: Single<(&Interaction, &mut BackgroundColor, &Children), With<AutoLootButton>>,
) {
    if window.display == Display::None {
        return;
    }
    let (inventory, stats, equipment) = *player;
    let mut info = String::new();
    for (slot, interaction, mut background, children) in &mut slots {
        let stack = inventory.stacks.get(slot.0);
        let def = stack.and_then(|s| items.get(&s.item));
        let hovered = *interaction != Interaction::None;
        background.set_if_neq(BackgroundColor(if hovered { SLOT_HOVER } else { SLOT }));
        if hovered && let (Some(stack), Some(def)) = (stack, def) {
            info = format!(
                "{} x {}  (weight {} each)\n{}",
                def.name, stack.qty, def.weight, def.description
            );
            if let Some(weapon) = &def.weapon {
                let equipped = equipment.weapon.as_ref() == Some(&stack.item);
                info += &format!(
                    "\n{}, ATK {}. {}",
                    weapon.kind.name(),
                    weapon.atk,
                    if equipped {
                        "Equipped: double-click to put it away."
                    } else {
                        "Double-click to equip."
                    }
                );
            }
        }
        let equipped = stack.is_some_and(|s| equipment.weapon.as_ref() == Some(&s.item));
        for child in children.iter() {
            if let Ok((mut image, mut node)) = icons.get_mut(child) {
                match def {
                    Some(def) => {
                        if image.image != def.icon {
                            image.image = def.icon.clone();
                        }
                        node.display = Display::Flex;
                    }
                    None => node.display = Display::None,
                }
            }
            if let Ok(mut mark) = marks.get_mut(child) {
                mark.set_if_neq(if equipped {
                    Visibility::Inherited
                } else {
                    Visibility::Hidden
                });
            }
            if let Ok(mut count) = texts.p0().get_mut(child) {
                let wanted = stack.filter(|s| s.qty > 1).map_or(String::new(), |s| s.qty.to_string());
                if count.0 != wanted {
                    count.0 = wanted;
                }
            }
        }
    }
    let weight = format!("Weight {} / {}", inventory.weight(&items), inventory.capacity(stats));
    if texts.p1().0 != weight {
        texts.p1().0 = weight;
    }
    if texts.p2().0 != info {
        texts.p2().0 = info;
    }
    let (interaction, mut background, children) = button.into_inner();
    background.set_if_neq(BackgroundColor(if *interaction == Interaction::None {
        SLOT
    } else {
        SLOT_HOVER
    }));
    let label = format!("Auto-loot: {}  (L)", if auto_loot.0 { "on" } else { "off" });
    for child in children.iter() {
        if let Ok(mut text) = texts.p3().get_mut(child)
            && text.0 != label
        {
            text.0 = label.clone();
        }
    }
}

/// Shows the hovered ground item's name just above it.
fn place_item_label(
    hovered: Res<HoveredItem>,
    camera: Single<(&Camera, &GlobalTransform), With<MainCamera>>,
    curve: Res<WorldCurve>,
    ground: Query<(&GroundItem, &Children)>,
    icons: Query<(&SpriteQuad, &GlobalTransform), With<ItemIcon>>,
    items: Res<Assets<ItemDef>>,
    label: Single<(&mut Text, &mut Node, &mut Visibility), With<ItemLabel>>,
) {
    let (mut text, mut node, mut visibility) = label.into_inner();
    let (camera, camera_transform) = *camera;
    let shown = hovered.0.and_then(|entity| {
        let (ground_item, children) = ground.get(entity).ok()?;
        let (quad, transform) = children.iter().find_map(|c| icons.get(c).ok())?;
        let top = transform.translation() + (quad.corners[2] + quad.corners[3]) / 2.0;
        let screen = curve.to_viewport(camera, camera_transform, top)?;
        let name = &items.get(&ground_item.item)?.name;
        Some((screen, format!("{name}: {} ea.", ground_item.qty)))
    });
    match shown {
        Some((screen, name)) => {
            if text.0 != name {
                text.0 = name;
            }
            node.left = Val::Px(screen.x - 100.0);
            node.top = Val::Px(screen.y - 24.0);
            visibility.set_if_neq(Visibility::Inherited);
        }
        None => {
            visibility.set_if_neq(Visibility::Hidden);
        }
    }
}
