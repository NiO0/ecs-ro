//! Where the game's `assets` folder is.
//!
//! Bevy looks beside the program unless Cargo started it, so `target/release/ecs_ro.exe` started
//! by itself would find nothing and show only the interface. Everything that needs the folder
//! asks here instead.

use std::path::{Path, PathBuf};
use std::sync::OnceLock;

/// The `assets` folder, as a full path.
pub fn asset_folder() -> &'static Path {
    static FOLDER: OnceLock<PathBuf> = OnceLock::new();
    FOLDER.get_or_init(|| {
        // Named outright, or started by Cargo: the same places, in the same order, as in Bevy.
        for root in ["BEVY_ASSET_ROOT", "CARGO_MANIFEST_DIR"] {
            if let Some(root) = std::env::var_os(root) {
                return Path::new(&root).join("assets");
            }
        }
        let program = std::env::current_exe().unwrap_or_default();
        let beside = program.parent().unwrap_or(Path::new("."));
        find_above(beside).unwrap_or_else(|| beside.join("assets"))
    })
}

/// The nearest `assets` folder with levels in it, in `start` or in a folder that holds it.
fn find_above(start: &Path) -> Option<PathBuf> {
    start
        .ancestors()
        .map(|folder| folder.join("assets"))
        .find(|assets| assets.join("levels").is_dir())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_built_program_finds_the_projects_assets() {
        let project = Path::new(env!("CARGO_MANIFEST_DIR"));
        for beside in ["", "target/release", "target/debug/deps"] {
            assert_eq!(
                find_above(&project.join(beside)),
                Some(project.join("assets")),
                "{beside:?}"
            );
        }
    }

    #[test]
    fn a_folder_without_levels_is_passed_over() {
        let game = std::env::temp_dir().join(format!("ecs_ro_assets_{}", std::process::id()));
        let program = game.join("bin");
        std::fs::create_dir_all(program.join("assets")).unwrap();
        std::fs::create_dir_all(game.join("assets/levels")).unwrap();
        let found = find_above(&program);
        std::fs::remove_dir_all(&game).ok();
        assert_eq!(found, Some(game.join("assets")));
    }
}
