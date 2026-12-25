//! What each class wears: `assets/looks.ron` names a body sheet, and a head sheet for bodies drawn
//! without one, for every class, so a new body needs no code. Saving the file changes everyone's
//! clothes in the running game (`cargo dev`). A weapon with a look of its own (the bow's archer)
//! still wins over the class's (see `equipment`).
//!
//! The hairstyle belongs to the character ([`Hairstyle`]), not to the head it's shown on, so it
//! comes back after wearing a body that has a head of its own.

use std::path::Path;

use bevy::{
    asset::{AssetLoader, LoadContext, io::Reader},
    ecs::error::BevyError,
    platform::collections::HashMap,
    prelude::*,
};
use serde::Deserialize;

use crate::asset_folder::asset_folder;
use crate::equipment::BaseLook;
use crate::loot::{Look, LookFile};
use crate::player::Player;
use crate::progression::Progress;
use crate::progression::tables::Job;

pub struct LooksPlugin;

impl Plugin for LooksPlugin {
    fn build(&self, app: &mut App) {
        app.init_asset::<ClassLooks>()
            .init_asset_loader::<ClassLooksLoader>()
            .init_resource::<Wardrobe>()
            .add_systems(Update, (restock, note_class, dress_for_class).chain());
    }
}

/// The file, from the assets folder.
pub const LOOKS_FILE: &str = "looks.ron";
/// What everyone wears without the file.
const PLAIN_BODY: &str = "sprites/gm_female_body.sprite.ron";
const PLAIN_HEAD: &str = "sprites/female_heads.sprite.ron";

/// The classes' looks.
#[derive(Asset, TypePath, Clone, Debug, PartialEq)]
pub struct ClassLooks {
    /// For the classes the file doesn't name.
    default: Look,
    classes: HashMap<Job, Look>,
}

impl ClassLooks {
    pub fn of(&self, job: Job) -> &Look {
        self.classes.get(&job).unwrap_or(&self.default)
    }
}

/// The looks in use. They're read straight from the disk as the game starts, so the first
/// character is dressed right from the beginning; the asset brings later changes to the file.
#[derive(Resource)]
pub struct Wardrobe {
    looks: ClassLooks,
    file: Option<Handle<ClassLooks>>,
}

impl Wardrobe {
    pub fn of(&self, job: Job) -> &Look {
        self.looks.of(job)
    }
}

impl FromWorld for Wardrobe {
    fn from_world(world: &mut World) -> Self {
        let assets = world.resource::<AssetServer>();
        let path = asset_folder().join(LOOKS_FILE);
        let file = match std::fs::read_to_string(&path).map(|text| parse(&text)) {
            Ok(Ok(file)) => Some(file),
            Ok(Err(e)) => {
                error!("{LOOKS_FILE} does not parse, so every class looks the same: {e}");
                None
            }
            Err(e) => {
                warn!("No {LOOKS_FILE}, so every class looks the same: {e}");
                None
            }
        };
        Self {
            looks: file.unwrap_or_else(LooksFile::plain).load(|sheet| assets.load(sheet)),
            file: path.is_file().then(|| assets.load(LOOKS_FILE)),
        }
    }
}

/// The class whose clothes a character wears.
#[derive(Component, Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Wears(pub Job);

/// A character's hairstyle: the row of the head sheet it picks (starting over past the last one).
#[derive(Component, Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Hairstyle(pub u32);

/// The file changed (or was read for the first time).
fn restock(
    mut events: MessageReader<AssetEvent<ClassLooks>>,
    assets: Res<Assets<ClassLooks>>,
    mut wardrobe: ResMut<Wardrobe>,
) {
    let changed = events
        .read()
        .any(|e| matches!(e, AssetEvent::Added { .. } | AssetEvent::Modified { .. }));
    if changed
        && let Some(looks) = wardrobe.file.as_ref().and_then(|file| assets.get(file))
        && wardrobe.looks != *looks
    {
        info!("{LOOKS_FILE} changed: everyone gets new clothes");
        wardrobe.looks = looks.clone();
    }
}

/// The player wears its own class's clothes. (Party members' classes come from their games: see
/// `net`.)
fn note_class(mut players: Query<(&Progress, &mut Wears), (With<Player>, Changed<Progress>)>) {
    for (progress, mut wears) in &mut players {
        wears.set_if_neq(Wears(progress.job));
    }
}

/// Changing class changes clothes.
fn dress_for_class(wardrobe: Res<Wardrobe>, mut characters: Query<(Ref<Wears>, &mut BaseLook)>) {
    for (wears, mut look) in &mut characters {
        if wardrobe.is_changed() || wears.is_changed() {
            let wanted = wardrobe.of(wears.0);
            if look.0 != *wanted {
                look.0 = wanted.clone();
            }
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct LooksFile {
    default: LookFile,
    /// By class id, e.g. "mage" (see [`Job::key`]).
    #[serde(default)]
    classes: std::collections::BTreeMap<String, LookFile>,
}

fn parse(text: &str) -> Result<LooksFile, ron::error::SpannedError> {
    LookFile::ron().from_str(text)
}

impl LooksFile {
    fn plain() -> Self {
        Self {
            default: LookFile {
                body: PLAIN_BODY.into(),
                head: Some(PLAIN_HEAD.into()),
            },
            classes: default(),
        }
    }

    fn load(self, mut sheet: impl FnMut(String) -> Handle<crate::sprite3d::SpriteSheet>) -> ClassLooks {
        ClassLooks {
            default: self.default.load(&mut sheet),
            classes: (self.classes.into_iter())
                .filter_map(|(key, look)| {
                    let job = Job::from_key(&key);
                    if job.is_none() {
                        warn!("{LOOKS_FILE}: unknown class {key:?}");
                    }
                    Some((job?, look.load(&mut sheet)))
                })
                .collect(),
        }
    }
}

#[derive(Default, TypePath)]
struct ClassLooksLoader;

impl AssetLoader for ClassLooksLoader {
    type Asset = ClassLooks;
    type Settings = ();
    type Error = BevyError;

    async fn load(
        &self,
        reader: &mut dyn Reader,
        _settings: &(),
        load_context: &mut LoadContext<'_>,
    ) -> Result<ClassLooks, BevyError> {
        let mut bytes = Vec::new();
        reader.read_to_end(&mut bytes).await?;
        let file = parse(std::str::from_utf8(&bytes)?)?;
        Ok(file.load(|sheet| load_context.load(sheet)))
    }

    // Found by its type: "looks.ron" has no longer ending than ".ron", which isn't its own.
    fn extensions(&self) -> &[&str] {
        &[]
    }
}

/// Checks `looks.ron`: the classes and the sprites exist (see `crate::validate`).
pub fn validate(_path: &Path, text: &str, assets: &Path) -> Vec<String> {
    let file = match parse(text) {
        Ok(file) => file,
        Err(e) => return vec![format!("does not parse: {e}")],
    };
    let mut problems = Vec::new();
    for key in file.classes.keys() {
        if Job::from_key(key).is_none() {
            problems.push(format!("unknown class {key:?}"));
        }
    }
    let looks = std::iter::once(("default", &file.default)).chain(file.classes.iter().map(|(k, l)| (k.as_str(), l)));
    for (who, look) in looks {
        for sheet in look.sheets() {
            if !assets.join(sheet).is_file() {
                problems.push(format!("{who:?}: sprite {sheet:?} not found"));
            }
        }
    }
    problems
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The paths a file gives a class: (body, head).
    fn paths(file: &LooksFile, job: Job) -> (&str, Option<&str>) {
        let look = file.classes.get(job.key()).unwrap_or(&file.default);
        (&look.body, look.head.as_deref())
    }

    #[test]
    fn a_look_can_do_without_a_head_and_a_class_without_a_look() {
        let file = parse(
            r#"(
                default: (body: "a.sprite.ron", head: Some("h.sprite.ron")),
                classes: {"mage": (body: "b.sprite.ron", head: None), "thief": (body: "c.sprite.ron")},
            )"#,
        )
        .unwrap();
        assert_eq!(paths(&file, Job::Mage), ("b.sprite.ron", None));
        assert_eq!(paths(&file, Job::Thief), ("c.sprite.ron", None));
        assert_eq!(paths(&file, Job::Acolyte), ("a.sprite.ron", Some("h.sprite.ron")));
        let plain = LooksFile::plain();
        assert_eq!(paths(&plain, Job::Mage), (PLAIN_BODY, Some(PLAIN_HEAD)), "no file");
    }

    /// The running game takes in a changed file: `reload` is what the file watcher calls.
    #[test]
    fn saving_the_file_changes_everyones_clothes() {
        let folder = std::env::temp_dir().join(format!("ecs_ro_looks_{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let write = |body: &str| {
            let text = format!(r#"(default: (body: "{body}"), classes: {{"mage": (body: "robe.sprite.ron")}})"#);
            std::fs::write(folder.join(LOOKS_FILE), text).unwrap();
        };
        write("shirt.sprite.ron");
        let mut app = App::new();
        app.add_plugins((
            MinimalPlugins,
            AssetPlugin {
                file_path: folder.to_string_lossy().into_owned(),
                ..default()
            },
        ))
        .init_asset::<crate::sprite3d::SpriteSheet>()
        .add_plugins(LooksPlugin);
        let server = app.world().resource::<AssetServer>().clone();
        app.insert_resource(Wardrobe {
            looks: LooksFile::plain().load(|sheet| server.load(sheet)),
            file: Some(server.load(LOOKS_FILE)),
        });
        let look = app.world().resource::<Wardrobe>().of(Job::Novice).clone();
        let novice = app.world_mut().spawn((Wears(Job::Novice), BaseLook(look.clone()))).id();
        let mage = app.world_mut().spawn((Wears(Job::Mage), BaseLook(look))).id();
        let mut wait_for = |who: Entity, body: &str| {
            for _ in 0..500 {
                app.update();
                let worn = &app.world().get::<BaseLook>(who).unwrap().0;
                if worn.body.path().is_some_and(|p| p.to_string() == body) {
                    assert_eq!(worn.head, None);
                    return;
                }
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
            panic!("nobody wears {body}");
        };
        wait_for(novice, "shirt.sprite.ron");
        wait_for(mage, "robe.sprite.ron");
        write("coat.sprite.ron");
        server.reload(LOOKS_FILE);
        wait_for(novice, "coat.sprite.ron");
        std::fs::remove_dir_all(&folder).ok();
    }

    #[test]
    fn mistakes_are_reported() {
        let text = r#"(default: (body: "sprites/nobody.sprite.ron"), classes: {"monk": (body: "", head: None)})"#;
        let problems = validate(Path::new("looks.ron"), text, Path::new("assets")).join("\n");
        assert!(
            problems.contains("\"default\": sprite \"sprites/nobody.sprite.ron\" not found"),
            "{problems}"
        );
        assert!(problems.contains("unknown class \"monk\""), "{problems}");
    }
}
