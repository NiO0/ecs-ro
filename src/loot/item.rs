//! Items: `assets/items/<id>.item.ron`, referenced from drop tables by id. An item with a
//! `weapon` can be equipped (see `equipment`).

use bevy::{
    asset::{AssetLoader, LoadContext, io::Reader},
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
    /// None for a body drawn in one piece, with a head of its own.
    pub head: Option<Handle<SpriteSheet>>,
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

/// A [`Look`] in a file.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LookFile {
    /// Asset paths of the body and head `.sprite.ron`s.
    pub body: String,
    #[serde(default)]
    pub head: Option<String>,
}

impl LookFile {
    /// Files with looks are read with this: before heads became optional they were written
    /// `head: "..."`, which still means `head: Some("...")`.
    pub fn ron() -> ron::Options {
        ron::Options::default().with_default_extension(ron::extensions::Extensions::IMPLICIT_SOME)
    }

    pub fn load(self, sheet: &mut impl FnMut(String) -> Handle<SpriteSheet>) -> Look {
        Look {
            body: sheet(self.body),
            head: self.head.map(sheet),
        }
    }

    pub fn sheets(&self) -> impl Iterator<Item = &String> {
        std::iter::once(&self.body).chain(&self.head)
    }
}

fn parse(text: &[u8]) -> Result<ItemDefFile, ron::error::SpannedError> {
    LookFile::ron().from_bytes(text)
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
        let file = parse(&bytes)?;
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
                look: w.look.map(|l| l.load(&mut |sheet| load_context.load(sheet))),
            }),
        })
    }

    fn extensions(&self) -> &[&str] {
        &["item.ron"]
    }
}

/// Checks a `.item.ron`, its icon and its weapon sprite (see `crate::validate`).
pub fn validate(_path: &Path, text: &str, assets: &Path) -> Vec<String> {
    let file = match parse(text.as_bytes()) {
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
        for sheet in weapon.look.iter().flat_map(LookFile::sheets) {
            if !assets.join(sheet).is_file() {
                problems.push(format!("look sprite {sheet:?} not found"));
            }
        }
    }
    problems
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_weapons_look_may_have_a_head_or_not() {
        let head = |look: &str| {
            let text = format!(
                r#"(name: "Bow", icon: "b.png", weight: 5, weapon: Some((
                    kind: Bow, atk: 15, sprite: "bows.sprite.ron", look: Some((body: "a.sprite.ron"{look})))))"#
            );
            let file = parse(text.as_bytes()).unwrap();
            file.weapon.unwrap().look.unwrap().head
        };
        let sheet = Some("h.sprite.ron".to_string());
        assert_eq!(head(r#", head: "h.sprite.ron""#), sheet, "as files before had it");
        assert_eq!(head(r#", head: Some("h.sprite.ron")"#), sheet);
        assert_eq!(head(", head: None"), None);
        assert_eq!(head(""), None);
    }
}
