//! Items: `assets/items/<id>.item.ron`, referenced from drop tables by id. An item with a
//! `weapon` can be equipped (see `equipment`).

use bevy::{
    asset::{io::Reader, AssetLoader, LoadContext},
    ecs::error::BevyError,
    prelude::*,
};
use serde::Deserialize;
use std::path::Path;

use crate::combat::{Weapon, WeaponKind};
use crate::sprite3d::SpriteSheet;

/// An item type.
#[derive(Asset, TypePath, Debug)]
pub struct ItemDef {
    pub name: String,
    /// RO's 24×24 inventory icon, also shown on the ground; drawn unfiltered.
    pub icon: Handle<Image>,
    /// RO weight units (the inventory holds 2000 + 30 × STR).
    pub weight: u32,
    pub description: String,
    /// What it does in hand, if it is a weapon.
    pub weapon: Option<WeaponDef>,
}

/// An item's weapon side: its type and ATK, and the image held while attacking.
#[derive(Debug, Clone)]
pub struct WeaponDef {
    pub kind: WeaponKind,
    pub atk: i32,
    /// The weapon sprite sheet and its row (one weapon variant, female or male images).
    pub sprite: Handle<SpriteSheet>,
    pub row: u32,
    /// A body and head the character takes on while holding it (the bow's archer), if any.
    pub look: Option<Look>,
}

/// A character's body and head sprite sheets.
#[derive(Debug, Clone, PartialEq)]
pub struct Look {
    pub body: Handle<SpriteSheet>,
    pub head: Handle<SpriteSheet>,
}

impl WeaponDef {
    pub fn weapon(&self) -> Weapon {
        Weapon {
            kind: self.kind,
            atk: self.atk,
        }
    }
}

/// Asset path of an item id, e.g. "jellopy" → "items/jellopy.item.ron".
pub fn item_path(id: &str) -> String {
    format!("items/{id}.item.ron")
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ItemDefFile {
    name: String,
    /// Asset path of the icon, from the assets folder.
    icon: String,
    weight: u32,
    #[serde(default)]
    description: String,
    #[serde(default)]
    weapon: Option<WeaponFile>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct WeaponFile {
    kind: WeaponKind,
    atk: i32,
    /// Asset path of the weapon's `.sprite.ron`.
    sprite: String,
    #[serde(default)]
    row: u32,
    #[serde(default)]
    look: Option<LookFile>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct LookFile {
    /// Asset paths of the body and head `.sprite.ron`s.
    body: String,
    head: String,
}

#[derive(Default, TypePath)]
pub struct ItemDefLoader;

impl AssetLoader for ItemDefLoader {
    type Asset = ItemDef;
    type Settings = ();
    type Error = BevyError;

    async fn load(
        &self,
        reader: &mut dyn Reader,
        _settings: &(),
        load_context: &mut LoadContext<'_>,
    ) -> Result<ItemDef, BevyError> {
        let mut bytes = Vec::new();
        reader.read_to_end(&mut bytes).await?;
        let file: ItemDefFile = ron::de::from_bytes(&bytes)?;
        Ok(ItemDef {
            icon: load_context.load(file.icon),
            name: file.name,
            weight: file.weight,
            description: file.description,
            weapon: file.weapon.map(|w| WeaponDef {
                kind: w.kind,
                atk: w.atk,
                sprite: load_context.load(w.sprite),
                row: w.row,
                look: w.look.map(|l| Look {
                    body: load_context.load(l.body),
                    head: load_context.load(l.head),
                }),
            }),
        })
    }

    fn extensions(&self) -> &[&str] {
        &["item.ron"]
    }
}

/// Checks a `.item.ron`, its icon and its weapon sprite (see `crate::validate`).
pub fn validate(_path: &Path, text: &str, assets: &Path) -> Vec<String> {
    let file = match ron::from_str::<ItemDefFile>(text) {
        Ok(file) => file,
        Err(e) => return vec![format!("does not parse: {e}")],
    };
    let mut problems = Vec::new();
    if !assets.join(&file.icon).is_file() {
        problems.push(format!("icon {:?} not found", file.icon));
    }
    if let Some(weapon) = &file.weapon {
        if !assets.join(&weapon.sprite).is_file() {
            problems.push(format!("weapon sprite {:?} not found", weapon.sprite));
        }
        if weapon.kind == WeaponKind::Unarmed {
            problems.push("a weapon can't be of kind Unarmed".into());
        }
        for sheet in weapon.look.iter().flat_map(|l| [&l.body, &l.head]) {
            if !assets.join(sheet).is_file() {
                problems.push(format!("look sprite {sheet:?} not found"));
            }
        }
    }
    problems
}
