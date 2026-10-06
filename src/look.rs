//! The HD-2D "look": post-processing and lighting values in one resource,
//! applied to the camera and lights whenever they change (F3 panel edits them live).

use bevy::{
    core_pipeline::tonemapping::Tonemapping,
    ecs::component::Mutable,
    post_process::{
        bloom::Bloom,
        dof::{DepthOfField, DepthOfFieldMode},
        effect_stack::Vignette,
    },
    prelude::*,
    render::view::{ColorGrading, ColorGradingGlobal, ColorGradingSection},
};
use serde::{Deserialize, Serialize};

use crate::camera::{update_camera_rig, MainCamera};

pub struct LookPlugin;

impl Plugin for LookPlugin {
    fn build(&self, app: &mut App) {
        app.init_resource::<LookSettings>()
            .insert_resource(ClearColor(Color::srgb(0.55, 0.68, 0.82)))
            .add_systems(
                Update,
                apply_look
                    .run_if(resource_changed::<LookSettings>)
                    .before(update_camera_rig),
            );
    }
}

/// Marks the level's main directional light.
#[derive(Component)]
pub struct Sun;

/// Marks decorative point lights whose intensity follows [`LookSettings::lamp_intensity`].
#[derive(Component)]
pub struct Lamp;

#[derive(Reflect, Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub enum Tonemapper {
    TonyMcMapface,
    AgX,
    AcesFitted,
    BlenderFilmic,
}

impl Tonemapper {
    pub const ALL: [Tonemapper; 4] = [
        Tonemapper::TonyMcMapface,
        Tonemapper::AgX,
        Tonemapper::AcesFitted,
        Tonemapper::BlenderFilmic,
    ];

    fn to_bevy(self) -> Tonemapping {
        match self {
            Tonemapper::TonyMcMapface => Tonemapping::TonyMcMapface,
            Tonemapper::AgX => Tonemapping::AgX,
            Tonemapper::AcesFitted => Tonemapping::AcesFitted,
            Tonemapper::BlenderFilmic => Tonemapping::BlenderFilmic,
        }
    }
}

/// Every tunable value of the scene's look. Colors are sRGB triples.
/// Missing fields deserialize to their defaults, so partial RON like `(bloom: 0.3)` is valid.
#[derive(Resource, Reflect, Clone, PartialEq, Debug, Serialize, Deserialize)]
#[reflect(Resource)]
#[serde(default)]
pub struct LookSettings {
    // Camera
    pub fov_deg: f32,
    pub pitch_deg: f32,
    pub default_distance: f32,

    // Post-processing (F6 toggles `post_enabled`)
    pub post_enabled: bool,
    pub tonemapper: Tonemapper,
    pub exposure: f32,
    pub saturation: f32,
    pub contrast: f32,
    pub temperature: f32,
    pub bloom: f32,
    /// Corner darkening strength; 0 disables it.
    pub vignette: f32,
    pub dof_enabled: bool,
    pub dof_bokeh: bool,
    pub dof_f_stops: f32,
    pub dof_max_blur_px: f32,
    pub fog_enabled: bool,
    pub fog_color: [f32; 3],
    pub fog_start: f32,
    pub fog_end: f32,

    // Lighting
    pub sun_illuminance: f32,
    pub sun_color: [f32; 3],
    pub sun_azimuth_deg: f32,
    pub sun_elevation_deg: f32,
    pub ambient_color: [f32; 3],
    pub ambient_brightness: f32,
    pub lamp_intensity: f32,
    pub lamp_color: [f32; 3],

    // Quality
    /// MSAA samples: 1 (off), 2 or 4.
    pub msaa_samples: u32,
    /// Sun shadow map size in texels (per cascade).
    pub shadow_map_size: usize,
    /// Point-light shadows render six extra views per lamp.
    pub lamp_shadows: bool,
}

impl Default for LookSettings {
    fn default() -> Self {
        Self {
            fov_deg: 22.0,
            pitch_deg: 40.0,
            default_distance: 46.0,

            post_enabled: true,
            tonemapper: Tonemapper::TonyMcMapface,
            exposure: 0.0,
            saturation: 1.05,
            contrast: 1.05,
            temperature: 0.03,
            bloom: 0.12,
            vignette: 0.4,
            dof_enabled: true,
            dof_bokeh: false,
            // Deliberately non-physical: a tiny f-number gives the miniature tilt-shift blur.
            dof_f_stops: 0.08,
            dof_max_blur_px: 12.0,
            fog_enabled: true,
            fog_color: [0.62, 0.72, 0.84],
            fog_start: 50.0,
            fog_end: 150.0,

            sun_illuminance: 7_000.0,
            sun_color: [1.0, 0.93, 0.8],
            sun_azimuth_deg: -135.0,
            sun_elevation_deg: 42.0,
            ambient_color: [0.65, 0.72, 0.95],
            ambient_brightness: 450.0,
            lamp_intensity: 250_000.0,
            lamp_color: [1.0, 0.72, 0.42],

            // Defaults hold 60 FPS on an integrated GPU; raise them on stronger hardware.
            msaa_samples: 1,
            shadow_map_size: 2048,
            lamp_shadows: false,
        }
    }
}

fn srgb(c: [f32; 3]) -> Color {
    Color::srgb(c[0], c[1], c[2])
}

impl LookSettings {
    pub fn sun_rotation(&self) -> Quat {
        Quat::from_euler(
            EulerRot::YXZ,
            self.sun_azimuth_deg.to_radians(),
            -self.sun_elevation_deg.to_radians(),
            0.0,
        )
    }
}

type CameraLookQuery<'w, 's> = Single<
    'w,
    's,
    (
        Entity,
        &'static mut Projection,
        &'static mut Tonemapping,
        &'static mut ColorGrading,
        Option<&'static mut Bloom>,
        Option<&'static mut DepthOfField>,
        Option<&'static mut DistanceFog>,
        Option<&'static mut Vignette>,
    ),
    With<MainCamera>,
>;

fn apply_look(
    mut commands: Commands,
    look: Res<LookSettings>,
    camera: CameraLookQuery,
    mut ambient: ResMut<GlobalAmbientLight>,
    mut shadow_map: ResMut<bevy::light::DirectionalLightShadowMap>,
    mut suns: Query<(&mut DirectionalLight, &mut Transform), With<Sun>>,
    mut lamps: Query<&mut PointLight, With<Lamp>>,
) {
    let (entity, mut projection, mut tonemapping, mut grading, bloom, dof, fog, vignette) =
        camera.into_inner();
    let post = look.post_enabled;

    if let Projection::Perspective(perspective) = &mut *projection {
        perspective.fov = look.fov_deg.to_radians();
    }

    commands.entity(entity).insert(match look.msaa_samples {
        0 | 1 => Msaa::Off,
        2 => Msaa::Sample2,
        _ => Msaa::Sample4,
    });
    if shadow_map.size != look.shadow_map_size {
        shadow_map.size = look.shadow_map_size;
    }

    *tonemapping = look.tonemapper.to_bevy();
    *grading = if post {
        ColorGrading::with_identical_sections(
            ColorGradingGlobal {
                exposure: look.exposure,
                temperature: look.temperature,
                ..default()
            },
            ColorGradingSection {
                saturation: look.saturation,
                contrast: look.contrast,
                ..default()
            },
        )
    } else {
        ColorGrading::default()
    };

    sync_component(&mut commands, entity, post, bloom, |b: &mut Bloom| {
        *b = Bloom {
            intensity: look.bloom,
            ..Bloom::NATURAL
        };
    });
    sync_component(
        &mut commands,
        entity,
        post && look.vignette > 0.0,
        vignette,
        |v: &mut Vignette| {
            v.intensity = look.vignette;
            v.radius = 0.85;
        },
    );
    sync_component(
        &mut commands,
        entity,
        post && look.dof_enabled,
        dof,
        |d: &mut DepthOfField| {
            d.mode = if look.dof_bokeh {
                DepthOfFieldMode::Bokeh
            } else {
                DepthOfFieldMode::Gaussian
            };
            d.aperture_f_stops = look.dof_f_stops;
            d.max_circle_of_confusion_diameter = look.dof_max_blur_px;
        },
    );
    sync_component(
        &mut commands,
        entity,
        post && look.fog_enabled,
        fog,
        |f: &mut DistanceFog| {
            f.color = srgb(look.fog_color);
            f.falloff = FogFalloff::Linear {
                start: look.fog_start,
                end: look.fog_end,
            };
        },
    );

    ambient.color = srgb(look.ambient_color);
    ambient.brightness = look.ambient_brightness;

    for (mut light, mut transform) in &mut suns {
        light.illuminance = look.sun_illuminance;
        light.color = srgb(look.sun_color);
        transform.rotation = look.sun_rotation();
    }
    for mut lamp in &mut lamps {
        lamp.intensity = look.lamp_intensity;
        lamp.color = srgb(look.lamp_color);
        lamp.shadow_maps_enabled = look.lamp_shadows;
    }
}

/// Inserts, updates or removes an optional camera effect so toggling it never resets other state.
fn sync_component<C>(
    commands: &mut Commands,
    entity: Entity,
    enabled: bool,
    existing: Option<Mut<C>>,
    write: impl FnOnce(&mut C),
) where
    C: Component<Mutability = Mutable> + Default,
{
    match (enabled, existing) {
        (true, Some(mut component)) => write(&mut *component),
        (true, None) => {
            let mut component = C::default();
            write(&mut component);
            commands.entity(entity).insert(component);
        }
        (false, Some(_)) => {
            commands.entity(entity).remove::<C>();
        }
        (false, None) => {}
    }
}
