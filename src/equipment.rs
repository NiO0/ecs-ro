//! Equipment: the weapon in hand. Double-click a weapon in the bag (I) to equip it, and the
//! equipped one to put it away. The weapon sets how the character fights (see
//! [`WeaponKind`](crate::combat::WeaponKind)) and the image it holds while attacking. Some
//! weapons also change the character's look: a bow makes it an archer (body and head), whose
//! bow-drawing attack its bow images were drawn for. Party members' weapons show too (see
//! `net`).

use bevy::prelude::*;

use crate::combat::Weapon;
use crate::looks::Hairstyle;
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

/// A character's own body and head (its class's: see `looks`), worn whenever its weapon doesn't
/// bring a look of its own.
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
/// body sheet that times its animations follows. A look without a head takes the head layer away;
/// the next one with a head brings it back, in the character's hairstyle.
#[allow(clippy::type_complexity)]
fn sync_looks(
    mut commands: Commands,
    mut meshes: ResMut<Assets<Mesh>>,
    items: Res<Assets<ItemDef>>,
    sheets: Res<Assets<SpriteSheet>>,
    mut characters: Query<(
        Entity,
        &Equipment,
        &BaseLook,
        &Hairstyle,
        &mut BodySheet,
        Option<&Children>,
    )>,
    mut layers: Query<(Entity, &mut SpriteLayer)>,
) {
    for (character, equipment, base, hair, mut body_sheet, children) in &mut characters {
        let wanted = match &equipment.weapon {
            None => &base.0,
            Some(item) => match items.get(item) {
                Some(def) => def.weapon.as_ref().and_then(|w| w.look.as_ref()).unwrap_or(&base.0),
                None => continue, // still loading
            },
        };
        // Both sheets must be there: the body and the head change together, and the hairstyle has
        // to fit into the head's rows.
        if !sheets.contains(&wanted.body) {
            continue;
        }
        let head = match &wanted.head {
            None => None,
            Some(sheet) => match sheets.get(sheet) {
                Some(rows) => Some((sheet, hair.0 % rows.row_count().max(1))),
                None => continue,
            },
        };
        for (role, wanted) in [(LayerRole::Body, Some((&wanted.body, 0))), (LayerRole::Head, head)] {
            let current = children
                .into_iter()
                .flatten()
                .find(|child| layers.get(**child).is_ok_and(|(_, layer)| layer.role == role));
            if let Some((old, mut layer)) = current.and_then(|child| layers.get_mut(*child).ok()) {
                if let Some((sheet, row)) = wanted
                    && layer.sheet == *sheet
                {
                    if layer.row_offset != row {
                        layer.row_offset = row;
                    }
                    continue;
                }
                commands.entity(old).despawn();
            }
            let Some((sheet, row_offset)) = wanted else {
                continue;
            };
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sprite3d::SpriteSheetLoader;

    const HEADS: &str = "sprites/female_heads.sprite.ron";

    /// Updates until the character wears `body`; the rows of its head layers.
    fn heads_with(app: &mut App, character: Entity, body: &str) -> Vec<u32> {
        for _ in 0..500 {
            app.update();
            let sheet = &app.world().get::<BodySheet>(character).unwrap().0;
            if sheet.path().is_some_and(|p| p.to_string() == body) {
                let mut layers = app.world_mut().query::<(&SpriteLayer, &ChildOf)>();
                let layers = layers.iter(app.world()).filter(|(_, of)| of.parent() == character);
                let (heads, bodies): (Vec<_>, Vec<_>) =
                    (layers.map(|(layer, _)| layer)).partition(|layer| layer.role == LayerRole::Head);
                assert_eq!(bodies.len(), 1);
                return heads.iter().map(|head| head.row_offset).collect();
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        panic!("never wore {body}");
    }

    #[test]
    fn the_hairstyle_outlasts_a_look_without_a_head() {
        let mut app = App::new();
        app.add_plugins((MinimalPlugins, AssetPlugin::default()))
            .init_asset::<Image>()
            .init_asset::<Mesh>()
            .init_asset::<ItemDef>()
            .init_asset::<SpriteSheet>()
            .init_asset_loader::<SpriteSheetLoader>()
            .add_systems(Update, sync_looks);
        let server = app.world().resource::<AssetServer>().clone();
        let look = |body: &str, head: Option<&str>| {
            BaseLook(Look {
                body: server.load(body.to_string()),
                head: head.map(|head| server.load(head.to_string())),
            })
        };
        let novice = "sprites/gm_female_body.sprite.ron";
        let guard = "sprites/guard.sprite.ron";
        let character = app
            .world_mut()
            .spawn((
                Equipment::default(),
                look(novice, Some(HEADS)),
                Hairstyle(7),
                BodySheet(Handle::default()),
            ))
            .id();
        assert_eq!(heads_with(&mut app, character, novice), [7]);
        app.world_mut().entity_mut(character).insert(look(guard, None));
        assert_eq!(heads_with(&mut app, character, guard), [0; 0], "in one piece");
        app.world_mut().entity_mut(character).insert(look(novice, Some(HEADS)));
        assert_eq!(heads_with(&mut app, character, novice), [7], "the same hair as before");
        // Another hairstyle shows at once; past the last one they start over.
        let rows = {
            let sheets = app.world().resource::<Assets<SpriteSheet>>();
            sheets.get(&server.get_handle(HEADS).unwrap()).unwrap().row_count()
        };
        app.world_mut().entity_mut(character).insert(Hairstyle(rows + 2));
        assert_eq!(heads_with(&mut app, character, novice), [2]);
    }
}
