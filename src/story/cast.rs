//! Someone in the story: `assets/story/<id>.cast.ron`. The game takes the name, title and portrait
//! for the dialogue box from it. The rest is for the tools, which place the character in levels
//! and connect it to its conversation.

use std::path::Path;

use bevy::{
    asset::{AssetLoader, LoadContext, io::Reader},
    ecs::error::BevyError,
    prelude::*,
};
use serde::Deserialize;

use super::check::Library;
use crate::npc::marker::NpcRole;

/// The `speaker` who is the player: not a cast file.
pub const PLAYER: &str = "player";

#[derive(Asset, TypePath, Clone, Debug)]
pub struct CastMember {
    pub name: String,
    pub title: Option<String>,
    pub portrait: Option<Handle<Image>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
#[allow(dead_code, reason = "some of it is only for the tools")]
struct CastFile {
    name: String,
    #[serde(default)]
    title: Option<String>,
    /// Asset path of a picture for the dialogue box.
    #[serde(default)]
    portrait: Option<String>,
    /// Asset paths of the body and head `.sprite.ron`s, and the hairstyle, as in a level's `npcs`.
    #[serde(default)]
    sprite: Option<String>,
    #[serde(default)]
    head: Option<String>,
    #[serde(default)]
    hair: u32,
    #[serde(default)]
    role: Option<NpcRole>,
    /// Dialogue id.
    #[serde(default)]
    dialogue: Option<String>,
    /// Writers' notes.
    #[serde(default)]
    notes: String,
}

/// `sprite: "..."` and `sprite: Some("...")` both do.
fn parse(text: &str) -> Result<CastFile, ron::error::SpannedError> {
    ron::Options::default()
        .with_default_extension(ron::extensions::Extensions::IMPLICIT_SOME)
        .from_str(text)
}

pub fn cast_path(id: &str) -> String {
    format!("story/{id}.cast.ron")
}

#[derive(Default, TypePath)]
pub struct CastLoader;

impl AssetLoader for CastLoader {
    type Asset = CastMember;
    type Settings = ();
    type Error = BevyError;

    async fn load(
        &self,
        reader: &mut dyn Reader,
        _settings: &(),
        load_context: &mut LoadContext<'_>,
    ) -> Result<CastMember, BevyError> {
        let mut bytes = Vec::new();
        reader.read_to_end(&mut bytes).await?;
        let file = parse(std::str::from_utf8(&bytes)?)?;
        Ok(CastMember {
            name: file.name,
            title: file.title,
            portrait: file.portrait.map(|picture| load_context.load(picture)),
        })
    }

    fn extensions(&self) -> &[&str] {
        &["cast.ron"]
    }
}

/// Checks a `.cast.ron`: it has a name, and its pictures, sprites and dialogue exist (see
/// `crate::validate`).
pub fn validate(path: &Path, text: &str, assets: &Path) -> Vec<String> {
    let file = match parse(text) {
        Ok(file) => file,
        Err(e) => return vec![format!("does not parse: {e}")],
    };
    let library = Library::new(assets);
    let mut problems = Vec::new();
    if path.file_name().is_some_and(|name| name == "player.cast.ron") {
        problems.push("\"player\" always means the player: give the file another name".into());
    }
    if file.name.trim().is_empty() {
        problems.push("the name is empty".into());
    }
    for (what, path) in [
        ("portrait", &file.portrait),
        ("sprite", &file.sprite),
        ("sprite", &file.head),
    ] {
        problems.extend(path.as_ref().and_then(|path| library.file(what, path)));
    }
    if let Some(id) = &file.dialogue
        && !assets.join(crate::npc::dialogue::dialogue_path(id)).is_file()
    {
        problems.push(format!("dialogue {id:?} not found"));
    }
    problems
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cast_files_are_read_and_checked() {
        let check = |name: &str, text: &str| validate(Path::new(name), text, Path::new("assets")).join("\n");
        let full = r#"(
            name: "Guide", title: Some("Knight"), portrait: None,
            sprite: "sprites/gm_female_body.sprite.ron", head: Some("sprites/female_heads.sprite.ron"), hair: 3,
            role: Some(Talk), dialogue: Some("guide"), notes: "Kind.",
        )"#;
        assert_eq!(check("guide.cast.ron", full), "");
        assert_eq!(check("voice.cast.ron", r#"(name: "A Voice")"#), "");
        let wrong = r#"(name: " ", portrait: Some("ui/portraits/x.png"), sprite: "x.sprite.ron", dialogue: Some("x"))"#;
        let problems = check("player.cast.ron", wrong);
        for expected in [
            "\"player\" always means the player",
            "name is empty",
            "portrait \"ui/portraits/x.png\" not found",
            "sprite \"x.sprite.ron\" not found",
            "dialogue \"x\" not found",
        ] {
            assert!(problems.contains(expected), "missing {expected:?} in:\n{problems}");
        }
        assert!(check("a.cast.ron", r#"(name: "A", role: Some(King))"#).contains("does not parse"));
    }
}
