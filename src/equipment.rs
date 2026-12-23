//! Equipment: the weapon in hand. Double-click a weapon in the bag (I) to equip it, and the
//! equipped one to put it away. The weapon sets how the character fights (see
//! [`WeaponKind`](crate::combat::WeaponKind)) and the image it holds while attacking. Some
//! weapons also change the character's look: a bow makes it an archer (body and head), whose
//! bow-drawing attack its bow images were drawn for. Party members' weapons show too (see
//! `net`).

use bevy::prelude::*;

use crate::combat::Weapon;
use crate::loot::{Inventory, ItemDef, Look, WeaponDef};
use crate::message_log::LogMessage;
use crate::player::Player;
use crate::progression::Progress;
use crate::sprite3d::{BodySheet, LayerRole, SpriteLayer, SpriteSheet};

pub struct EquipmentPlugin;

impl Plugin for EquipmentPlugin {
    fn build(&self, app: &mut App) {
        app.add_message::<ToggleEquip>()
            .add_systems(Update, (toggle_equip, sync_looks, sync_weapon_layers).chain());
    }
}

/// What a character has equipped.
#[derive(Component, Debug, Default, Clone, PartialEq)]
pub struct Equipment {
    /// A weapon item (one of the bag's items, for the player); none means bare hands.
    pub weapon: Option<Handle<ItemDef>>,
}

impl Equipment {
    /// The equipped weapon's definition, once its item has loaded.
    pub fn weapon_def<'a>(&self, items: &'a Assets<ItemDef>) -> Option<&'a WeaponDef> {
        items.get(self.weapon.as_ref()?)?.weapon.as_ref()
    }

    /// The weapon as combat sees it (none: bare hands).
    pub fn weapon(&self, items: &Assets<ItemDef>) -> Option<Weapon> {
        self.weapon_def(items).map(WeaponDef::weapon)
    }
}

/// A character's own body and head, worn whenever its weapon doesn't bring a look of its own.
#[derive(Component, Debug, Clone)]
pub struct BaseLook(pub Look);

/// Equip an item from the bag, or put it away if it is the one equipped.
#[derive(Message, Clone, Debug)]
pub struct ToggleEquip(pub Handle<ItemDef>);

fn toggle_equip(
    mut requests: MessageReader<ToggleEquip>,
    player: Single<(&mut Equipment, &Inventory, &Progress), With<Player>>,
    items: Res<Assets<ItemDef>>,
    mut log: MessageWriter<LogMessage>,
) {
    let (mut equipment, inventory, progress) = player.into_inner();
    for ToggleEquip(item) in requests.read() {
        let Some(def) = items.get(item) else {
            continue;
        };
        if equipment.weapon.as_ref() == Some(item) {
            equipment.weapon = None;
            log.write(LogMessage::info(format!("You put away the {}.", def.name)));
        } else if def.weapon.is_none() {
            log.write(LogMessage::warn(format!("{} can't be equipped.", def.name)));
        } else if let Some(weapon) = &def.weapon
            && !progress.job.can_use(weapon.kind)
        {
            log.write(LogMessage::warn(format!(
                "A {} can't fight with a {}.",
                progress.job.name(),
                weapon.kind.name().to_lowercase()
            )));
        } else if inventory.stacks.iter().any(|s| s.item == *item) {
            equipment.weapon = Some(item.clone());
            log.write(LogMessage::info(format!("You equip the {}.", def.name)));
        }
    }
}

/// Dresses each character in its weapon's look, or its own: the body and head layers are
/// swapped (new layers, since a layer keeps the material of the sheet it first drew) and the
/// body sheet that times its animations follows. The hairstyle carries over.
#[allow(clippy::type_complexity)]
fn sync_looks(
    mut commands: Commands,
    mut meshes: ResMut<Assets<Mesh>>,
    items: Res<Assets<ItemDef>>,
    sheets: Res<Assets<SpriteSheet>>,
    mut characters: Query<(Entity, &Equipment, &BaseLook, &mut BodySheet, &Children)>,
    layers: Query<(Entity, &SpriteLayer)>,
) {
    for (character, equipment, base, mut body_sheet, children) in &mut characters {
        let wanted = match &equipment.weapon {
            None => &base.0,
            Some(item) => match items.get(item) {
                Some(def) => def.weapon.as_ref().and_then(|w| w.look.as_ref()).unwrap_or(&base.0),
                None => continue, // still loading
            },
        };
        for (role, sheet) in [(LayerRole::Body, &wanted.body), (LayerRole::Head, &wanted.head)] {
            let Some((old, layer)) = children
                .iter()
                .filter_map(|child| layers.get(child).ok())
                .find(|(_, layer)| layer.role == role)
            else {
                continue;
            };
            if layer.sheet == *sheet {
                continue;
            }
            // Wait for the new sheet, to fit the hairstyle into its rows.
            let Some(new_sheet) = sheets.get(sheet) else {
                continue;
            };
            let row_offset = match role {
                LayerRole::Head => layer.row_offset % new_sheet.row_count().max(1),
                _ => 0,
            };
            commands.entity(old).despawn();
            commands.spawn((
                Name::new(if role == LayerRole::Body { "Body" } else { "Head" }),
                SpriteLayer {
                    sheet: sheet.clone(),
                    role,
                    row_offset,
                }
                .bundle(&mut meshes),
                ChildOf(character),
            ));
            if role == LayerRole::Body {
                body_sheet.0 = sheet.clone();
            }
        }
    }
}

/// Keeps each character's weapon layer showing its equipped weapon: added, swapped for a new
/// sheet or row, or removed for bare hands. (A new layer is spawned for a new weapon, since a
/// layer keeps the material of the sheet it first drew.)
fn sync_weapon_layers(
    mut commands: Commands,
    mut meshes: ResMut<Assets<Mesh>>,
    items: Res<Assets<ItemDef>>,
    characters: Query<(Entity, &Equipment, &Children)>,
    layers: Query<(Entity, &SpriteLayer)>,
) {
    for (character, equipment, children) in &characters {
        let current = children
            .iter()
            .filter_map(|child| layers.get(child).ok())
            .find(|(_, layer)| layer.role == LayerRole::Weapon);
        let wanted = match &equipment.weapon {
            None => None,
            Some(item) => match items.get(item) {
                Some(def) => def.weapon.as_ref(),
                None => continue, // still loading: leave things as they are
            },
        };
        let up_to_date = match (current, wanted) {
            (Some((_, layer)), Some(weapon)) => layer.sheet == weapon.sprite && layer.row_offset == weapon.row,
            (None, None) => true,
            _ => false,
        };
        if up_to_date {
            continue;
        }
        if let Some((old, _)) = current {
            commands.entity(old).despawn();
        }
        if let Some(weapon) = wanted {
            commands.spawn((
                Name::new("Weapon"),
                SpriteLayer {
                    sheet: weapon.sprite.clone(),
                    role: LayerRole::Weapon,
                    row_offset: weapon.row,
                }
                .bundle(&mut meshes),
                ChildOf(character),
            ));
        }
    }
}
