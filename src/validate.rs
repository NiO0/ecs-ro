//! Content checks (PLAN.md M8): every sprite, monster, item, level and story file under `assets/`
//! must parse and only refer to files that exist, so content can be added without touching code
//! and mistakes show up before the game runs.
//!
//! `cargo run -- --validate` prints the problems and exits; `cargo test` fails on any.

use std::path::{Path, PathBuf};

use crate::asset_folder::asset_folder;
use crate::{level, looks, loot, mobs, npc, sprite3d, story};

/// All problems found under `assets`, each prefixed with the file it is in.
pub fn validate_assets(assets: &Path) -> Vec<String> {
    let mut files = Vec::new();
    collect_files(assets, &mut files);
    files.sort();
    let mut problems = Vec::new();
    for path in files {
        let name = path.to_string_lossy().replace('\\', "/");
        let check: fn(&Path, &str, &Path) -> Vec<String> = if name.ends_with(".sprite.ron") {
            |path, text, _| sprite3d::validate_sprite(path, text)
        } else if name.ends_with(".mob.ron") {
            mobs::validate
        } else if name.ends_with(".item.ron") {
            loot::validate_item
        } else if name.ends_with(".level.ron") {
            level::def::validate
        } else if name.ends_with(".dialogue.ron") {
            npc::dialogue::validate
        } else if name.ends_with(".cast.ron") {
            story::validate_cast
        } else if name.ends_with(".quest.ron") {
            story::validate_quest
        } else if path == assets.join(looks::LOOKS_FILE) {
            looks::validate
        } else {
            continue;
        };
        let found = match std::fs::read_to_string(&path) {
            Ok(text) => check(&path, &text, assets),
            Err(e) => vec![format!("can't be read: {e}")],
        };
        let relative = path
            .strip_prefix(assets)
            .unwrap_or(&path)
            .to_string_lossy()
            .replace('\\', "/");
        problems.extend(found.into_iter().map(|p| format!("{relative}: {p}")));
    }
    problems
}

fn collect_files(dir: &Path, files: &mut Vec<PathBuf>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect_files(&path, files);
        } else {
            files.push(path);
        }
    }
}

/// `--validate`: prints a report for `assets/` and returns the process exit code.
pub fn report() -> i32 {
    let problems = validate_assets(asset_folder());
    if problems.is_empty() {
        println!("assets: no problems found");
        0
    } else {
        for problem in &problems {
            println!("{problem}");
        }
        println!("{} problem(s)", problems.len());
        1
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn assets_are_valid() {
        let problems = validate_assets(Path::new("assets"));
        assert!(problems.is_empty(), "asset problems:\n{}", problems.join("\n"));
    }

    #[test]
    fn broken_references_are_reported() {
        let dir = std::env::temp_dir().join(format!("ecs_ro_validate_{}", std::process::id()));
        let mobs = dir.join("mobs");
        std::fs::create_dir_all(&mobs).unwrap();
        std::fs::write(
            mobs.join("ghost.mob.ron"),
            r#"(name: "Ghost", sprite: "sprites/ghost.sprite.ron", level: 1, hp: 0, atk: (5, 3),
                stats: (level: 1, str: 1, agi: 1, vit: 1, int: 1, dex: 1, luk: 1),
                attack_delay: 1.0, speed: 2.0, aggro: Passive, drops: [(item: "ectoplasm", chance: 20000)])"#,
        )
        .unwrap();
        let problems = validate_assets(&dir);
        std::fs::remove_dir_all(&dir).ok();
        let all = problems.join("\n");
        for expected in [
            "sprite \"sprites/ghost.sprite.ron\" not found",
            "hp 0",
            "backwards",
            "\"ectoplasm\" not found",
            "over 10000",
        ] {
            assert!(all.contains(expected), "missing {expected:?} in:\n{all}");
        }
    }
}
