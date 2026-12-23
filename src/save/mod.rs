//! Saving: the player's character (`characters/<name>.ron`) and the settings (`settings.ron`), in
//! `ecs_ro` in the user's application data (Windows: `%APPDATA%\ecs_ro`). They're read when the
//! game starts and written every few seconds if something changed, on a level-up and when the
//! game closes.
//!
//! - `--character <name>`: play another character (a new name makes a new one). Two copies of the
//!   game can't play the same one: the second says so and saves nothing.
//! - `--save-dir <folder>`: keep the files somewhere else.
//! - `--no-save`: start fresh and write nothing.
//!
//! Runs that set up a test (`--screenshot` and the [`DEV_FLAGS`]) neither read nor write anything
//! unless they name a `--save-dir`, so they always start the same and never touch the player's own
//! character.
//!
//! In a friend's world the character is saved as usual, but its place stays the last one in the
//! player's own world. The files' formats are in [`character`] and [`settings`], how they're kept
//! safe in [`store`].

mod character;
mod settings;
mod store;

use std::fs::File;
use std::path::{Path, PathBuf};
use std::time::Duration;

use bevy::asset::io::file::FileAssetReader;
use bevy::prelude::*;
use bevy::time::common_conditions::on_real_timer;
use bevy::window::ExitSystems;
use serde::Serialize;

use crate::args;
use crate::level::walk_grid::WalkGrid;
use crate::level::{CurrentLevel, GoToLevel, ResumeAt};
use crate::message_log::LogMessage;
use crate::movement::SimPosition;
use crate::net::{NetRole, game_file, hair_of};
use crate::player::Player;
use crate::progression::{DEV_FLAGS, LeveledUp};
use crate::sprite3d::{LayerRole, SpriteLayer};
use character::{Character, CharacterFile, Habits, LeftOut, Place};
use settings::{Current, Settings, SettingsFile};
use store::{Found, Problem, Writer};

/// Reads the files and puts the settings in place. Added before the plugins that own them: those
/// leave a resource that's already there alone, and command-line flags then win over the file.
pub struct SavePlugin;

/// The player becomes the saved character here (`PostStartup`); flags that change the character
/// come after.
#[derive(SystemSet, Debug, Clone, PartialEq, Eq, Hash)]
pub struct RestoreCharacter;

/// How often changes are written.
const SAVE_EVERY: Duration = Duration::from_secs(10);

impl Plugin for SavePlugin {
    fn build(&self, app: &mut App) {
        let set_up = args::has("--screenshot") || DEV_FLAGS.iter().any(|flag| args::has(flag));
        if args::has("--no-save") || (set_up && !args::has("--save-dir")) {
            info!("Starting fresh; this run won't be saved");
            return;
        }
        let save = Save::open(&store::folder(), args::value("--character").as_deref());
        let Settings {
            audio,
            controller,
            look,
            coop,
        } = save.settings_read.settings();
        app.insert_resource(audio)
            .insert_resource(controller)
            .insert_resource(look)
            .insert_resource(coop);
        if let Some(place) = save.place()
            && game_has(&place.level, "levels/", ".level.ron")
        {
            app.insert_resource(ResumeAt(GoToLevel {
                path: place.level,
                spawn: place.cell.map(IVec2::from),
            }));
        }
        let now_and_then = || {
            on_real_timer(SAVE_EVERY)
                .or_else(on_message::<LeveledUp>)
                .or_else(on_message::<AppExit>)
        };
        app.insert_resource(save)
            .add_systems(
                PostStartup,
                (restore_character, tell_news).chain().in_set(RestoreCharacter),
            )
            .add_systems(First, note_start.run_if(run_once))
            .add_systems(
                Last,
                (
                    notice_trouble,
                    keep_character.run_if(now_and_then()),
                    keep_settings.run_if(now_and_then()),
                    finish.run_if(on_message::<AppExit>),
                )
                    .chain()
                    // Closing the window ends the game there: this is its last frame.
                    .after(ExitSystems),
            );
    }
}

/// Whether the game has this file of its own. A save can name one that was since renamed or
/// removed.
fn game_has(path: &str, folder: &str, ending: &str) -> bool {
    game_file(path, folder, ending) && FileAssetReader::new("assets").root_path().join(path).is_file()
}

/// A save file this copy of the game may write.
struct Kept<T> {
    path: PathBuf,
    /// Held so that no other copy writes it.
    _claim: File,
    /// What the file holds now, if it's there and whole.
    written: Option<T>,
}

impl<T: Serialize + PartialEq> Kept<T> {
    fn keep(&mut self, now: T, writer: &Writer) {
        if self.written.as_ref() == Some(&now) {
            return;
        }
        match store::to_text(&now) {
            Ok(text) => {
                writer.write(&self.path, text);
                self.written = Some(now);
            }
            Err(e) => error!("Cannot save {}: {e}", self.path.display()),
        }
    }
}

#[derive(Resource)]
struct Save {
    writer: Writer,
    /// None: this run's character isn't saved (the news says why).
    character: Option<Kept<CharacterFile>>,
    character_read: Option<CharacterFile>,
    left_out: LeftOut,
    settings: Option<Kept<SettingsFile>>,
    settings_read: SettingsFile,
    /// The settings the game started with, flags included.
    settings_at_start: Settings,
    /// What to tell the player about the files.
    news: Vec<String>,
    /// The player knows that writing fails.
    told_of_trouble: bool,
}

impl Save {
    fn open(folder: &Path, character: Option<&str>) -> Self {
        let mut save = Self {
            writer: Writer::default(),
            character: None,
            character_read: None,
            left_out: LeftOut::default(),
            settings: None,
            settings_read: SettingsFile::default(),
            settings_at_start: Settings::default(),
            news: Vec::new(),
            told_of_trouble: false,
        };
        info!("Saves are in {}", folder.display());

        let name = character.unwrap_or("player");
        if name.is_empty()
            || !name
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
        {
            save.news.push(
                "Your character won't be saved this time: --character takes a name of letters, digits, - and _.".into(),
            );
        } else {
            let path = folder.join("characters").join(format!("{}.ron", name.to_lowercase()));
            match store::claim(&path) {
                Ok(claim) => {
                    (save.character, save.character_read) =
                        save.read_claimed(path, claim, "character", character::parse);
                }
                Err(why) => save.news.push(format!(
                    "Your character won't be saved this time: {why}. (--character <name> plays another one.)"
                )),
            }
        }

        let path = folder.join("settings.ron");
        let read = match store::claim(&path) {
            Ok(claim) => {
                let (kept, read) = save.read_claimed(path, claim, "settings", settings::parse);
                save.settings = kept;
                read
            }
            // Another copy looks after the file; its settings do for this one too.
            Err(why) => {
                info!("Changed settings won't be saved: {why}");
                store::peek(&path, settings::parse)
            }
        };
        save.settings_read = read.unwrap_or_default();
        save
    }

    /// Reads a claimed file. The first part is none if it mustn't be written.
    fn read_claimed<T: Clone>(
        &mut self,
        path: PathBuf,
        claim: File,
        what: &str,
        parse: impl Fn(&str) -> Result<T, Problem>,
    ) -> (Option<Kept<T>>, Option<T>) {
        let (written, read) = match store::read(&path, parse) {
            Found::Nothing => (None, None),
            Found::Good(value) => (Some(value.clone()), Some(value)),
            Found::Backup(value) => {
                self.news.push(format!(
                    "Your {what} file was damaged: this is how it was before your last game."
                ));
                (None, Some(value))
            }
            Found::Lost => {
                self.news.push(format!(
                    "Your {what} file was damaged and had no backup: starting afresh."
                ));
                (None, None)
            }
            Found::Untouchable(why) => {
                self.news.push(format!(
                    "Your {what} file is left as it is and won't be saved to: {why}."
                ));
                return (None, None);
            }
        };
        let kept = Kept {
            path,
            _claim: claim,
            written,
        };
        (Some(kept), read)
    }

    /// The character's last known place in the player's own world.
    fn place(&self) -> Option<Place> {
        let written = self.character.as_ref().and_then(|kept| kept.written.as_ref());
        written.or(self.character_read.as_ref())?.place.clone()
    }
}

fn restore_character(
    mut save: ResMut<Save>,
    player: Single<(Character, &Children), With<Player>>,
    mut habits: Habits,
    mut layers: Query<&mut SpriteLayer>,
    assets: Res<AssetServer>,
) {
    let Some(file) = save.character_read.clone() else {
        return;
    };
    let (mut who, children) = player.into_inner();
    save.left_out = file.put_on(&mut who, &mut habits, &assets);
    for child in children {
        if let Ok(mut layer) = layers.get_mut(*child)
            && layer.role == LayerRole::Head
        {
            layer.row_offset = file.hair;
        }
    }
    info!("Welcome back, {} (base level {})", file.name, file.stats.level);
}

fn tell_news(mut save: ResMut<Save>, mut log: MessageWriter<LogMessage>) {
    log.write_batch(save.news.drain(..).map(LogMessage::warn));
}

fn note_start(mut save: ResMut<Save>, current: Current) {
    save.settings_at_start = current.get();
}

/// Tells the player, once, that saving fails, and has everything written again next time.
fn notice_trouble(mut save: ResMut<Save>, mut log: MessageWriter<LogMessage>) {
    let Some(why) = save.writer.take_trouble() else {
        return;
    };
    let save = &mut *save;
    if let Some(kept) = &mut save.character {
        kept.written = None;
    }
    if let Some(kept) = &mut save.settings {
        kept.written = None;
    }
    if !save.told_of_trouble {
        save.told_of_trouble = true;
        log.write(LogMessage::warn(format!("Your game can't be saved: {why}")));
    }
}

fn keep_character(
    mut save: ResMut<Save>,
    player: Single<(Character, &SimPosition, &Children), With<Player>>,
    habits: Habits,
    layers: Query<&SpriteLayer>,
    level: Res<CurrentLevel>,
    role: Res<NetRole>,
) {
    let (who, position, children) = player.into_inner();
    let place = match level.path() {
        Some(path) if *role != NetRole::Guest && !level.switching() => Some(Place {
            level: path,
            // Someone who has fallen gets up at the spawn point.
            cell: who.alive().then(|| WalkGrid::cell_at(position.current).into()),
        }),
        _ => save.place(),
    };
    let save = &mut *save;
    if let Some(kept) = &mut save.character {
        let now = CharacterFile::of(&who, &habits, hair_of(children, &layers), place, &save.left_out);
        kept.keep(now, &save.writer);
    }
}

fn keep_settings(mut save: ResMut<Save>, current: Current) {
    let save = &mut *save;
    if let Some(kept) = &mut save.settings {
        let now = save.settings_read.updated(&save.settings_at_start, &current.get());
        // No file until there's something to put in it.
        if kept.written.is_some() || now != SettingsFile::default() {
            kept.keep(now, &save.writer);
        }
    }
}

/// The game is closing: wait until everything is on the disk.
fn finish(mut save: ResMut<Save>) {
    save.writer.finish();
    match save.writer.take_trouble() {
        Some(why) => error!("The last save failed: {why}"),
        None if save.character.is_some() => info!("Saved"),
        None => info!("Closed without saving a character"),
    }
}
