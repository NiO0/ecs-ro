//! Items: `assets/items/<id>.item.ron`, referenced from drop tables by id.

use bevy::{
    asset::{io::Reader, AssetLoader, LoadContext},
    ecs::error::BevyError,
    prelude::*,
};
use serde::Deserialize;

/// An item type.
#[derive(Asset, TypePath, Debug)]
pub struct ItemDef {
    pub name: String,
    /// RO's 24×24 inventory icon, also shown on the ground; drawn unfiltered.
    pub icon: Handle<Image>,
    /// RO weight units (the inventory holds 2000 + 30 × STR).
    pub weight: u32,
    pub description: String,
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
        })
    }

    fn extensions(&self) -> &[&str] {
        &["item.ron"]
    }
}
