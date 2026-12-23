//! `.level.ron` level definitions: where the level's look comes from (a Blender `.glb` or a level
//! built in code), its walk grid, the player spawn, monster spawners, warps, extra lamps, NPCs and
//! building interiors. See PLAN.md §6.1 for the format.

use bevy::{
    asset::{AssetLoader, LoadContext, RenderAssetUsages, io::Reader},
    ecs::error::BevyError,
    gltf::Gltf,
    image::{CompressedImageFormats, ImageSampler, ImageType},
    prelude::*,
};
use serde::Deserialize;
use std::path::Path;

use crate::mobs::MobDef;
use crate::movement::Dir8;
use crate::npc::{NpcDef, dialogue::dialogue_path, guard::GuardDef, marker::NpcRole};

/// A level, loaded from `assets/levels/<name>/<name>.level.ron`.
#[derive(Asset, TypePath, Debug)]
pub struct LevelDef {
    pub name: String,
    pub source: LevelSource,
    /// Walkable area: cells `min .. min + size`.
    pub grid_min: IVec2,
    pub grid_size: IVec2,
    /// Highest step between neighbouring cells' floors (ramps and stairs under it, cliffs over).
    pub max_step: f32,
    /// Blocked cells painted in a `walkmap.png` (replaces the `col_` boxes when given).
    pub walkmap: Option<Walkmap>,
    pub player_spawn: IVec2,
    pub spawners: Vec<SpawnerDef>,
    pub warps: Vec<WarpDef>,
    pub lamps: Vec<LampDef>,
    pub npcs: Vec<NpcDef>,
    pub interiors: Vec<InteriorDef>,
    /// Background music: a `.wav` asset path, looped (see `audio.rs`).
    pub music: Option<String>,
    /// The music inside every building of the level (`None`: the outdoor music carries on).
    pub indoor_music: Option<String>,
}

/// A building's room (see `interior.rs`): standing on one of its cells takes the view indoors.
#[derive(Debug, Clone)]
pub struct InteriorDef {
    pub name: String,
    /// The room's floor: cells `min .. min + size`.
    pub min: IVec2,
    pub size: IVec2,
    /// glb objects whose names start with one of these fade away indoors: the roof, and the walls
    /// between the camera and the room.
    pub cutaway: Vec<String>,
    /// The fixed view indoors: turn (radians, 0 = looking north), angle above the horizon
    /// (radians) and the visible height (world units).
    pub yaw: f32,
    pub pitch: f32,
    pub view_height: f32,
    /// How far the view drifts from the room's centre towards the player (0 = fixed, 1 = follows).
    pub follow: f32,
    /// The lit room reaches this high above its floor.
    pub height: f32,
    /// Sunlight and ambient light indoors, as a share of the light outdoors.
    pub sun: f32,
    pub ambient: f32,
}

impl InteriorDef {
    pub fn contains(&self, cell: IVec2) -> bool {
        cell.cmpge(self.min).all() && cell.cmplt(self.min + self.size).all()
    }
}

#[derive(Debug)]
pub enum LevelSource {
    /// A glTF file from Blender; `col_*` objects become blocked cells and are hidden.
    Gltf(Handle<Gltf>),
    /// A level built in code (e.g. "test_field").
    Builtin(String),
}

/// One flag per cell, row by row from the grid's north-west corner: true = blocked.
#[derive(Debug, Clone)]
pub struct Walkmap {
    pub size: IVec2,
    pub blocked: Vec<bool>,
}

#[derive(Debug)]
pub struct SpawnerDef {
    pub mob: Handle<MobDef>,
    pub count: usize,
    pub center: IVec2,
    pub radius: i32,
    pub respawn_secs: f32,
}

#[derive(Debug, Clone)]
pub struct WarpDef {
    pub cell: IVec2,
    /// Asset path of the destination `.level.ron`.
    pub to: String,
    /// Where the player arrives there.
    pub spawn: IVec2,
}

#[derive(Debug, Clone)]
pub struct LampDef {
    pub position: Vec3,
    pub color: Color,
    /// Lumens.
    pub intensity: f32,
    pub range: f32,
    pub shadows: bool,
}

/// Asset path of a monster id, e.g. "drops" → "mobs/drops.mob.ron".
pub fn mob_path(id: &str) -> String {
    format!("mobs/{id}.mob.ron")
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct LevelFile {
    pub name: String,
    pub source: SourceFile,
    pub grid: GridFile,
    #[serde(default = "default_max_step")]
    pub max_step: f32,
    #[serde(default)]
    pub walkmap: Option<String>,
    pub player_spawn: (i32, i32),
    #[serde(default)]
    pub spawners: Vec<SpawnerFile>,
    #[serde(default)]
    pub warps: Vec<WarpFile>,
    #[serde(default)]
    pub lamps: Vec<LampFile>,
    #[serde(default)]
    pub npcs: Vec<NpcFile>,
    #[serde(default)]
    pub interiors: Vec<InteriorFile>,
    #[serde(default)]
    pub music: Option<String>,
    #[serde(default)]
    pub indoor_music: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct InteriorFile {
    pub name: String,
    pub area: GridFile,
    pub cutaway: Vec<String>,
    #[serde(default)]
    pub camera: ViewFile,
    #[serde(default = "default_room_height")]
    pub height: f32,
    #[serde(default = "default_indoor_sun")]
    pub sun: f32,
    #[serde(default = "default_indoor_ambient")]
    pub ambient: f32,
}

/// The fixed view inside a room; angles in degrees.
#[derive(Deserialize)]
#[serde(deny_unknown_fields, default)]
pub(crate) struct ViewFile {
    pub yaw: f32,
    pub pitch: f32,
    pub view_height: f32,
    pub follow: f32,
}

impl Default for ViewFile {
    fn default() -> Self {
        Self {
            yaw: 0.0,
            pitch: 38.0,
            view_height: 9.0,
            follow: 0.25,
        }
    }
}

fn default_room_height() -> f32 {
    3.2
}

fn default_indoor_sun() -> f32 {
    0.15
}

fn default_indoor_ambient() -> f32 {
    0.5
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct NpcFile {
    pub name: String,
    /// Body `.sprite.ron`, from the assets folder.
    pub sprite: String,
    /// Head `.sprite.ron`, if the body is headless.
    #[serde(default)]
    pub head: Option<String>,
    /// Hairstyle row on the head sheet.
    #[serde(default)]
    pub hair: u32,
    pub cell: (i32, i32),
    #[serde(default)]
    pub facing: Dir8,
    /// Dialogue id: `assets/npcs/<id>.dialogue.ron`.
    pub dialogue: String,
    /// What the NPC does for the player, shown in a bubble over its head (`npc/marker.rs`).
    #[serde(default)]
    pub role: Option<NpcRole>,
    /// Stationed here, fighting monsters that come near (`npc/guard.rs`).
    #[serde(default)]
    pub guard: Option<GuardFile>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, default)]
pub(crate) struct GuardFile {
    /// Monsters this close to the post (cells) are attacked.
    pub watch: f32,
    /// A chase ends once the monster is this far from the post.
    pub leash: f32,
    pub atk: (i32, i32),
    pub attack_delay: f32,
    pub speed: f32,
}

impl Default for GuardFile {
    fn default() -> Self {
        Self {
            watch: 7.0,
            leash: 12.0,
            atk: (30, 45),
            attack_delay: 1.2,
            speed: 5.0,
        }
    }
}

#[derive(Deserialize)]
pub(crate) enum SourceFile {
    /// Path of a `.glb` / `.gltf`, relative to the level file.
    Gltf(String),
    Builtin(String),
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct GridFile {
    pub min: (i32, i32),
    pub size: (i32, i32),
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct SpawnerFile {
    /// Monster id: `assets/mobs/<id>.mob.ron`.
    pub mob: String,
    pub count: usize,
    pub center: (i32, i32),
    pub radius: i32,
    pub respawn_secs: f32,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct WarpFile {
    pub cell: (i32, i32),
    pub to: String,
    pub spawn: (i32, i32),
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct LampFile {
    pub position: (f32, f32, f32),
    #[serde(default = "default_lamp_color")]
    pub color: (f32, f32, f32),
    #[serde(default = "default_lamp_intensity")]
    pub intensity: f32,
    #[serde(default = "default_lamp_range")]
    pub range: f32,
    #[serde(default)]
    pub shadows: bool,
}

fn default_max_step() -> f32 {
    super::walk_grid::DEFAULT_MAX_STEP
}

fn default_lamp_color() -> (f32, f32, f32) {
    (1.0, 0.8, 0.55)
}

fn default_lamp_intensity() -> f32 {
    60_000.0
}

fn default_lamp_range() -> f32 {
    14.0
}

/// Builtin levels (built in code) the `Builtin("…")` source can name.
pub const BUILTIN_LEVELS: &[&str] = &["test_field"];

/// Reads a walkmap PNG: one pixel per cell, dark pixels (< 50% brightness) are blocked.
pub fn decode_walkmap(png: &[u8]) -> Result<Walkmap, String> {
    let image = Image::from_buffer(
        png,
        ImageType::Extension("png"),
        CompressedImageFormats::NONE,
        false,
        ImageSampler::Default,
        RenderAssetUsages::MAIN_WORLD,
    )
    .map_err(|e| e.to_string())?;
    let size = image.size();
    let mut blocked = Vec::with_capacity((size.x * size.y) as usize);
    for y in 0..size.y {
        for x in 0..size.x {
            let color = image.get_color_at(x, y).map_err(|e| e.to_string())?.to_srgba();
            let brightness = (color.red + color.green + color.blue) / 3.0;
            blocked.push(brightness < 0.5);
        }
    }
    Ok(Walkmap {
        size: size.as_ivec2(),
        blocked,
    })
}

#[derive(Default, TypePath)]
pub struct LevelDefLoader;

impl AssetLoader for LevelDefLoader {
    type Asset = LevelDef;
    type Settings = ();
    type Error = BevyError;

    async fn load(
        &self,
        reader: &mut dyn Reader,
        _settings: &(),
        load_context: &mut LoadContext<'_>,
    ) -> Result<LevelDef, BevyError> {
        let mut bytes = Vec::new();
        reader.read_to_end(&mut bytes).await?;
        let file: LevelFile = ron::de::from_bytes(&bytes)?;
        let source = match file.source {
            SourceFile::Gltf(path) => {
                let path = load_context.path().resolve_embed_str(&path)?;
                LevelSource::Gltf(load_context.load(path))
            }
            SourceFile::Builtin(name) => LevelSource::Builtin(name),
        };
        // Read here (not as an image asset) so editing the PNG reloads the level.
        let walkmap = match file.walkmap {
            Some(path) => {
                let path = load_context.path().resolve_embed_str(&path)?;
                let png = load_context.read_asset_bytes(path).await?;
                Some(decode_walkmap(&png).map_err(|e| format!("{}: walkmap: {e}", load_context.path()))?)
            }
            None => None,
        };
        Ok(LevelDef {
            name: file.name,
            source,
            grid_min: IVec2::from(file.grid.min),
            grid_size: IVec2::from(file.grid.size),
            max_step: file.max_step,
            walkmap,
            player_spawn: IVec2::from(file.player_spawn),
            spawners: file
                .spawners
                .into_iter()
                .map(|s| SpawnerDef {
                    mob: load_context.load(mob_path(&s.mob)),
                    count: s.count,
                    center: IVec2::from(s.center),
                    radius: s.radius,
                    respawn_secs: s.respawn_secs,
                })
                .collect(),
            warps: file
                .warps
                .into_iter()
                .map(|w| WarpDef {
                    cell: IVec2::from(w.cell),
                    to: w.to,
                    spawn: IVec2::from(w.spawn),
                })
                .collect(),
            lamps: file
                .lamps
                .into_iter()
                .map(|l| LampDef {
                    position: Vec3::from(l.position),
                    color: Color::srgb(l.color.0, l.color.1, l.color.2),
                    intensity: l.intensity,
                    range: l.range,
                    shadows: l.shadows,
                })
                .collect(),
            npcs: file
                .npcs
                .into_iter()
                .map(|n| NpcDef {
                    name: n.name,
                    body: load_context.load(n.sprite),
                    head: n.head.map(|h| load_context.load(h)),
                    hair: n.hair,
                    cell: IVec2::from(n.cell),
                    facing: n.facing,
                    dialogue: load_context.load(dialogue_path(&n.dialogue)),
                    role: n.role,
                    guard: n.guard.map(|g| GuardDef {
                        watch: g.watch,
                        leash: g.leash,
                        atk: g.atk,
                        attack_delay: g.attack_delay,
                        speed: g.speed,
                    }),
                })
                .collect(),
            interiors: file
                .interiors
                .into_iter()
                .map(|i| InteriorDef {
                    name: i.name,
                    min: IVec2::from(i.area.min),
                    size: IVec2::from(i.area.size),
                    cutaway: i.cutaway,
                    yaw: i.camera.yaw.to_radians(),
                    pitch: i.camera.pitch.to_radians(),
                    view_height: i.camera.view_height,
                    follow: i.camera.follow,
                    height: i.height,
                    sun: i.sun,
                    ambient: i.ambient,
                })
                .collect(),
            music: file.music,
            indoor_music: file.indoor_music,
        })
    }

    fn extensions(&self) -> &[&str] {
        &["level.ron"]
    }
}

/// Checks a `.level.ron` against the files it refers to (see `crate::validate`).
pub fn validate(path: &Path, text: &str, assets: &Path) -> Vec<String> {
    let file: LevelFile = match ron::from_str(text) {
        Ok(file) => file,
        Err(e) => return vec![format!("does not parse: {e}")],
    };
    let mut problems = Vec::new();
    let dir = path.parent().unwrap_or(Path::new(""));
    let min = IVec2::from(file.grid.min);
    let size = IVec2::from(file.grid.size);
    if size.min_element() <= 0 {
        problems.push(format!("grid size {size} must be positive"));
    }
    let inside = |cell: IVec2| cell.cmpge(min).all() && cell.cmplt(min + size).all();
    match &file.source {
        SourceFile::Gltf(glb) => {
            if !dir.join(glb).is_file() {
                problems.push(format!("source {glb:?} not found next to the level file"));
            }
        }
        SourceFile::Builtin(name) => {
            if !BUILTIN_LEVELS.contains(&name.as_str()) {
                problems.push(format!("unknown builtin level {name:?} (known: {BUILTIN_LEVELS:?})"));
            }
        }
    }
    if let Some(walkmap) = &file.walkmap {
        match std::fs::read(dir.join(walkmap)) {
            Err(_) => problems.push(format!("walkmap {walkmap:?} not found next to the level file")),
            Ok(png) => match decode_walkmap(&png) {
                Err(e) => problems.push(format!("walkmap {walkmap:?}: {e}")),
                Ok(map) if map.size != size => problems.push(format!(
                    "walkmap {walkmap:?} is {}x{} px but the grid is {}x{} cells",
                    map.size.x, map.size.y, size.x, size.y
                )),
                Ok(_) => {}
            },
        }
    }
    let spawn = IVec2::from(file.player_spawn);
    if !inside(spawn) {
        problems.push(format!("player_spawn {spawn} is outside the grid"));
    }
    for s in &file.spawners {
        if !assets.join(mob_path(&s.mob)).is_file() {
            problems.push(format!(
                "spawner monster {:?} not found (assets/{})",
                s.mob,
                mob_path(&s.mob)
            ));
        }
        if !inside(IVec2::from(s.center)) {
            problems.push(format!("spawner for {:?} is centred outside the grid", s.mob));
        }
    }
    for w in &file.warps {
        if !assets.join(&w.to).is_file() {
            problems.push(format!("warp destination {:?} not found", w.to));
        }
        if !inside(IVec2::from(w.cell)) {
            problems.push(format!("warp at {:?} is outside the grid", w.cell));
        }
        if w.cell == file.player_spawn {
            problems.push(format!("warp at {:?} sits on the player spawn", w.cell));
        }
    }
    for n in &file.npcs {
        for sprite in std::iter::once(&n.sprite).chain(&n.head) {
            if !assets.join(sprite).is_file() {
                problems.push(format!("NPC {:?}: sprite {sprite:?} not found", n.name));
            }
        }
        if !assets.join(dialogue_path(&n.dialogue)).is_file() {
            problems.push(format!(
                "NPC {:?}: dialogue {:?} not found (assets/{})",
                n.name,
                n.dialogue,
                dialogue_path(&n.dialogue)
            ));
        }
        if !inside(IVec2::from(n.cell)) {
            problems.push(format!("NPC {:?} stands outside the grid", n.name));
        }
        if n.cell == file.player_spawn {
            problems.push(format!("NPC {:?} stands on the player spawn", n.name));
        }
        if let Some(guard) = &n.guard
            && !(0.0 < guard.watch && guard.watch <= guard.leash)
        {
            problems.push(format!(
                "NPC {:?}: guard watch {} must be above 0 and no more than its leash {}",
                n.name, guard.watch, guard.leash
            ));
        }
    }
    for music in file.music.iter().chain(&file.indoor_music) {
        if !assets.join(music).is_file() {
            problems.push(format!("music {music:?} not found"));
        } else if !music.ends_with(".wav") {
            problems.push(format!("music {music:?}: the game plays 16-bit .wav (see audio.rs)"));
        }
    }
    // The glb's JSON names every object in plain text, so a cut-away prefix that matches nothing
    // (a typo, or an object renamed in Blender) shows up as a missing substring.
    let glb = match &file.source {
        SourceFile::Gltf(glb) => std::fs::read(dir.join(glb)).ok(),
        SourceFile::Builtin(_) => None,
    };
    for room in &file.interiors {
        let (room_min, room_size) = (IVec2::from(room.area.min), IVec2::from(room.area.size));
        if room_size.min_element() <= 0 {
            problems.push(format!(
                "interior {:?}: area size {room_size} must be positive",
                room.name
            ));
        } else if !inside(room_min) || !inside(room_min + room_size - 1) {
            problems.push(format!("interior {:?}: area reaches outside the grid", room.name));
        }
        if room.cutaway.is_empty() {
            problems.push(format!(
                "interior {:?}: no cutaway objects (the roof would hide the room)",
                room.name
            ));
        }
        for prefix in &room.cutaway {
            let quoted = format!("\"{prefix}");
            if glb
                .as_ref()
                .is_some_and(|bytes| !bytes.windows(quoted.len()).any(|w| w == quoted.as_bytes()))
            {
                problems.push(format!(
                    "interior {:?}: no object in the glb is named {prefix:?}…",
                    room.name
                ));
            }
        }
        if !(10.0..=80.0).contains(&room.camera.pitch) {
            problems.push(format!(
                "interior {:?}: camera pitch {} should be 10–80°",
                room.name, room.camera.pitch
            ));
        }
        if !(3.0..=35.0).contains(&room.camera.view_height) {
            problems.push(format!(
                "interior {:?}: view_height {} should be 3–35",
                room.name, room.camera.view_height
            ));
        }
        for (what, share) in [
            ("sun", room.sun),
            ("ambient", room.ambient),
            ("camera follow", room.camera.follow),
        ] {
            if !(0.0..=1.0).contains(&share) {
                problems.push(format!("interior {:?}: {what} {share} should be 0–1", room.name));
            }
        }
    }
    problems
}
