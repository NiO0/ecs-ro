//! Pixel-art sprites in the 3D world (PLAN.md §5.2): layered billboards (body, head, weapon) with
//! 8-direction views, mirroring and frame animation, loaded from `.sprite.ron` sheets.
//!
//! Each layer's quad is rebuilt on the CPU to face the camera, with its normals pointing
//! straight up so sprites are lit like the ground they stand on from every camera angle.
//! Quads stand upright (see [`billboard_axes`]) so they never lean back into walls.

mod asset;
mod view;

#[cfg(test)]
pub use asset::SpriteSheetLoader;
pub use asset::{AttachKey, Part, SpriteSheet, validate as validate_sprite};
pub use view::{Views, view_direction};

use bevy::{
    asset::RenderAssetUsages,
    camera::visibility::NoFrustumCulling,
    light::NotShadowCaster,
    mesh::{Indices, PrimitiveTopology},
    platform::collections::HashMap,
    prelude::*,
};

use crate::camera::{CameraRig, MainCamera, update_camera_rig};
use crate::level::textures::radial_gradient;
use crate::movement::{Facing, HitStop, SimPosition};

/// How big people, monsters and dropped items stand in the world: 1.0 draws 32 px to a unit, like
/// the ground's textures. Everything placed on a character (its shadow, name bubble, arrows,
/// spell effects) follows it. Studio and the Blender add-on draw them at the same size: change
/// `SPRITE_SCALE` in `tools/studio/lib/sprite.js` and `tools/blender/ro_level_tools/catalog.py`
/// too (a Studio test compares the three).
pub const SPRITE_SCALE: f32 = 0.75;

pub struct Sprite3dPlugin;

impl Plugin for Sprite3dPlugin {
    fn build(&self, app: &mut App) {
        app.init_asset::<SpriteSheet>()
            .init_asset_loader::<asset::SpriteSheetLoader>()
            .init_resource::<SpriteMaterials>()
            .init_resource::<BlobShadowAssets>()
            .add_systems(
                Update,
                (locomotion_animation, advance_animations, draw_sprite_layers)
                    .chain()
                    .after(update_camera_rig),
            );
    }
}

/// The animation a sprite character plays; frame timing comes from its body sheet.
#[derive(Component, Reflect, Debug, Clone)]
#[reflect(Component)]
pub struct SpriteAnimation {
    pub name: String,
    pub frame: usize,
    pub elapsed: f32,
    pub finished: bool,
    /// Playback rate multiplier (attacks speed up at high ASPD).
    pub speed: f32,
}

impl SpriteAnimation {
    pub fn new(name: impl Into<String>) -> Self {
        Self {
            name: name.into(),
            frame: 0,
            elapsed: 0.0,
            finished: false,
            speed: 1.0,
        }
    }

    /// Switches animation, restarting only if it is a different one.
    pub fn play(&mut self, name: &str) {
        if self.name != name {
            *self = Self::new(name);
        }
    }

    /// Plays `name` from its first frame, even if it is already playing.
    pub fn restart(&mut self, name: &str) {
        *self = Self::new(name);
    }

    /// In the middle of an attack (any weapon's: "attack", "attack_sword", ...).
    pub fn is_attacking(&self) -> bool {
        self.name.starts_with("attack") && !self.finished
    }
}

/// Freezes a character's animation (no advancing, no idle/walk switching), e.g. while the head
/// editor poses it.
#[derive(Component, Debug)]
pub struct AnimationLocked;

/// The sheet whose animation timings drive a character (its body layer's sheet).
#[derive(Component, Debug, Clone)]
pub struct BodySheet(pub Handle<SpriteSheet>);

#[derive(Reflect, Clone, Copy, Debug, PartialEq, Eq)]
pub enum LayerRole {
    /// Stands on the character's feet.
    Body,
    /// Hangs from the body frame's head anchor.
    Head,
    /// Held on the body frames that key one (attacks); hidden otherwise.
    Weapon,
}

/// One billboard layer of a character; spawn as a child of the character entity.
#[derive(Component, Debug)]
#[require(Transform, Visibility, NotShadowCaster, NoFrustumCulling, DrawnQuad, SpriteQuad)]
pub struct SpriteLayer {
    pub sheet: Handle<SpriteSheet>,
    pub role: LayerRole,
    /// Variant row block, e.g. the hairstyle on a head sheet.
    pub row_offset: u32,
}

impl SpriteLayer {
    pub fn bundle(self, meshes: &mut Assets<Mesh>) -> impl Bundle {
        (self, Mesh3d(meshes.add(empty_quad())))
    }
}

/// The corners of a layer's drawn quad, relative to the layer (for mouse picking).
#[derive(Component, Debug, Default)]
pub struct SpriteQuad {
    pub corners: [Vec3; 4],
}

/// The animation a character uses when standing still, instead of "idle" (e.g. "stance").
#[derive(Component, Debug, Clone, Copy)]
pub struct RestAnimation(pub &'static str);

/// What a layer's mesh currently shows, so it is only rebuilt when something changes.
#[derive(Component, Default)]
struct DrawnQuad(Option<(Rect, bool, Vec3, Vec3, Vec3)>);

/// One material per sprite sheet image, shared by every layer using it.
#[derive(Resource, Default)]
struct SpriteMaterials(HashMap<AssetId<Image>, Handle<StandardMaterial>>);

#[derive(Resource)]
pub struct BlobShadowAssets {
    mesh: Handle<Mesh>,
    material: Handle<StandardMaterial>,
}

impl FromWorld for BlobShadowAssets {
    fn from_world(world: &mut World) -> Self {
        let texture = world.resource_mut::<Assets<Image>>().add(radial_gradient(32));
        let material = world.resource_mut::<Assets<StandardMaterial>>().add(StandardMaterial {
            base_color: Color::srgba(0.0, 0.0, 0.05, 0.55),
            base_color_texture: Some(texture),
            alpha_mode: AlphaMode::Blend,
            unlit: true,
            ..default()
        });
        let mesh = world
            .resource_mut::<Assets<Mesh>>()
            .add(Plane3d::default().mesh().size(1.0, 1.0));
        Self { mesh, material }
    }
}

/// RO-style soft round shadow under a character (spawn as a child). `radius` is for a sprite at
/// full size, before [`SPRITE_SCALE`].
pub fn blob_shadow(assets: &BlobShadowAssets, radius: f32) -> impl Bundle {
    let width = radius * 2.0 * SPRITE_SCALE;
    (
        Name::new("Blob Shadow"),
        Mesh3d(assets.mesh.clone()),
        MeshMaterial3d(assets.material.clone()),
        Transform::from_xyz(0.0, 0.012, 0.0).with_scale(Vec3::new(width, 1.0, width)),
        NotShadowCaster,
    )
}

/// Animations that [`locomotion_animation`] may replace; anything else (attack, dead) plays out.
const LOCOMOTION: [&str; 4] = ["idle", "walk", "stance", "cast"];

/// Walk when the simulation moved the unit this step, otherwise its rest animation ("idle").
/// One-off animations (attack, hurt) hand back once finished; "dead" and "sit" stay until
/// whoever started them ends them.
fn locomotion_animation(
    mut query: Query<(&SimPosition, &mut SpriteAnimation, Option<&RestAnimation>), Without<AnimationLocked>>,
) {
    for (pos, mut anim, rest) in &mut query {
        let one_off_done = anim.finished && !matches!(anim.name.as_str(), "dead" | "sit");
        if one_off_done || LOCOMOTION.contains(&anim.name.as_str()) {
            let moving = pos.current != pos.previous;
            anim.play(if moving { "walk" } else { rest.map_or("idle", |r| r.0) });
        }
    }
}

fn advance_animations(
    time: Res<Time>,
    sheets: Res<Assets<SpriteSheet>>,
    // A unit held by a hit stop keeps its frame.
    mut characters: Query<(&mut SpriteAnimation, &BodySheet), (Without<AnimationLocked>, Without<HitStop>)>,
) {
    for (mut anim, body) in &mut characters {
        let Some(sheet) = sheets.get(&body.0) else {
            continue;
        };
        if anim.finished {
            continue;
        }
        let Some(def) = sheet.animation(&anim.name) else {
            // The sheet doesn't have it (e.g. no "hurt"): treat it as instantly done.
            anim.finished = true;
            continue;
        };
        let frame_time = 1.0 / def.fps.max(0.01);
        let count = def.frame_count();
        anim.elapsed += time.delta_secs() * anim.speed;
        while anim.elapsed >= frame_time {
            anim.elapsed -= frame_time;
            if anim.frame + 1 < count {
                anim.frame += 1;
            } else if def.looping {
                anim.frame = 0;
            } else {
                anim.finished = true;
                anim.elapsed = 0.0;
                break;
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn draw_sprite_layers(
    mut commands: Commands,
    camera: Single<(&Transform, &CameraRig), With<MainCamera>>,
    characters: Query<(&SpriteAnimation, &Facing, &Children)>,
    mut layers: Query<(
        Entity,
        &SpriteLayer,
        &Mesh3d,
        &mut DrawnQuad,
        &mut SpriteQuad,
        &mut Visibility,
        Has<MeshMaterial3d<StandardMaterial>>,
        Has<MeshMaterial3d<crate::world_curve::CurvedMaterial>>,
    )>,
    sheets: Res<Assets<SpriteSheet>>,
    mut meshes: ResMut<Assets<Mesh>>,
    mut materials: ResMut<Assets<StandardMaterial>>,
    mut sprite_materials: ResMut<SpriteMaterials>,
) {
    let (camera_transform, rig) = *camera;
    let (right, up, toward_camera) = billboard_axes(camera_transform);

    for (anim, facing, children) in &characters {
        let view = view_direction(facing.0, rig.yaw);
        // Bodies first: heads and weapons are placed on the body frame.
        let mut head = None;
        let mut weapon = None;
        let mut body_mirrored = false;
        let mut body_frame = None;
        let mut shown_direction = view;
        for role in [LayerRole::Body, LayerRole::Head, LayerRole::Weapon] {
            for child in children.iter() {
                let Ok((entity, layer, mesh, mut drawn, mut quad, mut visibility, has_flat, has_curved)) =
                    layers.get_mut(child)
                else {
                    continue;
                };
                let has_material = has_flat || has_curved;
                if layer.role != role {
                    continue;
                }
                let Some(sheet) = sheets.get(&layer.sheet) else {
                    continue;
                };
                if !has_material {
                    let material = sprite_materials
                        .0
                        .entry(sheet.image.id())
                        .or_insert_with(|| materials.add(sprite_material(sheet.image.clone())))
                        .clone();
                    // The character may be gone by the time this applies (a level change).
                    commands.entity(entity).try_insert(MeshMaterial3d(material));
                }

                // Where an attached part's pivot goes on the body frame, relative to the character.
                let attach_origin = |key: &AttachKey, (body, ppu): (asset::Frame, f32)| {
                    let side = if body_mirrored { -1.0 } else { 1.0 };
                    let px = Vec2::new(key.x * side, body.pivot.y - key.y);
                    (right * px.x + up * px.y) / ppu
                };
                // A part's own image, mirrored with the body (and by its key's flip).
                let attached = |key: &AttachKey, col: u32| {
                    sheet.frame_at(layer.row_offset, col).map(|frame| asset::Shown {
                        frame,
                        mirrored: body_mirrored != key.flip,
                        direction: shown_direction,
                        head: None,
                        weapon: None,
                    })
                };
                let placed = match role {
                    LayerRole::Body => {
                        let Some(shown) = sheet.shown(&anim.name, anim.frame, view, layer.row_offset) else {
                            continue;
                        };
                        shown_direction = shown.direction;
                        body_mirrored = shown.mirrored;
                        body_frame = Some((shown.frame, sheet.pixels_per_unit));
                        head = shown.head;
                        weapon = shown.weapon;
                        Some((shown, Vec3::ZERO))
                    }
                    LayerRole::Head => {
                        let (Some(key), Some(body)) = (head, body_frame) else {
                            continue;
                        };
                        // A per-frame head image (e.g. bowed or lying) overrides the head's own frame.
                        let shown = match key.frame {
                            Some(col) => attached(&key, col),
                            None => sheet.shown(&anim.name, anim.frame, shown_direction, layer.row_offset),
                        };
                        // Nudge towards the camera so the head always draws over the body.
                        shown.map(|shown| (shown, attach_origin(&key, body) + toward_camera * 0.02))
                    }
                    LayerRole::Weapon => weapon.zip(body_frame).and_then(|(key, body)| {
                        let shown = attached(&key, key.frame?)?;
                        let depth = if key.behind { -0.02 } else { 0.03 };
                        Some((shown, attach_origin(&key, body) + toward_camera * depth))
                    }),
                };
                // Weapons only show on the frames that key one.
                let Some((shown, origin)) = placed else {
                    if role == LayerRole::Weapon {
                        visibility.set_if_neq(Visibility::Hidden);
                        drawn.0 = None;
                        quad.corners = [Vec3::ZERO; 4];
                    }
                    continue;
                };
                visibility.set_if_neq(Visibility::Inherited);

                let key = (shown.frame.rect, shown.mirrored, origin, right, up);
                if drawn.0 != Some(key) {
                    drawn.0 = Some(key);
                    let (corners, uvs) = sprite_quad(sheet, &shown, origin, right, up);
                    quad.corners = corners;
                    let _ = meshes.insert(mesh.id(), quad_mesh(corners, uvs));
                }
            }
        }
    }
}

/// Axes for upright billboards: (right, up, toward the camera).
///
/// A quad lying in the camera's plane leans back with the camera's pitch, so standing next to a
/// wall its top half goes into the wall and disappears. Instead quads stand vertical, turned to
/// the camera's heading, with "up" stretched by 1 / cos(pitch): seen from the camera they cover
/// exactly the same pixels as a camera-facing quad would. "Toward the camera" is level too, so
/// layers (body, head, weapon) stay in parallel upright planes.
pub fn billboard_axes(camera: &Transform) -> (Vec3, Vec3, Vec3) {
    let back = *camera.back();
    let level = Vec3::new(back.x, 0.0, back.z);
    // cos(pitch); clamped so a near top-down camera doesn't stretch sprites without bound.
    let cos_pitch = level.length().max(0.25);
    (*camera.right(), Vec3::Y / cos_pitch, level.normalize_or(Vec3::Z))
}

/// Alpha-masked, lit, double-sided material for pixel-art quads.
pub fn sprite_material(image: Handle<Image>) -> StandardMaterial {
    StandardMaterial {
        base_color_texture: Some(image),
        alpha_mode: AlphaMode::Mask(0.5),
        perceptual_roughness: 1.0,
        reflectance: 0.0,
        double_sided: true,
        cull_mode: None,
        ..default()
    }
}

fn empty_quad() -> Mesh {
    quad_mesh([Vec3::ZERO; 4], [[0.0, 0.0]; 4])
}

/// Corners and UVs of a camera-facing quad for one frame, with its pivot at `origin`.
fn sprite_quad(
    sheet: &SpriteSheet,
    shown: &asset::Shown,
    origin: Vec3,
    right: Vec3,
    up: Vec3,
) -> ([Vec3; 4], [[f32; 2]; 4]) {
    let frame = shown.frame;
    let (w, h) = (frame.rect.width(), frame.rect.height());
    // Corner offsets from the pivot in px, x right and y up.
    let (mut left, mut right_px) = (-frame.pivot.x, w - frame.pivot.x);
    let (bottom, top) = (frame.pivot.y - h, frame.pivot.y);
    let size = sheet.image_size;
    let (mut u0, mut u1) = (frame.rect.min.x / size.x, frame.rect.max.x / size.x);
    let (v_top, v_bottom) = (frame.rect.min.y / size.y, frame.rect.max.y / size.y);
    if shown.mirrored {
        (left, right_px) = (-right_px, -left);
        (u0, u1) = (u1, u0);
    }
    let corner = |x: f32, y: f32| origin + (right * x + up * y) / sheet.pixels_per_unit;
    (
        [
            corner(left, bottom),
            corner(right_px, bottom),
            corner(right_px, top),
            corner(left, top),
        ],
        [[u0, v_bottom], [u1, v_bottom], [u1, v_top], [u0, v_top]],
    )
}

/// A quad with the given corners (bottom-left, bottom-right, top-right, top-left) and normals
/// pointing straight up, so it is lit like the ground.
pub fn quad_mesh(positions: [Vec3; 4], uvs: [[f32; 2]; 4]) -> Mesh {
    Mesh::new(PrimitiveTopology::TriangleList, RenderAssetUsages::default())
        .with_inserted_attribute(Mesh::ATTRIBUTE_POSITION, positions.map(|p| p.to_array()).to_vec())
        .with_inserted_attribute(Mesh::ATTRIBUTE_NORMAL, vec![[0.0, 1.0, 0.0]; 4])
        .with_inserted_attribute(Mesh::ATTRIBUTE_UV_0, uvs.to_vec())
        .with_inserted_indices(Indices::U16(vec![0, 1, 2, 0, 2, 3]))
}
