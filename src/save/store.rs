//! Save files on disk. Three rules keep them safe:
//!
//! - A file is written next to the old one first and then takes its place, so a crash or a power
//!   cut leaves either the old file or the new one, never half of one.
//! - Reading a good file copies it to `<name>.backup.ron`: the game as it was when this session
//!   began.
//! - A file that can't be understood is never written over. A damaged one is renamed and the
//!   backup takes its place; one from a newer version of the game is left alone.
//!
//! Writing happens on a thread of its own ([`Writer`]), so a slow disk doesn't hold up a frame.

use std::fs::{self, File, TryLockError};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{Sender, channel};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{SystemTime, UNIX_EPOCH};

use bevy::prelude::*;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

use crate::args;

/// Where saves go: `--save-dir <folder>`, or `ecs_ro` in the user's own application data.
pub fn folder() -> PathBuf {
    if let Some(folder) = args::value("--save-dir") {
        return folder.into();
    }
    let var = |name| std::env::var_os(name).filter(|v| !v.is_empty()).map(PathBuf::from);
    let data = if cfg!(windows) {
        var("APPDATA")
    } else {
        var("XDG_DATA_HOME").or_else(|| Some(var("HOME")?.join(".local/share")))
    };
    data.map_or_else(|| "saves".into(), |data| data.join("ecs_ro"))
}

/// Why a file's text couldn't be used.
#[derive(Debug, PartialEq)]
pub enum Problem {
    /// Whole, but not for this version of the game (why).
    NotOurs(String),
    Damaged(String),
}

/// Reads a file's text as a `T`, if its version is one this game knows (up to `newest`). Fields
/// added since the file was written take their defaults.
pub fn parse<T: DeserializeOwned>(text: &str, newest: u32) -> Result<T, Problem> {
    #[derive(Deserialize)]
    struct Header {
        version: u32,
    }
    let damaged = |e: ron::error::SpannedError| Problem::Damaged(e.to_string());
    let header: Header = ron::from_str(text).map_err(damaged)?;
    if header.version > newest {
        return Err(Problem::NotOurs(format!(
            "it's from a newer version of the game (save version {}, this game knows up to {newest})",
            header.version
        )));
    }
    ron::from_str(text).map_err(damaged)
}

pub fn to_text<T: Serialize>(value: &T) -> Result<String, ron::Error> {
    ron::ser::to_string_pretty(value, ron::ser::PrettyConfig::default())
}

/// What reading a save file came to.
#[derive(Debug, PartialEq)]
pub enum Found<T> {
    /// There is no file yet.
    Nothing,
    Good(T),
    /// The file was damaged and has been renamed; this is its backup.
    Backup(T),
    /// The file was damaged and has been renamed, and there's no good backup.
    Lost,
    /// The file must be left alone, and why.
    Untouchable(String),
}

pub fn read<T>(path: &Path, parse: impl Fn(&str) -> Result<T, Problem>) -> Found<T> {
    let text = match fs::read(path) {
        Ok(bytes) => String::from_utf8_lossy(&bytes).into_owned(),
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Found::Nothing,
        Err(e) => return Found::Untouchable(format!("it can't be read ({e})")),
    };
    let backup = path.with_extension("backup.ron");
    match parse(&text) {
        Ok(value) => {
            if let Err(e) = fs::copy(path, &backup) {
                warn!("No backup of {}: {e}", path.display());
            }
            Found::Good(value)
        }
        Err(Problem::NotOurs(why)) => Found::Untouchable(why),
        Err(Problem::Damaged(why)) => {
            let seconds = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_secs();
            let aside = path.with_extension(format!("damaged-{seconds}.ron"));
            error!("{} is damaged: {why}", path.display());
            if let Err(e) = fs::rename(path, &aside) {
                return Found::Untouchable(format!("it's damaged and can't be moved aside ({e})"));
            }
            warn!("Kept the damaged file as {}", aside.display());
            match fs::read_to_string(&backup).ok().and_then(|text| parse(&text).ok()) {
                Some(value) => Found::Backup(value),
                None => Found::Lost,
            }
        }
    }
}

/// Reads a file another copy of the game looks after, changing nothing on the disk.
pub fn peek<T>(path: &Path, parse: impl Fn(&str) -> Result<T, Problem>) -> Option<T> {
    parse(&fs::read_to_string(path).ok()?).ok()
}

/// Writes a whole file, or leaves the old one as it was.
pub fn write(path: &Path, text: &str) -> io::Result<()> {
    if let Some(folder) = path.parent() {
        fs::create_dir_all(folder)?;
    }
    let fresh = path.with_extension("new");
    let mut file = File::create(&fresh)?;
    file.write_all(text.as_bytes())?;
    // On the disk for certain before it takes the old file's place.
    file.sync_all()?;
    drop(file);
    fs::rename(&fresh, path)
}

/// Claims a character for this copy of the game while the returned file is held, or says why it
/// can't be had.
pub fn claim(path: &Path) -> Result<File, String> {
    let lock = path.with_extension("lock");
    let file = path
        .parent()
        .map_or(Ok(()), fs::create_dir_all)
        .and_then(|()| File::create(&lock))
        .map_err(|e| format!("its folder can't be used ({e})"))?;
    match file.try_lock() {
        Err(TryLockError::WouldBlock) => Err("another copy of the game is using it".into()),
        // Some file systems can't lock: play on without.
        _ => Ok(file),
    }
}

/// Writes files in the background, in the order they're given.
pub struct Writer {
    jobs: Option<Sender<(PathBuf, String)>>,
    thread: Option<JoinHandle<()>>,
    /// The latest failure, until someone asks.
    trouble: Arc<Mutex<Option<String>>>,
}

impl Default for Writer {
    fn default() -> Self {
        let (jobs, todo) = channel::<(PathBuf, String)>();
        let trouble = Arc::new(Mutex::new(None));
        let report = trouble.clone();
        let thread = std::thread::spawn(move || {
            for (path, text) in todo {
                if let Err(e) = write(&path, &text) {
                    error!("Cannot save {}: {e}", path.display());
                    if let Ok(mut trouble) = report.lock() {
                        *trouble = Some(e.to_string());
                    }
                }
            }
        });
        Self {
            jobs: Some(jobs),
            thread: Some(thread),
            trouble,
        }
    }
}

impl Writer {
    pub fn write(&self, path: &Path, text: String) {
        if let Some(jobs) = &self.jobs {
            let _ = jobs.send((path.to_path_buf(), text));
        }
    }

    /// Why the last write failed, if one has since the last time this was asked.
    pub fn take_trouble(&self) -> Option<String> {
        self.trouble.lock().ok()?.take()
    }

    /// Waits until everything is on the disk; nothing can be written after.
    pub fn finish(&mut self) {
        self.jobs = None;
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

impl Drop for Writer {
    fn drop(&mut self) {
        self.finish();
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;

    /// An empty folder for one test, gone when dropped.
    pub struct TestFolder(pub PathBuf);

    impl TestFolder {
        pub fn new(name: &str) -> Self {
            let folder = std::env::temp_dir().join(format!("ecs_ro-test-{name}-{}", std::process::id()));
            let _ = fs::remove_dir_all(&folder);
            fs::create_dir_all(&folder).unwrap();
            Self(folder)
        }
    }

    impl Drop for TestFolder {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[derive(Serialize, Deserialize, Debug, PartialEq, Default)]
    #[serde(default)]
    struct Sample {
        version: u32,
        coins: u32,
    }

    fn sample(coins: u32) -> Sample {
        Sample { version: 1, coins }
    }

    fn read_sample(path: &Path) -> Found<Sample> {
        read(path, |text| parse(text, 1))
    }

    fn names(folder: &TestFolder) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(&folder.0)
            .unwrap()
            .map(|f| f.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }

    #[test]
    fn a_file_comes_back_as_it_was_written() {
        let folder = TestFolder::new("round-trip");
        // The folder inside doesn't exist yet.
        let path = folder.0.join("characters").join("player.ron");
        assert_eq!(read_sample(&path), Found::Nothing);
        let mut writer = Writer::default();
        for coins in [1, 2, 3] {
            writer.write(&path, to_text(&sample(coins)).unwrap());
        }
        writer.finish();
        assert_eq!(writer.take_trouble(), None);
        assert_eq!(read_sample(&path), Found::Good(sample(3)), "the last one written wins");
    }

    #[test]
    fn a_save_that_cant_be_written_is_reported() {
        let folder = TestFolder::new("trouble");
        // A file where the folder should be.
        fs::write(folder.0.join("characters"), "").unwrap();
        let mut writer = Writer::default();
        writer.write(&folder.0.join("characters").join("player.ron"), "(version: 1)".into());
        writer.finish();
        assert!(writer.take_trouble().is_some());
        assert_eq!(writer.take_trouble(), None, "told once");
    }

    #[test]
    fn a_damaged_file_is_kept_and_the_backup_used() {
        let folder = TestFolder::new("damaged");
        let path = folder.0.join("player.ron");
        write(&path, &to_text(&sample(7)).unwrap()).unwrap();
        assert_eq!(read_sample(&path), Found::Good(sample(7)));
        // Cut short, as by a failing disk.
        fs::write(&path, "(version: 1, coi").unwrap();
        assert_eq!(read_sample(&path), Found::Backup(sample(7)));
        let files = names(&folder);
        assert!(!files.contains(&"player.ron".to_string()), "{files:?}");
        let aside = files.iter().find(|f| f.contains("damaged")).expect("the damaged file");
        assert_eq!(fs::read_to_string(folder.0.join(aside)).unwrap(), "(version: 1, coi");
    }

    #[test]
    fn a_damaged_file_without_a_backup_is_still_kept() {
        let folder = TestFolder::new("lost");
        let path = folder.0.join("player.ron");
        fs::write(&path, [0xff, 0x00, 0x12]).unwrap();
        assert_eq!(read_sample(&path), Found::Lost);
        assert_eq!(names(&folder).len(), 1);
    }

    #[test]
    fn a_newer_games_file_is_left_alone() {
        let folder = TestFolder::new("newer");
        let path = folder.0.join("player.ron");
        let text = "(version: 2, coins: \"many\")";
        fs::write(&path, text).unwrap();
        assert!(matches!(read_sample(&path), Found::Untouchable(_)));
        assert_eq!(names(&folder), ["player.ron"]);
        assert_eq!(fs::read_to_string(&path).unwrap(), text);
    }

    #[test]
    fn fields_may_come_and_go() {
        assert_eq!(parse(r#"(version: 1, hat: Some((color: "red")))"#, 1), Ok(sample(0)));
    }

    #[test]
    fn one_copy_of_the_game_per_character() {
        let folder = TestFolder::new("claim");
        let path = folder.0.join("player.ron");
        let held = claim(&path).expect("free");
        assert!(claim(&path).is_err(), "taken twice");
        assert!(claim(&folder.0.join("other.ron")).is_ok(), "another character is free");
        drop(held);
        assert!(claim(&path).is_ok(), "free again");
    }
}
