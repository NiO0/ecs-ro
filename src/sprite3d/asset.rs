//! `.sprite.ron` sprite sheets. Frame rectangles come from the companion `.frames.ron`
//! written by `tools/sprite_slicer.py`; animations pick frames by "row.col" strips.
//!
//! A body sheet may have a `.heads.ron` and a `.weapons.ron` next to it (written by the F9
//! sprite editor) placing the head and the weapon on every frame of an animation in every view,
//! like the anchors in RO's `.act` files.

use bevy::{
    asset::{AssetLoader, LoadContext, io::Reader},
    ecs::error::BevyError,
    prelude::*,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::Path;

use super::view::Views;
use crate::movement::Dir8;

#[derive(Asset, TypePath, Debug)]
pub struct SpriteSheet {
    pub image: Handle<Image>,
    pub image_size: Vec2,
    /// As drawn in the world: the file's own number over [`SPRITE_SCALE`](super::SPRITE_SCALE).
    pub pixels_per_unit: f32,
    /// Where on a body frame an attached head goes: offset from the frame's top-centre, in px (y down).
    pub head_anchor: Option<Vec2>,
    /// Per-frame placement of each [`Part`]: animation → view strip → frame.
    attachments: [AttachTable; Part::COUNT],
    /// Asset paths of the sidecar files holding [`SpriteSheet::attachments`].
    attachment_paths: [String; Part::COUNT],
    frames: HashMap<(u32, u32), Frame>,
    animations: HashMap<String, Animation>,
}

/// Something drawn on a body frame at a per-frame position.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Part {
    /// Everywhere; frames without a key use the sheet's head anchor.
    Head = 0,
    /// Only on keyed frames that pick a weapon image (RO shows weapons while attacking).
    Weapon = 1,
}

impl Part {
    pub const COUNT: usize = 2;
    pub const ALL: [Part; Part::COUNT] = [Part::Head, Part::Weapon];

    pub fn label(self) -> &'static str {
        match self {
            Part::Head => "Head",
            Part::Weapon => "Weapon",
        }
    }

    /// Sidecar file next to `<name>.sprite.ron`.
    fn extension(self) -> &'static str {
        match self {
            Part::Head => ".heads.ron",
            Part::Weapon => ".weapons.ron",
        }
    }
}

/// Where a part goes on one body frame, and optionally which of its images to show there.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Default)]
pub struct AttachKey {
    /// px right of the body frame's centre of mass (mirrored on the east side).
    pub x: f32,
    /// px below the body frame's top edge.
    pub y: f32,
    /// Part sheet column to show: a head image instead of the head's own frame (e.g. bowed or
    /// lying), or the weapon image (no weapon without one).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub frame: Option<u32>,
    /// Mirror the part's image relative to the body.
    #[serde(default, skip_serializing_if = "is_false")]
    pub flip: bool,
    /// Draw behind the body (e.g. a weapon held on the far side).
    #[serde(default, skip_serializing_if = "is_false")]
    pub behind: bool,
}

fn is_false(b: &bool) -> bool {
    !b
}

/// animation → view strip → frame.
pub type AttachTable = BTreeMap<String, Vec<Vec<AttachKey>>>;

/// A frame rectangle in sheet pixels, with its pivot relative to the rectangle (y down).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Frame {
    pub rect: Rect,
    pub pivot: Vec2,
}

#[derive(Debug)]
pub struct Animation {
    pub fps: f32,
    pub looping: bool,
    pub views: Views,
    /// One `(row, first_col, count)` strip per view.
    strips: Vec<(u32, u32, u32)>,
    /// Frame on which an attack deals damage.
    pub hit_frame: Option<usize>,
    pub head_anchor: Option<Vec2>,
    /// Per-view overrides of `head_anchor`, one per strip.
    pub head_anchors: Vec<Vec2>,
}

impl Animation {
    pub fn frame_count(&self) -> usize {
        self.strips.iter().map(|s| s.2).min().unwrap_or(1) as usize
    }
}

/// A frame chosen for display: what to draw, mirrored or not, and the direction it depicts.
#[derive(Clone, Copy, Debug)]
pub struct Shown {
    pub frame: Frame,
    pub mirrored: bool,
    pub direction: Dir8,
    /// Where (and which) head goes on this body frame.
    pub head: Option<AttachKey>,
    /// Where and which weapon image goes on this body frame, if any.
    pub weapon: Option<AttachKey>,
}

impl SpriteSheet {
    pub fn animation(&self, name: &str) -> Option<&Animation> {
        self.animations.get(name)
    }

    /// An animation's (length, hit time) in seconds at normal speed. Without a `hit_frame`
    /// the hit lands halfway through.
    pub fn timing(&self, name: &str) -> Option<(f32, f32)> {
        let anim = self.animation(name)?;
        let frames = anim.frame_count() as f32;
        let fps = anim.fps.max(0.01);
        let hit = anim.hit_frame.map_or(frames / 2.0, |f| f as f32);
        Some((frames / fps, hit / fps))
    }

    /// Number of variant rows (e.g. hairstyles on a head sheet).
    pub fn row_count(&self) -> u32 {
        self.frames.keys().map(|&(row, _)| row + 1).max().unwrap_or(0)
    }

    /// Frame `index` of `animation` (falling back to "idle") seen as `view`.
    /// `row_offset` picks a variant row block, e.g. a hairstyle on a head sheet.
    pub fn shown(&self, animation: &str, index: usize, view: Dir8, row_offset: u32) -> Option<Shown> {
        let (name, anim) = match self.animations.get_key_value(animation) {
            Some((name, anim)) => (name.as_str(), anim),
            None => ("idle", self.animation("idle")?),
        };
        let (strip, mirrored) = anim.views.strip(view);
        let (row, first, count) = *anim.strips.get(strip)?;
        let index = index % count.max(1) as usize;
        let frame = *self.frames.get(&(row + row_offset, first + index as u32))?;
        Some(Shown {
            frame,
            mirrored,
            direction: anim.views.shown(view),
            head: self
                .keyed(Part::Head, name, strip, index)
                .or_else(|| self.default_head(anim, strip)),
            weapon: self
                .keyed(Part::Weapon, name, strip, index)
                .filter(|k| k.frame.is_some()),
        })
    }

    fn keyed(&self, part: Part, animation: &str, strip: usize, index: usize) -> Option<AttachKey> {
        let table = &self.attachments[part as usize];
        table.get(animation)?.get(strip)?.get(index).copied()
    }

    /// The head placement used where no per-frame key exists.
    fn default_head(&self, anim: &Animation, strip: usize) -> Option<AttachKey> {
        let anchor = anim
            .head_anchors
            .get(strip)
            .copied()
            .or(anim.head_anchor)
            .or(self.head_anchor)?;
        Some(AttachKey {
            x: anchor.x,
            y: anchor.y,
            ..default()
        })
    }

    /// The frame at `row`, `col` with the sheet's pivot.
    pub fn frame_at(&self, row: u32, col: u32) -> Option<Frame> {
        self.frames.get(&(row, col)).copied()
    }

    /// Number of columns in `row`.
    pub fn column_count(&self, row: u32) -> u32 {
        self.frames
            .keys()
            .filter(|&&(r, _)| r == row)
            .map(|&(_, c)| c + 1)
            .max()
            .unwrap_or(0)
    }

    pub fn animation_names(&self) -> Vec<String> {
        let mut names: Vec<String> = self.animations.keys().cloned().collect();
        names.sort();
        names
    }

    /// `(row, first_col, count)` of one view strip of an animation.
    pub fn strip(&self, animation: &str, strip: usize) -> Option<(u32, u32, u32)> {
        self.animation(animation)?.strips.get(strip).copied()
    }

    /// The key in effect for one frame: its own key, else the head anchor (or no weapon).
    pub fn attach_key(&self, part: Part, animation: &str, strip: usize, index: usize) -> AttachKey {
        self.keyed(part, animation, strip, index)
            .or_else(|| match part {
                Part::Head => self.animation(animation).and_then(|a| self.default_head(a, strip)),
                Part::Weapon => None,
            })
            .unwrap_or_default()
    }

    /// Sets one frame's key, filling the animation's table from the defaults first.
    pub fn set_attach_key(&mut self, part: Part, animation: &str, strip: usize, index: usize, key: AttachKey) {
        let Some(anim) = self.animation(animation) else {
            return;
        };
        let strips = anim.strips.len();
        let frames = anim.frame_count();
        if !self.attachments[part as usize].contains_key(animation) {
            let table = (0..strips)
                .map(|s| (0..frames).map(|f| self.attach_key(part, animation, s, f)).collect())
                .collect();
            self.attachments[part as usize].insert(animation.to_string(), table);
        }
        if let Some(slot) = self.attachments[part as usize]
            .get_mut(animation)
            .and_then(|s| s.get_mut(strip))
            .and_then(|f| f.get_mut(index))
        {
            *slot = key;
        }
    }

    /// All keys of a part, as saved in its sidecar file.
    pub fn attachments(&self, part: Part) -> &AttachTable {
        &self.attachments[part as usize]
    }

    /// Asset path of a part's sidecar file.
    pub fn attachment_path(&self, part: Part) -> &str {
        &self.attachment_paths[part as usize]
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SpriteSheetDef {
    image: String,
    frames: String,
    #[serde(default = "default_ppu")]
    pixels_per_unit: f32,
    pivot: PivotDef,
    #[serde(default)]
    head_anchor: Option<(f32, f32)>,
    animations: HashMap<String, AnimationDef>,
}

fn default_ppu() -> f32 {
    32.0
}

/// Where a frame's pivot sits. X is always the frame's horizontal centre of mass.
#[derive(Deserialize, Clone, Copy)]
enum PivotDef {
    /// Bottom edge: a body standing on the ground.
    Feet,
    /// This many px above the bottom edge: a body whose frames reach below the ground point (a
    /// foot, a weapon or a cape nearer to the viewer).
    FromBottom(f32),
    /// This many px below the top edge: a head hung from its neck point.
    FromTop(f32),
    /// Half way down: a weapon placed by its middle.
    Center,
}

impl PivotDef {
    /// Px below the top edge of a frame `height` px high.
    fn y(self, height: f32) -> f32 {
        match self {
            PivotDef::Feet => height,
            PivotDef::FromBottom(px) => height - px,
            PivotDef::FromTop(px) => px,
            PivotDef::Center => height / 2.0,
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AnimationDef {
    views: Views,
    strips: Vec<(u32, u32, u32)>,
    #[serde(default = "default_fps")]
    fps: f32,
    #[serde(default = "default_looping")]
    looping: bool,
    #[serde(default)]
    hit_frame: Option<usize>,
    #[serde(default)]
    head_anchor: Option<(f32, f32)>,
    /// One head anchor per strip, when the views need different ones (e.g. lying down).
    #[serde(default)]
    head_anchors: Vec<(f32, f32)>,
}

fn default_fps() -> f32 {
    8.0
}

fn default_looping() -> bool {
    true
}

#[derive(Deserialize)]
struct FramesFile {
    size: (u32, u32),
    frames: Vec<(u32, u32, u32, u32, u32, u32, f32)>,
}

#[derive(Debug)]
struct SpriteSheetError(String);

impl std::fmt::Display for SpriteSheetError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for SpriteSheetError {}

#[derive(Default, TypePath)]
pub struct SpriteSheetLoader;

impl AssetLoader for SpriteSheetLoader {
    type Asset = SpriteSheet;
    type Settings = ();
    type Error = BevyError;

    async fn load(
        &self,
        reader: &mut dyn Reader,
        _settings: &(),
        load_context: &mut LoadContext<'_>,
    ) -> Result<SpriteSheet, BevyError> {
        let mut bytes = Vec::new();
        reader.read_to_end(&mut bytes).await?;
        let def: SpriteSheetDef = ron::de::from_bytes(&bytes)?;

        let frames_path = load_context.path().resolve_embed_str(&def.frames)?;
        let frames_file: FramesFile = ron::de::from_bytes(&load_context.read_asset_bytes(frames_path).await?)?;
        let image_path = load_context.path().resolve_embed_str(&def.image)?;
        let image = load_context.load(image_path);
        // Optional per-frame head and weapon placement written by the sprite editor.
        let own_path = load_context.path().path().to_string_lossy().replace('\\', "/");
        let attachment_paths = Part::ALL.map(|part| own_path.replace(".sprite.ron", part.extension()));
        let mut attachments: [AttachTable; Part::COUNT] = Default::default();
        for (table, path) in attachments.iter_mut().zip(&attachment_paths) {
            if let Ok(bytes) = load_context.read_asset_bytes(path.clone()).await {
                *table = ron::de::from_bytes(&bytes)?;
            }
        }

        let frames = frames_file
            .frames
            .iter()
            .map(|&(row, col, x, y, w, h, cx)| {
                let pivot_y = def.pivot.y(h as f32);
                let rect = Rect::new(x as f32, y as f32, (x + w) as f32, (y + h) as f32);
                (
                    (row, col),
                    Frame {
                        rect,
                        pivot: Vec2::new(cx, pivot_y),
                    },
                )
            })
            .collect::<HashMap<_, _>>();

        let mut animations = HashMap::default();
        for (name, anim) in def.animations {
            if anim.strips.len() != anim.views.strip_count() {
                return Err(SpriteSheetError(format!(
                    "{}: animation {name:?} has {} strips but {:?} views need {}",
                    load_context.path(),
                    anim.strips.len(),
                    anim.views,
                    anim.views.strip_count()
                ))
                .into());
            }
            for &(row, first, count) in &anim.strips {
                if let Some(col) = (first..first + count).find(|&c| !frames.contains_key(&(row, c))) {
                    warn!(
                        "{}: animation {name:?} uses missing frame {row}.{col}",
                        load_context.path()
                    );
                }
            }
            animations.insert(
                name,
                Animation {
                    fps: anim.fps,
                    looping: anim.looping,
                    views: anim.views,
                    strips: anim.strips,
                    hit_frame: anim.hit_frame,
                    head_anchor: anim.head_anchor.map(Vec2::from),
                    head_anchors: anim.head_anchors.into_iter().map(Vec2::from).collect(),
                },
            );
        }

        Ok(SpriteSheet {
            image,
            image_size: Vec2::new(frames_file.size.0 as f32, frames_file.size.1 as f32),
            pixels_per_unit: def.pixels_per_unit / super::SPRITE_SCALE,
            head_anchor: def.head_anchor.map(Vec2::from),
            attachments,
            attachment_paths,
            frames,
            animations,
        })
    }

    fn extensions(&self) -> &[&str] {
        &["sprite.ron"]
    }
}

/// Checks a `.sprite.ron`, its image and frames, and its head / weapon sidecars (see
/// `crate::validate`).
pub fn validate(path: &Path, text: &str) -> Vec<String> {
    let def: SpriteSheetDef = match ron::from_str(text) {
        Ok(def) => def,
        Err(e) => return vec![format!("does not parse: {e}")],
    };
    let mut problems = Vec::new();
    let dir = path.parent().unwrap_or(Path::new(""));
    if !dir.join(&def.image).is_file() {
        problems.push(format!("image {:?} not found", def.image));
    }
    let frames: Option<HashSet<(u32, u32)>> = match std::fs::read_to_string(dir.join(&def.frames)) {
        Err(_) => {
            problems.push(format!(
                "frames file {:?} not found (run tools/sprite_slicer.py)",
                def.frames
            ));
            None
        }
        Ok(text) => match ron::from_str::<FramesFile>(&text) {
            Err(e) => {
                problems.push(format!("frames file {:?} does not parse: {e}", def.frames));
                None
            }
            Ok(file) => Some(file.frames.iter().map(|f| (f.0, f.1)).collect()),
        },
    };
    if !def.animations.contains_key("idle") {
        problems.push("no \"idle\" animation (missing animations fall back to it)".into());
    }
    let mut names: Vec<&String> = def.animations.keys().collect();
    names.sort();
    for name in names {
        let anim = &def.animations[name];
        if anim.strips.len() != anim.views.strip_count() {
            problems.push(format!(
                "animation {name:?}: {} strips but {:?} views need {}",
                anim.strips.len(),
                anim.views,
                anim.views.strip_count()
            ));
        }
        if let Some(frames) = &frames {
            for &(row, first, count) in &anim.strips {
                if let Some(col) = (first..first + count).find(|&c| !frames.contains(&(row, c))) {
                    problems.push(format!("animation {name:?} uses missing frame {row}.{col}"));
                }
            }
        }
        let shortest = anim.strips.iter().map(|s| s.2).min().unwrap_or(0) as usize;
        if let Some(hit) = anim.hit_frame
            && hit >= shortest
        {
            problems.push(format!(
                "animation {name:?}: hit_frame {hit} is past its last frame ({})",
                shortest.saturating_sub(1)
            ));
        }
        if !anim.head_anchors.is_empty() && anim.head_anchors.len() != anim.strips.len() {
            problems.push(format!(
                "animation {name:?}: {} head_anchors for {} strips",
                anim.head_anchors.len(),
                anim.strips.len()
            ));
        }
    }
    let own = path.to_string_lossy();
    for part in Part::ALL {
        let sidecar = own.replace(".sprite.ron", part.extension());
        let Ok(text) = std::fs::read_to_string(&sidecar) else {
            continue;
        };
        let file = Path::new(&sidecar)
            .file_name()
            .map_or(String::new(), |f| f.to_string_lossy().to_string());
        match ron::from_str::<AttachTable>(&text) {
            Err(e) => problems.push(format!("{file} does not parse: {e}")),
            Ok(table) => {
                for (name, strips) in &table {
                    match def.animations.get(name) {
                        None => problems.push(format!("{file}: no animation {name:?} in the sheet")),
                        Some(anim) if strips.len() > anim.strips.len() => problems.push(format!(
                            "{file}: animation {name:?} has {} views of keys but only {} strips",
                            strips.len(),
                            anim.strips.len()
                        )),
                        Some(_) => {}
                    }
                }
            }
        }
    }
    problems
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pivots_are_measured_from_their_own_edge() {
        let y = |text: &str| ron::from_str::<PivotDef>(text).unwrap().y(100.0);
        assert_eq!(y("Feet"), 100.0);
        assert_eq!(y("FromBottom(12)"), 88.0);
        assert_eq!(y("FromBottom(0.0)"), y("Feet"));
        assert_eq!(y("FromTop(24.0)"), 24.0);
        assert_eq!(y("Center"), 50.0);
    }
}
