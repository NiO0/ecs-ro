//! What story files refer to, for checking them (see `crate::validate`). Each check returns the
//! problem, if there is one.

use std::path::{Path, PathBuf};

use super::cast::{PLAYER, cast_path};
use super::quest;
use crate::loot::item_path;
use crate::progression::tables::Job;

pub struct Library {
    assets: PathBuf,
}

impl Library {
    pub fn new(assets: &Path) -> Self {
        Self { assets: assets.into() }
    }

    /// A file by its asset path.
    pub fn file(&self, what: &str, path: &str) -> Option<String> {
        (!self.assets.join(path).is_file()).then(|| format!("{what} {path:?} not found"))
    }

    fn id(&self, what: &str, id: &str, path: String) -> Option<String> {
        (!self.assets.join(path).is_file()).then(|| format!("{what} {id:?} not found"))
    }

    pub fn item(&self, id: &str) -> Option<String> {
        self.id("item", id, item_path(id))
    }

    pub fn cast(&self, id: &str) -> Option<String> {
        self.id("cast", id, cast_path(id))
    }

    pub fn speaker(&self, id: &str) -> Option<String> {
        if id == PLAYER {
            return None;
        }
        self.id("speaker", id, cast_path(id))
    }

    pub fn job(&self, key: &str) -> Option<String> {
        Job::from_key(key).is_none().then(|| format!("unknown class {key:?}"))
    }

    pub fn quest(&self, id: &str) -> Option<String> {
        self.id("quest", id, quest::quest_path(id))
    }

    pub fn step(&self, id: &str, step: &str) -> Option<String> {
        let Ok(text) = std::fs::read_to_string(self.assets.join(quest::quest_path(id))) else {
            return self.quest(id);
        };
        // A quest that doesn't parse is reported with its own file.
        let quest = quest::parse(&text).ok()?;
        (quest.step(step).is_none()).then(|| format!("quest {id:?} has no step {step:?}"))
    }
}
