//! The HD-2D "look": post-processing and lighting values in one resource,
//! applied to the camera and lights whenever they change (F3 panel edits them live).

use bevy::asset::io::embedded::EmbeddedAssetRegistry;
use bevy::{
    anti_alias::{
        fxaa::Fxaa,
        smaa::{Smaa, SmaaPreset},
    },
    core_pipeline::{prepass::DepthPrepass, tonemapping::Tonemapping},
    ecs::component::Mutable,
    light::{CascadeShadowConfig, CascadeShadowConfigBuilder, ShadowFilteringMethod},
    post_process::{
        bloom::Bloom,
        dof::{DepthOfField, DepthOfFieldMode},
        effect_stack::Vignette,
    },
    prelude::*,
    render::view::{ColorGrading, ColorGradingGlobal, ColorGradingSection},
};
use serde::{Deserialize, Serialize};
use std::path::Path;

use crate::camera::{CameraRig, MainCamera, update_camera_rig};

pub struct LookPlugin;

impl Plugin for LookPlugin {
    fn build(&self, app: &mut App) {
        // Our depth of field shader (a sharp zone around the focus; see the shader's header)
        // stands in for Bevy's: registered under the path Bevy loads it from, after Bevy's own
        // plugins have registered theirs and before the render pipelines load it.
        if let Some(registry) = app.world().get_resource::<EmbeddedAssetRegistry>() {
            registry.insert_asset(
                "assets/shaders/depth_of_field.wgsl".into(),
                Path::new("bevy_post_process/dof/dof.wgsl"),
                include_bytes!("../assets/shaders/depth_of_field.wgsl").as_slice(),
            );
        }
        app.init_resource::<LookSettings>()
            // The alpha is how far off it is, for water's reflections (see water.wgsl).
            .insert_resource(ClearColor(Color::srgba(0.55, 0.68, 0.82, 1000.0)))
            .add_systems(
                Update,
                apply_look
                    // Also when a level brings its own sun or lamps.
                    .run_if(
                        resource_changed::<LookSettings>
                            .or_else(any_match_filter::<Added<Sun>>)
                            .or_else(any_match_filter::<Added<Lamp>>),
                    )
                    .before(update_camera_rig),
            )
            .add_systems(Update, fit_sun_shadows.after(update_camera_rig));
    }
}

/// Marks the level's main directional light.
#[derive(Component)]
pub struct Sun;

/// Edge smoothing. SMAA and FXAA work on the finished image; MSAA samples geometry edges more
/// finely (pixel-art textures and sprites stay untouched by all of them except FXAA, which
/// softens a little). The SGSSAA modes add sparse-grid supersampling on top of MSAA: every
/// sample is shaded, which also smooths sprite outlines and texture detail (high-end machines).
#[derive(Reflect, Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub enum AntiAliasing {
    Off,
    Fxaa,
    Smaa,
    Msaa2,
    Msaa4,
    Msaa2Sgssaa,
    Msaa4Sgssaa,
}

impl AntiAliasing {
    pub const ALL: [AntiAliasing; 7] = [
        AntiAliasing::Off,
        AntiAliasing::Fxaa,
        AntiAliasing::Smaa,
        AntiAliasing::Msaa2,
        AntiAliasing::Msaa4,
        AntiAliasing::Msaa2Sgssaa,
        AntiAliasing::Msaa4Sgssaa,
    ];

    pub fn label(self) -> &'static str {
        match self {
            AntiAliasing::Off => "Off",
            AntiAliasing::Fxaa => "FXAA",
            AntiAliasing::Smaa => "SMAA",
            AntiAliasing::Msaa2 => "MSAA 2x",
            AntiAliasing::Msaa4 => "MSAA 4x",
            AntiAliasing::Msaa2Sgssaa => "MSAA 2x + SGSSAA (high end)",
            AntiAliasing::Msaa4Sgssaa => "MSAA 4x + SGSSAA (high end)",
        }
    }

    /// Whether world materials shade every MSAA sample.
    pub fn supersamples(self) -> bool {
        matches!(self, AntiAliasing::Msaa2Sgssaa | AntiAliasing::Msaa4Sgssaa)
    }
}

/// A level's lamp. It casts shadows if the level says so, or all do with
/// [`LookSettings::lamp_shadows`].
#[derive(Component)]
pub struct Lamp {
    pub shadows: bool,
}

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

/// Whether frames wait for the display's refresh. Auto keeps vsync when the frame limit divides
/// the refresh rate (even frames, no tearing) and turns it off otherwise (still even, see
/// pacing.rs).
#[derive(Reflect, Clone, Copy, PartialEq, Eq, Debug, Serialize, Deserialize)]
pub enum Vsync {
    Auto,
    On,
    Off,
}

impl Vsync {
    pub const ALL: [Vsync; 3] = [Vsync::Auto, Vsync::On, Vsync::Off];
}

/// Every tunable value of the scene's look. Colors are sRGB triples.
/// Missing fields deserialize to their defaults, so partial RON like `(bloom: 0.3)` is valid.
#[derive(Resource, Reflect, Clone, PartialEq, Debug, Serialize, Deserialize)]
#[reflect(Resource)]
#[serde(default)]
pub struct LookSettings {
    // Camera
    /// Vertical field of view. Narrow (telephoto) keeps shapes undistorted near the screen
    /// edges; the camera moves back to keep the same framing.
    pub fov_deg: f32,
    pub pitch_deg: f32,
    /// How strongly the world bends away along the view (0 = flat); see world_curve.rs.
    pub world_curve: f32,
    /// How much of the world is in view at the start: the visible height (world units) around
    /// the player. The mouse wheel zooms this.
    pub view_height: f32,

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
    /// Everything within this view depth (world units) of the focus is fully sharp; the blur
    /// grows only beyond it. About 5 keeps the player's surroundings crisp.
    pub dof_sharp_zone: f32,
    pub fog_enabled: bool,
    pub fog_color: [f32; 3],
    /// Fog distances measured beyond the player (so zooming or a narrow lens never fogs them).
    pub fog_start: f32,
    pub fog_end: f32,

    // Lighting
    pub sun_illuminance: f32,
    pub sun_color: [f32; 3],
    pub sun_azimuth_deg: f32,
    pub sun_elevation_deg: f32,
    pub ambient_color: [f32; 3],
    pub ambient_brightness: f32,

    // Quality
    pub anti_aliasing: AntiAliasing,
    /// Sun shadow map size in texels (per cascade).
    pub shadow_map_size: usize,
    /// Point-light shadows render six extra views per lamp.
    pub lamp_shadows: bool,
    pub sun_shadows: bool,
    /// Sun shadow cascades (1–4) over the visible ground: each one renders every shadow caster
    /// again, so one is much cheaper; more give sharper shadows near the bottom of the screen.
    pub shadow_cascades: usize,
    /// Smooth shadow edges (9-tap Gaussian); off = cheap hardware 2x2 filtering.
    pub soft_shadows: bool,
    /// Draw depth first so every pixel is shaded once, however many surfaces overlap it.
    pub depth_prepass: bool,
    /// Water mirrors what stands around it (`water.rs`); off, only the sky.
    pub water_reflections: bool,

    // Frame pacing (pacing.rs)
    /// Frames per second to hold to; 0 = the display's refresh rate.
    pub frame_limit: u32,
    pub vsync: Vsync,
}

impl Default for LookSettings {
    fn default() -> Self {
        Self {
            fov_deg: 12.0,
            pitch_deg: 40.0,
            world_curve: 0.006,
            view_height: 17.9,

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
            dof_sharp_zone: 5.0,
            fog_enabled: true,
            fog_color: [0.62, 0.72, 0.84],
            fog_start: 4.0,
            fog_end: 104.0,

            // The sun stands behind the camera's left shoulder, so the walls people see are lit,
            // and the shade is bright: the soft daylight of the classic maps.
            sun_illuminance: 7_000.0,
            sun_color: [1.0, 0.94, 0.83],
            sun_azimuth_deg: -35.0,
            sun_elevation_deg: 52.0,
            ambient_color: [0.80, 0.84, 1.0],
            ambient_brightness: 1_000.0,

            // Defaults hold 60 FPS on an integrated GPU; raise them on stronger hardware.
            anti_aliasing: AntiAliasing::Smaa,
            shadow_map_size: 2048,
            lamp_shadows: false,
            sun_shadows: true,
            shadow_cascades: 1,
            soft_shadows: true,
            depth_prepass: false,
            water_reflections: true,

            frame_limit: 0,
            vsync: Vsync::Auto,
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

pub fn apply_look(
    mut commands: Commands,
    look: Res<LookSettings>,
    camera: CameraLookQuery,
    mut ambient: ResMut<GlobalAmbientLight>,
    mut shadow_map: ResMut<bevy::light::DirectionalLightShadowMap>,
    mut suns: Query<(&mut DirectionalLight, &mut Transform), With<Sun>>,
    mut lamps: Query<(&Lamp, &mut PointLight)>,
) {
    let (entity, mut projection, mut tonemapping, mut grading, bloom, dof, fog, vignette) = camera.into_inner();
    let post = look.post_enabled;

    if let Projection::Perspective(perspective) = &mut *projection {
        perspective.fov = look.fov_deg.to_radians();
    }

    commands.entity(entity).insert(if look.soft_shadows {
        ShadowFilteringMethod::Gaussian
    } else {
        ShadowFilteringMethod::Hardware2x2
    });
    if look.depth_prepass {
        commands.entity(entity).insert(DepthPrepass);
    } else {
        commands.entity(entity).remove::<DepthPrepass>();
    }
    let (msaa, fxaa, smaa) = match look.anti_aliasing {
        AntiAliasing::Off => (Msaa::Off, false, false),
        AntiAliasing::Fxaa => (Msaa::Off, true, false),
        AntiAliasing::Smaa => (Msaa::Off, false, true),
        AntiAliasing::Msaa2 | AntiAliasing::Msaa2Sgssaa => (Msaa::Sample2, false, false),
        AntiAliasing::Msaa4 | AntiAliasing::Msaa4Sgssaa => (Msaa::Sample4, false, false),
    };
    commands.entity(entity).insert(msaa);
    if fxaa {
        commands.entity(entity).insert(Fxaa::default());
    } else {
        commands.entity(entity).remove::<Fxaa>();
    }
    if smaa {
        commands.entity(entity).insert(Smaa {
            preset: SmaaPreset::High,
        });
    } else {
        commands.entity(entity).remove::<Smaa>();
    }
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
            // Carries the sharp zone to our shader (see assets/shaders/depth_of_field.wgsl).
            d.max_depth = look.dof_sharp_zone;
        },
    );
    sync_component(
        &mut commands,
        entity,
        post && look.fog_enabled,
        fog,
        |f: &mut DistanceFog| {
            f.color = srgb(look.fog_color);
            // Measured from the camera here; the camera rig moves it to start beyond the player.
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
        light.shadow_maps_enabled = look.sun_shadows;
        light.color = srgb(look.sun_color);
        transform.rotation = look.sun_rotation();
    }
    for (lamp, mut light) in &mut lamps {
        light.shadow_maps_enabled = lamp.shadows || look.lamp_shadows;
    }
}

/// Fits the sun's shadow maps to the ground the camera can see, following the zoom.
///
/// Cascade distances are measured from the camera, which hangs 14–90 units away from the player.
/// A fixed range would either spend the shadow map on empty air in front of the camera or lose
/// the shadows when zoomed out; fitted, one cascade gives sharp shadows for a single shadow pass.
fn fit_sun_shadows(
    mut commands: Commands,
    look: Res<LookSettings>,
    rig: Single<&CameraRig, With<MainCamera>>,
    suns: Query<Entity, With<Sun>>,
    new_suns: Query<(), Added<Sun>>,
    mut fitted: Local<Option<(f32, f32, usize)>>,
) {
    let cascades = look.shadow_cascades.clamp(1, 4);
    let unchanged = fitted.is_some_and(|(distance, pitch, count)| {
        (distance - rig.distance).abs() < 1.0 && (pitch - rig.pitch).abs() < 0.02 && count == cascades
    });
    if unchanged && new_suns.is_empty() {
        return;
    }
    *fitted = Some((rig.distance, rig.pitch, cascades));
    let config = sun_cascades(rig.distance, rig.pitch, look.fov_deg.to_radians(), cascades);
    for sun in &suns {
        commands.entity(sun).insert(config.clone());
    }
}

/// Cascades covering the visible ground for a camera `camera_distance` from the player, `pitch`
/// above the horizon with a vertical field of view `fov` (all angles in radians). The screen's
/// bottom and top edges meet the ground at the near and far ends; the margins cover tall
/// objects and shadows cast from just off screen. At flat angles the far end would run to the horizon,
/// so it stops at 250 units, or further out if the camera itself hangs far away (a narrow FOV).
pub fn sun_cascades(camera_distance: f32, pitch: f32, fov: f32, cascades: usize) -> CascadeShadowConfig {
    let height = camera_distance * pitch.sin();
    let bottom_edge = (pitch + fov / 2.0).min(1.55);
    let top_edge = (pitch - fov / 2.0).max(0.08);
    let near = (height / bottom_edge.sin() * 0.85 - 2.0).max(1.0);
    let far = (height / top_edge.sin() * 1.15 + 6.0).min((camera_distance * 1.5).max(250.0));
    CascadeShadowConfigBuilder {
        num_cascades: cascades,
        minimum_distance: near,
        first_cascade_far_bound: if cascades == 1 { far } else { near + (far - near) * 0.4 },
        maximum_distance: far,
        ..default()
    }
    .build()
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::camera::{VIEW_HEIGHT_MAX, VIEW_HEIGHT_MIN, distance_for};

    /// Building the cascades panics if their far end isn't beyond the near one.
    #[test]
    fn the_sun_has_shadows_at_every_setting_of_the_look_panel() {
        for fov_deg in 6..=60 {
            for pitch_deg in 15..=75 {
                for view_height in [VIEW_HEIGHT_MIN, 14.0, VIEW_HEIGHT_MAX] {
                    let (fov, pitch) = ((fov_deg as f32).to_radians(), (pitch_deg as f32).to_radians());
                    let distance = distance_for(view_height, fov_deg as f32);
                    for cascades in 1..=4 {
                        let config = sun_cascades(distance, pitch, fov, cascades);
                        let far = *config.bounds.last().expect("at least one cascade");
                        assert!(
                            config.minimum_distance < distance && far > distance,
                            "the player is outside the shadows at fov {fov_deg}, pitch {pitch_deg}, zoom {view_height}"
                        );
                    }
                }
            }
        }
    }
}
