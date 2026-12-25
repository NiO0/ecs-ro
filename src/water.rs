//! Water: ponds, streams, rivers and fountains (every mesh whose glTF material is named `water*`;
//! falling water, `waterfall*`, is an ordinary world material, see `world_curve.rs`).
//!
//! The shader (`assets/shaders/water.wgsl`) draws it after everything solid and looks the
//! finished picture up: through the surface at the bed, which fades into the water's own colour
//! with depth, and off the surface at what stands behind it, for the reflections. That costs one
//! copy of the picture, and only while water is in view.
//!
//! The level says how the water moves (`tools/levels/level.py::lake`): the second UV map holds the
//! current at each corner (x, z in units per second), and the vertex colour lacks red where it
//! churns to foam. Water without them is a calm pool.

use bevy::{
    asset::RenderAssetUsages,
    camera::visibility::NoFrustumCulling,
    gltf::GltfMaterialName,
    image::{ImageLoaderSettings, ImageSampler},
    light::NotShadowCaster,
    mesh::MeshVertexBufferLayoutRef,
    pbr::{MaterialPipeline, MaterialPipelineKey},
    prelude::*,
    render::render_resource::{AsBindGroup, RenderPipelineDescriptor, SpecializedMeshPipelineError},
    shader::ShaderRef,
};

use crate::look::LookSettings;
use crate::world_curve::{WorldCurve, plain_name, sync_strength};

pub struct WaterPlugin;

impl Plugin for WaterPlugin {
    fn build(&self, app: &mut App) {
        app.add_plugins(MaterialPlugin::<WaterMaterial>::default())
            .init_resource::<Water>()
            .add_systems(PostUpdate, (sync_water, pour_water).chain().after(sync_strength));
    }
}

const WATER_PREFIX: &str = "water";
/// Falling water, which isn't this material.
pub const WATERFALL_PREFIX: &str = "waterfall";

/// The sky on the water, as a share of the fog's colour (the horizon's).
const SKY: Vec3 = Vec3::new(0.62, 0.82, 1.0);

/// Whether a material (by its plain name) is the surface of water.
pub fn is_water(name: &str) -> bool {
    name.starts_with(WATER_PREFIX) && !name.starts_with(WATERFALL_PREFIX)
}

#[derive(Asset, AsBindGroup, Reflect, Debug, Clone, Default)]
#[bind_group_data(WaterKey)]
pub struct WaterMaterial {
    /// x: the world's bend (as in `CurveExtension::params`: they share a vertex shader). z: 1 =
    /// things are mirrored, 0 = only the sky.
    #[uniform(100)]
    pub params: Vec4,
    /// The room the view is in, as in `CurveExtension`.
    #[uniform(101)]
    pub room_min: Vec4,
    #[uniform(102)]
    pub room_max: Vec4,
    /// The sky's colour on the water.
    #[uniform(103)]
    pub sky: Vec4,
    /// Noises for ripples, foam and sparkles (`tools/levels/textures.py::ripples`).
    #[texture(104)]
    pub ripples: Handle<Image>,
    /// Shade every MSAA sample (SGSSAA).
    pub sample_shading: bool,
}

/// Which shader variant the water needs.
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub struct WaterKey {
    sample_shading: bool,
}

impl From<&WaterMaterial> for WaterKey {
    fn from(material: &WaterMaterial) -> Self {
        Self {
            sample_shading: material.sample_shading,
        }
    }
}

impl Material for WaterMaterial {
    fn vertex_shader() -> ShaderRef {
        "shaders/world_curve.wgsl".into()
    }

    fn fragment_shader() -> ShaderRef {
        "shaders/water.wgsl".into()
    }

    /// Drawn after the solid world, with a copy of the picture so far to look through and mirror.
    fn reads_view_transmission_texture(&self) -> bool {
        true
    }

    // The bed under it must be drawn too, and stay lit.
    fn enable_prepass() -> bool {
        false
    }

    fn enable_shadows() -> bool {
        false
    }

    fn specialize(
        _pipeline: &MaterialPipeline,
        descriptor: &mut RenderPipelineDescriptor,
        _layout: &MeshVertexBufferLayoutRef,
        key: MaterialPipelineKey<Self>,
    ) -> Result<(), SpecializedMeshPipelineError> {
        if key.bind_group_data.sample_shading
            && let Some(fragment) = descriptor.fragment.as_mut()
        {
            fragment.shader_defs.push("SAMPLE_SHADING".into());
        }
        Ok(())
    }
}

/// The one material all water shares.
#[derive(Resource)]
struct Water(Handle<WaterMaterial>);

impl FromWorld for Water {
    fn from_world(world: &mut World) -> Self {
        let ripples = world
            .resource::<AssetServer>()
            .load_builder()
            .with_settings(|settings: &mut ImageLoaderSettings| {
                // Numbers, not colours.
                settings.is_srgb = false;
                settings.sampler = ImageSampler::nearest();
                settings.asset_usage = RenderAssetUsages::RENDER_WORLD;
            })
            .load("textures/water_ripples.png");
        let material = WaterMaterial { ripples, ..default() };
        Self(world.resource_mut::<Assets<WaterMaterial>>().add(material))
    }
}

/// Keeps the water in step with the settings and the room the view is in.
fn sync_water(
    look: Res<LookSettings>,
    curve: Res<WorldCurve>,
    water: Res<Water>,
    mut materials: ResMut<Assets<WaterMaterial>>,
) {
    if !look.is_changed() && !curve.is_changed() {
        return;
    }
    let Some(mut material) = materials.get_mut(&water.0) else {
        return;
    };
    let [r, g, b] = look.fog_color;
    let sky = LinearRgba::from(Color::srgb(r, g, b)).to_vec3() * SKY;
    material.params = Vec4::new(curve.strength, 0.0, f32::from(look.water_reflections), 0.0);
    material.room_min = curve.room_min;
    material.room_max = curve.room_max;
    material.sky = sky.extend(1.0);
    material.sample_shading = curve.sample_shading;
}

/// Gives each new mesh of water its material. (Like the rest of the bent world it skips Bevy's
/// culling; `world_curve::skip_unseen` does that.)
fn pour_water(
    mut commands: Commands,
    new: Query<(Entity, &GltfMaterialName), With<MeshMaterial3d<StandardMaterial>>>,
    water: Res<Water>,
) {
    for (entity, name) in &new {
        if is_water(plain_name(&name.0)) {
            commands
                .entity(entity)
                .remove::<MeshMaterial3d<StandardMaterial>>()
                .insert((MeshMaterial3d(water.0.clone()), NoFrustumCulling, NotShadowCaster));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_surfaces_are_water() {
        assert!(is_water("water"));
        assert!(is_water("water_dark"));
        for name in ["waterfall_cut", "floor_ground", "sway_reeds", ""] {
            assert!(!is_water(name), "{name}");
        }
    }
}
