//! The curved world: the ground bends down away from the player along the view, like a giant
//! rolling log (the stylised "small world" look). It's purely visual. A vertex shader moves
//! where each vertex is *drawn*, while lighting, shadows, collision and the simulation keep the
//! real flat positions, so shadows still line up.
//!
//! Every world mesh's `StandardMaterial` is swapped for a [`CurvedMaterial`] with the same
//! settings plus the bend. Overlays that animate their own material opt out with [`Flat`].
//! Screen-space UI (names, HP bars, damage numbers) and mouse picking go through
//! [`WorldCurve::to_viewport`] / [`WorldCurve::bend`] so they stay on the bent world.
//!
//! The same materials darken everything outside a room while the player is inside a building
//! ([`RoomShade`], set by `interior.rs`): a faint glimpse right outside the walls, fading to black
//! with distance. The bend also straightens out indoors, so a room reads as a flat diorama.
//!
//! Materials named `sway_*` (grass tufts) also wave in the wind ([`Sway`]): each vertex moves by
//! how high it is above its blade's base, which the level stores in the mesh's second UV map
//! (`TEXCOORD_1.x`, units). Bases stay put and tips swing.
//!
//! Materials named `*_cut` (leaf cards, banners) are seen from both sides with the light they were
//! modelled with. Leaves (`leaf_*`, `pine*`) are lit as one soft mass: they take no shadow from
//! their own crown, only from what stands further off ([`LEAF_SHADOW_REACH`]). Falling water
//! (`waterfall*`) runs down a texel at a time; the surface of water (`water*`) has a material of
//! its own, see `water.rs`.
//!
//! Bevy leaves out what's off screen by where things really are, so it can't be used on the bent
//! world. [`skip_unseen`] does that for the level's own meshes, by where they're drawn.
//!
//! The same materials also carry SGSSAA (sparse-grid supersampling) for high-end machines: with
//! MSAA on, their fragment shader can run once per sample instead of once per pixel.

use bevy::{
    asset::RenderAssetUsages,
    camera::{
        primitives::{Aabb, Frustum, MeshAabb, Sphere},
        visibility::{NoFrustumCulling, VisibilitySystems},
    },
    gltf::GltfMaterialName,
    light::NotShadowCaster,
    mesh::MeshVertexBufferLayoutRef,
    mesh::{Indices, PrimitiveTopology, VertexAttributeValues},
    pbr::{ExtendedMaterial, MaterialExtension, MaterialExtensionKey, MaterialExtensionPipeline},
    platform::collections::HashMap,
    prelude::*,
    render::render_resource::{AsBindGroup, RenderPipelineDescriptor, SpecializedMeshPipelineError},
    shader::ShaderRef,
};

use crate::camera::MainCamera;
use crate::interior::CutAway;
use crate::look::LookSettings;
use crate::water::{WATERFALL_PREFIX, WaterMaterial, is_water};

pub struct WorldCurvePlugin;

impl Plugin for WorldCurvePlugin {
    fn build(&self, app: &mut App) {
        app.add_plugins(MaterialPlugin::<CurvedMaterial>::default())
            .init_resource::<WorldCurve>()
            .init_resource::<RoomShade>()
            .add_systems(PostUpdate, (sync_strength, bend_new_meshes).chain())
            .add_systems(
                PostUpdate,
                skip_unseen
                    .after(VisibilitySystems::UpdateFrusta)
                    .before(VisibilitySystems::VisibilityPropagate),
            );
    }
}

/// A `StandardMaterial` whose meshes are drawn on the curved world.
pub type CurvedMaterial = ExtendedMaterial<StandardMaterial, CurveExtension>;

#[derive(Asset, AsBindGroup, Reflect, Debug, Clone, Default)]
#[bind_group_data(CurveKey)]
pub struct CurveExtension {
    /// x: bend strength (units dropped per unit² of distance along the view). y: wind sway (how
    /// far a point 1 unit above its base swings; 0 for everything but `sway_*` materials).
    /// z: falling water, as pixels per texture repeat (0 = not water). w: how fast it falls
    /// (pixels per second).
    #[uniform(100)]
    pub params: Vec4,
    /// The room the view is in (`interior.rs`): xyz its lowest corner, w the distance outside it
    /// at which the world has faded to black.
    #[uniform(101)]
    pub room_min: Vec4,
    /// xyz the room's highest corner, w how far the view is indoors (0 = outdoors, no darkening).
    #[uniform(102)]
    pub room_max: Vec4,
    /// Leaves (all 0 for everything else). x: how far towards the sun they look for what shades
    /// them (units). y: how far sunlight wraps round to their shaded side.
    #[uniform(103)]
    pub foliage: Vec4,
    /// Shade every MSAA sample (SGSSAA).
    pub sample_shading: bool,
}

/// Which shader variant a curved material needs.
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub struct CurveKey {
    sample_shading: bool,
}

impl From<&CurveExtension> for CurveKey {
    fn from(extension: &CurveExtension) -> Self {
        Self {
            sample_shading: extension.sample_shading,
        }
    }
}

impl MaterialExtension for CurveExtension {
    fn vertex_shader() -> ShaderRef {
        "shaders/world_curve.wgsl".into()
    }

    fn fragment_shader() -> ShaderRef {
        "shaders/world_curve_fragment.wgsl".into()
    }

    fn specialize(
        _pipeline: &MaterialExtensionPipeline,
        descriptor: &mut RenderPipelineDescriptor,
        _layout: &MeshVertexBufferLayoutRef,
        key: MaterialExtensionKey<Self>,
    ) -> Result<(), SpecializedMeshPipelineError> {
        if key.bind_group_data.sample_shading
            && let Some(fragment) = descriptor.fragment.as_mut()
        {
            fragment.shader_defs.push("SAMPLE_SHADING".into());
        }
        Ok(())
    }
}

/// Triangles are split until no edge is longer than this (units), so big flat meshes (ground
/// planes, long walls) have enough vertices to bend smoothly.
const MAX_EDGE: f32 = 2.0;

/// Materials whose glTF name starts with this wave in the wind.
pub const SWAY_PREFIX: &str = "sway_";
/// Materials whose glTF name ends with this have see-through parts and no back: they keep their
/// normals on both sides.
pub const CUT_SUFFIX: &str = "_cut";
/// Materials whose glTF names start with these are the leaves of trees, bushes and hedges.
const LEAF_PREFIXES: [&str; 2] = ["leaf_", "pine"];
/// Leaves are only shaded by things at least this far away towards the sun (units): about as wide
/// as a tree's crown, so its leaves never throw hard shadows on each other.
const LEAF_SHADOW_REACH: f32 = 5.0;
/// How far sunlight wraps round a crown (0 = none, half of it falls dark).
const LEAF_WRAP: f32 = 0.2;
/// Waterfalls' textures are this many pixels tall (and wide, or a divisor of it).
const WATERFALL_TEXTURE: f32 = 128.0;
/// How fast waterfalls run (pixels per second, 32 to a unit).
const WATERFALL_SPEED: f32 = 110.0;
/// How far a point 1 unit above its base swings in the wind (it grows with height squared).
const SWAY: f32 = 0.16;

/// A wind-swayed mesh (grass). It casts no shadow (the shadow pass doesn't sway) and never
/// counts as an occluder.
#[derive(Component)]
pub struct Sway;

/// Keeps a mesh's own `StandardMaterial` (e.g. a ring whose colour is animated); it isn't bent.
#[derive(Component, Default)]
pub struct Flat;

/// The bend in effect (from [`LookSettings::world_curve`], flattened indoors), whether SGSSAA is
/// on, and the room shade every curved material carries.
#[derive(Resource, Default, Clone, Copy, Debug)]
pub struct WorldCurve {
    pub strength: f32,
    pub sample_shading: bool,
    pub room_min: Vec4,
    pub room_max: Vec4,
}

/// Darkens the world outside a box (a building's room) while `amount` > 0; see the module docs.
#[derive(Resource, Default, Clone, Copy, Debug, PartialEq)]
pub struct RoomShade {
    pub min: Vec3,
    pub max: Vec3,
    /// 0 = outdoors (nothing darkened) .. 1 = fully indoors.
    pub amount: f32,
}

/// Outside a room, the world is black this far from its walls.
const ROOM_FADE: f32 = 9.0;

impl WorldCurve {
    /// Where a world point is drawn on the bent world (the same maths as the shader): it drops by
    /// `strength · d²`, `d` being its distance along the view from the point the camera looks at
    /// on the ground.
    pub fn bend(&self, point: Vec3, camera: &GlobalTransform) -> Vec3 {
        if self.strength == 0.0 {
            return point;
        }
        let eye = camera.translation();
        let forward = *camera.forward();
        let flat = Vec2::new(forward.x, forward.z);
        if flat.length() < 1e-4 || forward.y > -1e-4 {
            return point;
        }
        let t = eye.y / -forward.y;
        let pivot = Vec2::new(eye.x, eye.z) + flat * t;
        let d = (point.xz() - pivot).dot(flat.normalize());
        point - Vec3::Y * (self.strength * d * d)
    }

    /// Whether any of a ball in the world may be on screen as drawn on the bent world. It errs
    /// towards yes: the bend can stretch the ball by no more than what is added to its radius, and
    /// what has sunk behind the horizon still counts.
    fn may_show(&self, frustum: &Frustum, camera: &GlobalTransform, center: Vec3, radius: f32) -> bool {
        let bent = self.bend(center, camera);
        let away = if self.strength > 0.0 {
            ((center.y - bent.y) / self.strength).max(0.0).sqrt()
        } else {
            0.0
        };
        let sphere = Sphere {
            center: bent.into(),
            radius: radius + self.strength * (2.0 * away * radius + radius * radius),
        };
        frustum.intersects_sphere(&sphere, false)
    }

    /// Screen position of a world point as drawn on the bent world.
    pub fn to_viewport(self, camera: &Camera, camera_transform: &GlobalTransform, point: Vec3) -> Option<Vec2> {
        camera
            .world_to_viewport(camera_transform, self.bend(point, camera_transform))
            .ok()
    }
}

/// A material's name without the `.001` Blender adds when another in the file has the same name
/// (two levels opened in one `.blend`).
pub fn plain_name(name: &str) -> &str {
    match name.rsplit_once('.') {
        Some((plain, number)) if number.len() == 3 && number.bytes().all(|b| b.is_ascii_digit()) => plain,
        _ => name,
    }
}

/// Whether a material (by its [`plain_name`]) is leaves, lit softly.
fn is_leaves(name: &str) -> bool {
    LEAF_PREFIXES.iter().any(|prefix| name.starts_with(prefix))
}

/// How far a shadow can reach out from what casts it (units): things this close to the view are
/// kept, so no shadow is missing its owner.
const SHADOW_REACH: f32 = 10.0;

/// A mesh of the level that is off screen (hidden by [`skip_unseen`], not by anything else).
#[derive(Component)]
pub(crate) struct OutOfSight;

/// Hides the level's meshes that can't be seen from here, nor throw a shadow into the view: most
/// of a big level, most of the time. Units keep their own sprites; a building's cut-away walls
/// have `interior.rs` in charge.
#[allow(clippy::type_complexity)]
fn skip_unseen(
    mut commands: Commands,
    camera: Single<(&GlobalTransform, &Frustum), With<MainCamera>>,
    curve: Res<WorldCurve>,
    mut meshes: Query<
        (
            Entity,
            &Aabb,
            &GlobalTransform,
            &mut Visibility,
            Has<OutOfSight>,
            Has<Sway>,
        ),
        (
            With<GltfMaterialName>,
            Or<(
                With<MeshMaterial3d<CurvedMaterial>>,
                With<MeshMaterial3d<WaterMaterial>>,
            )>,
            Without<CutAway>,
        ),
    >,
) {
    let (camera, frustum) = *camera;
    for (entity, aabb, transform, mut visibility, skipped, sway) in &mut meshes {
        let center = transform.transform_point(aabb.center.into());
        let radius = transform.radius_vec3a(aabb.half_extents) + if sway { 0.5 } else { SHADOW_REACH };
        let shows = curve.may_show(frustum, camera, center, radius);
        if shows == skipped {
            if shows {
                *visibility = Visibility::Inherited;
                commands.entity(entity).try_remove::<OutOfSight>();
            } else {
                *visibility = Visibility::Hidden;
                commands.entity(entity).try_insert(OutOfSight);
            }
        }
    }
}

/// Keeps every curved material's bend, room shade and SGSSAA in step with the settings. The
/// materials only change when something did (a look edit, or stepping in or out of a building).
pub fn sync_strength(
    look: Res<LookSettings>,
    room: Res<RoomShade>,
    mut curve: ResMut<WorldCurve>,
    mut materials: ResMut<Assets<CurvedMaterial>>,
) {
    let wanted = WorldCurve {
        strength: look.world_curve * (1.0 - room.amount),
        sample_shading: look.anti_aliasing.supersamples(),
        room_min: room.min.extend(ROOM_FADE),
        room_max: room.max.extend(room.amount),
    };
    if curve.strength == wanted.strength
        && curve.sample_shading == wanted.sample_shading
        && curve.room_min == wanted.room_min
        && curve.room_max == wanted.room_max
    {
        return;
    }
    *curve = wanted;
    for (_, material) in materials.iter_mut() {
        material.extension.params.x = wanted.strength;
        material.extension.sample_shading = wanted.sample_shading;
        material.extension.room_min = wanted.room_min;
        material.extension.room_max = wanted.room_max;
    }
}

/// Swaps each new world mesh's `StandardMaterial` for its curved twin (one per original
/// material). Bent meshes can move into view from outside the camera's flat frustum, so they
/// skip frustum culling (level meshes keep their bounds for occluder fading).
#[allow(clippy::type_complexity)]
fn bend_new_meshes(
    mut commands: Commands,
    unbent: Query<
        (
            Entity,
            &MeshMaterial3d<StandardMaterial>,
            &Mesh3d,
            Option<&Aabb>,
            Has<NoFrustumCulling>,
            Option<&GltfMaterialName>,
        ),
        Without<Flat>,
    >,
    standard: Res<Assets<StandardMaterial>>,
    mut meshes: ResMut<Assets<Mesh>>,
    mut curved: ResMut<Assets<CurvedMaterial>>,
    mut twins: Local<HashMap<AssetId<StandardMaterial>, Handle<CurvedMaterial>>>,
    mut finer: Local<HashMap<AssetId<Mesh>, Handle<Mesh>>>,
    (mut material_events, mut mesh_events): (
        MessageReader<AssetEvent<StandardMaterial>>,
        MessageReader<AssetEvent<Mesh>>,
    ),
    curve: Res<WorldCurve>,
) {
    // A reloaded level (its .glb saved again, see `level`) keeps its materials' and meshes' ids
    // with new contents: their twins and finer copies must be made again.
    for event in material_events.read() {
        if let AssetEvent::Modified { id } | AssetEvent::Removed { id } = event {
            twins.remove(id);
        }
    }
    for event in mesh_events.read() {
        if let AssetEvent::Modified { id } | AssetEvent::Removed { id } = event {
            finer.remove(id);
        }
    }
    for (entity, material, mesh, aabb, unculled, name) in &unbent {
        let Some(base) = standard.get(&material.0) else {
            continue; // still loading: try again next frame
        };
        let named = name.map_or("", |name| plain_name(&name.0));
        if is_water(named) {
            continue; // see `water.rs`
        }
        let sway = named.starts_with(SWAY_PREFIX);
        let water = if named.starts_with(WATERFALL_PREFIX) {
            Vec2::new(WATERFALL_TEXTURE, WATERFALL_SPEED)
        } else {
            Vec2::ZERO
        };
        let twin = twins
            .entry(material.0.id())
            .or_insert_with(|| {
                let mut base = base.clone();
                if sway || named.ends_with(CUT_SUFFIX) {
                    // Blades and leaves are seen from both sides (no culling) but keep the normal they were
                    // given: double_sided would flip it on the back, darkening half the tuft.
                    base.double_sided = false;
                    base.cull_mode = None;
                }
                curved.add(CurvedMaterial {
                    base,
                    extension: CurveExtension {
                        params: Vec4::new(curve.strength, if sway { SWAY } else { 0.0 }, water.x, water.y),
                        room_min: curve.room_min,
                        room_max: curve.room_max,
                        foliage: if is_leaves(named) {
                            Vec4::new(LEAF_SHADOW_REACH, LEAF_WRAP, 0.0, 0.0)
                        } else {
                            Vec4::ZERO
                        },
                        sample_shading: curve.sample_shading,
                    },
                })
            })
            .clone();
        let mut entity = commands.entity(entity);
        entity
            .remove::<MeshMaterial3d<StandardMaterial>>()
            .insert((MeshMaterial3d(twin), NoFrustumCulling));
        if sway {
            entity.insert((Sway, NotShadowCaster));
        }
        // Big static meshes get a finer copy (shared by every entity using the same mesh).
        if !unculled {
            let fine = finer.entry(mesh.0.id()).or_insert_with(|| {
                meshes
                    .get(&mesh.0)
                    .and_then(|m| subdivide(m, MAX_EDGE))
                    .map_or_else(|| mesh.0.clone(), |m| meshes.add(m))
            });
            if *fine != mesh.0 {
                entity.insert(Mesh3d(fine.clone()));
            }
        }
        // Static level meshes keep bounds for occluder fading; sprites and icons (already unculled,
        // with meshes rebuilt every frame) never had any and must not get stale ones.
        if aabb.is_none()
            && !unculled
            && let Some(bounds) = meshes.get(&mesh.0).and_then(|m| m.compute_aabb())
        {
            entity.insert(bounds);
        }
    }
    // Forget twins whose original material or mesh is gone (e.g. after leaving a level).
    twins.retain(|id, _| standard.contains(*id));
    finer.retain(|id, _| meshes.contains(*id));
}

/// A copy of a triangle mesh with every triangle cut into a grid of smaller ones, so no edge is
/// longer than `max_edge`; attributes are interpolated. `None` if it's already fine enough or
/// has attributes this doesn't know (then the original is kept).
pub fn subdivide(mesh: &Mesh, max_edge: f32) -> Option<Mesh> {
    if mesh.primitive_topology() != PrimitiveTopology::TriangleList {
        return None;
    }
    let known = [
        Mesh::ATTRIBUTE_POSITION.id,
        Mesh::ATTRIBUTE_NORMAL.id,
        Mesh::ATTRIBUTE_UV_0.id,
        Mesh::ATTRIBUTE_TANGENT.id,
        Mesh::ATTRIBUTE_COLOR.id,
    ];
    if mesh.attributes().any(|(attribute, _)| !known.contains(&attribute.id)) {
        return None;
    }
    let Some(VertexAttributeValues::Float32x3(positions)) = mesh.attribute(Mesh::ATTRIBUTE_POSITION) else {
        return None;
    };
    let indices: Vec<usize> = match mesh.indices() {
        Some(indices) => indices.iter().collect(),
        None => (0..positions.len()).collect(),
    };
    let pos = |i: usize| Vec3::from(positions[i]);
    let longest = indices
        .as_chunks::<3>()
        .0
        .iter()
        .map(|t| {
            pos(t[0])
                .distance(pos(t[1]))
                .max(pos(t[1]).distance(pos(t[2])))
                .max(pos(t[2]).distance(pos(t[0])))
        })
        .fold(0.0, f32::max);
    if longest <= max_edge {
        return None;
    }

    // Per output vertex: (triangle's three source vertices, barycentric weights).
    let mut sources: Vec<([usize; 3], [f32; 3])> = Vec::new();
    let mut out_indices: Vec<u32> = Vec::new();
    for tri in indices.as_chunks::<3>().0 {
        let [a, b, c] = *tri;
        let edge = pos(a)
            .distance(pos(b))
            .max(pos(b).distance(pos(c)))
            .max(pos(c).distance(pos(a)));
        let n = (edge / max_edge).ceil().max(1.0) as usize;
        let base = sources.len() as u32;
        // Grid point (i, j): A + (B - A)·i/n + (C - A)·j/n, rows of decreasing length.
        let index = |i: usize, j: usize| base + (j * (n + 1) - j * (j.saturating_sub(1)) / 2 + i) as u32;
        for j in 0..=n {
            for i in 0..=(n - j) {
                let (wb, wc) = (i as f32 / n as f32, j as f32 / n as f32);
                sources.push(([a, b, c], [1.0 - wb - wc, wb, wc]));
            }
        }
        for j in 0..n {
            for i in 0..(n - j) {
                out_indices.extend([index(i, j), index(i + 1, j), index(i, j + 1)]);
                if i + j + 1 < n {
                    out_indices.extend([index(i + 1, j), index(i + 1, j + 1), index(i, j + 1)]);
                }
            }
        }
    }

    let mut fine = Mesh::new(PrimitiveTopology::TriangleList, RenderAssetUsages::default());
    for (attribute, values) in mesh.attributes() {
        let blend = |get: &dyn Fn(usize) -> Vec4| -> Vec<Vec4> {
            sources
                .iter()
                .map(|(v, w)| get(v[0]) * w[0] + get(v[1]) * w[1] + get(v[2]) * w[2])
                .collect()
        };
        let values = match values {
            VertexAttributeValues::Float32x2(v) => VertexAttributeValues::Float32x2(
                blend(&|i| Vec4::new(v[i][0], v[i][1], 0.0, 0.0))
                    .iter()
                    .map(|b| [b.x, b.y])
                    .collect(),
            ),
            VertexAttributeValues::Float32x3(v) => {
                let normals = attribute.id == Mesh::ATTRIBUTE_NORMAL.id;
                VertexAttributeValues::Float32x3(
                    blend(&|i| Vec4::new(v[i][0], v[i][1], v[i][2], 0.0))
                        .iter()
                        .map(|b| {
                            let b = if normals {
                                b.truncate().normalize_or_zero()
                            } else {
                                b.truncate()
                            };
                            b.to_array()
                        })
                        .collect(),
                )
            }
            VertexAttributeValues::Float32x4(v) => {
                VertexAttributeValues::Float32x4(blend(&|i| Vec4::from(v[i])).iter().map(|b| b.to_array()).collect())
            }
            _ => return None,
        };
        fine.insert_attribute(*attribute, values);
    }
    fine.insert_indices(Indices::U32(out_indices));
    Some(fine)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn subdividing_keeps_the_shape_and_shortens_edges() {
        let plane = Plane3d::default().mesh().size(10.0, 4.0).build();
        let fine = subdivide(&plane, 2.0).expect("needs splitting");
        let Some(VertexAttributeValues::Float32x3(positions)) = fine.attribute(Mesh::ATTRIBUTE_POSITION) else {
            panic!("positions");
        };
        let indices: Vec<usize> = fine.indices().unwrap().iter().collect();
        let p = |i: usize| Vec3::from(positions[i]);
        for t in indices.as_chunks::<3>().0 {
            for (a, b) in [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])] {
                assert!(p(a).distance(p(b)) <= 2.0 + 1e-4);
            }
            // Same winding as the plane: normals still face up.
            assert!((p(t[1]) - p(t[0])).cross(p(t[2]) - p(t[0])).y > 0.0);
        }
        // Covers the same area: 10 x 4.
        let area: f32 = indices
            .as_chunks::<3>()
            .0
            .iter()
            .map(|t| (p(t[1]) - p(t[0])).cross(p(t[2]) - p(t[0])).length() / 2.0)
            .sum();
        assert!((area - 40.0).abs() < 1e-3, "area {area}");
        assert!(subdivide(&Plane3d::default().mesh().size(1.0, 1.0).build(), 2.0).is_none());
    }

    #[test]
    fn blenders_copy_numbers_are_ignored() {
        assert_eq!(plain_name("leaf_green_cut.001"), "leaf_green_cut");
        assert_eq!(plain_name("leaf_green_cut"), "leaf_green_cut");
        assert_eq!(plain_name("sway.grass"), "sway.grass");
        assert_eq!(plain_name("wood.12"), "wood.12");
    }

    #[test]
    fn only_leaves_are_lit_as_leaves() {
        for name in ["leaf_green", "leaf_rose_cut", "pine", "pine_cut"] {
            assert!(is_leaves(name), "{name}");
        }
        for name in ["bark", "ivy_cut", "fringe_cut", "sway_grass_tall", "planks", ""] {
            assert!(!is_leaves(name), "{name}");
        }
    }

    /// Everything that lands on the screen must count as showing, wherever it is; and what's far
    /// off must not, or nothing is saved.
    #[test]
    fn what_is_on_screen_is_never_skipped() {
        use bevy::camera::CameraProjection;
        let curve = WorldCurve {
            strength: 0.006,
            ..default()
        };
        let lens = PerspectiveProjection {
            fov: 0.5,
            aspect_ratio: 16.0 / 9.0,
            ..default()
        };
        let camera = GlobalTransform::from(Transform::from_xyz(3.0, 42.0, 36.0).looking_at(Vec3::ZERO, Vec3::Y));
        let frustum = lens.compute_frustum(&camera);
        let to_clip = lens.get_clip_from_view() * camera.to_matrix().inverse();
        let on_screen = |p: Vec3| {
            let clip = to_clip * curve.bend(p, &camera).extend(1.0);
            clip.w > 0.0 && clip.x.abs() < clip.w && clip.y.abs() < clip.w
        };
        let (mut seen, mut shown) = (0, 0);
        for x in (-80..=80).step_by(4) {
            for z in (-120..=80).step_by(4) {
                let center = Vec3::new(x as f32, 2.0, z as f32);
                for radius in [0.5, 4.0, 12.0] {
                    let shows = curve.may_show(&frustum, &camera, center, radius);
                    let edges = [Vec3::ZERO, Vec3::X, -Vec3::X, Vec3::Y, -Vec3::Y, Vec3::Z, -Vec3::Z];
                    if edges.iter().any(|&e| on_screen(center + e * radius)) {
                        seen += 1;
                        assert!(shows, "skipped the ball at {center} of radius {radius}");
                    }
                    shown += usize::from(shows);
                }
            }
        }
        assert!(seen > 50, "{seen}");
        assert!(2 * shown < 3 * seen, "{shown} kept for {seen} on screen");
        // Off to the side, and behind the camera.
        for away in [Vec3::X * 90.0, -Vec3::X * 90.0, Vec3::Z * 70.0] {
            assert!(!curve.may_show(&frustum, &camera, away, 5.0), "{away}");
        }
    }

    #[test]
    fn the_point_in_view_stays_and_the_distance_drops() {
        let curve = WorldCurve {
            strength: 0.01,
            ..default()
        };
        // A camera 10 up and 10 back (south), looking at the origin.
        let camera = GlobalTransform::from(Transform::from_xyz(0.0, 10.0, 10.0).looking_at(Vec3::ZERO, Vec3::Y));
        assert!(curve.bend(Vec3::ZERO, &camera).abs_diff_eq(Vec3::ZERO, 1e-4));
        // 10 units further north drops by 0.01 · 10² = 1.
        let far = curve.bend(Vec3::new(0.0, 0.0, -10.0), &camera);
        assert!((far.y + 1.0).abs() < 1e-4, "{far}");
        // Sideways (across the view) doesn't bend: it's a cylinder, not a sphere.
        let side = curve.bend(Vec3::new(8.0, 0.0, 0.0), &camera);
        assert!(side.y.abs() < 1e-4, "{side}");
        let flat = WorldCurve::default();
        assert_eq!(
            flat.bend(Vec3::new(3.0, 1.0, -40.0), &camera),
            Vec3::new(3.0, 1.0, -40.0)
        );
    }
}
