//! The level-up moment: golden rings rise around the character, a warm light flashes, and
//! "Level Up!" floats over its head. A job level shows "Job Level Up!" in blue. Party members'
//! level-ups show too (see `net`).

use bevy::{light::NotShadowCaster, prelude::*};

use crate::camera::{MainCamera, update_camera_rig};
use crate::sprite3d::SPRITE_SCALE;
use crate::world_curve::WorldCurve;

pub struct EffectsPlugin;

impl Plugin for EffectsPlugin {
    fn build(&self, app: &mut App) {
        app.add_message::<LeveledUp>()
            .init_resource::<RingAssets>()
            .add_systems(
                Update,
                (start_effects, animate_rings, animate_lights, place_banners)
                    .chain()
                    .after(update_camera_rig),
            );
    }
}

/// A character gained a base and/or job level.
#[derive(Message, Clone, Copy, Debug)]
pub struct LeveledUp {
    pub entity: Entity,
    pub base: bool,
    pub job: bool,
}

const GOLD: Color = Color::srgb(1.0, 0.86, 0.3);
const JOB_BLUE: Color = Color::srgb(0.55, 0.85, 1.0);
/// How long one ring takes to rise, and the gap between rings.
const RING_SECS: f32 = 1.1;
const RING_GAP: f32 = 0.18;
const RINGS: usize = 3;
const LIGHT_SECS: f32 = 1.2;
const BANNER_SECS: f32 = 2.6;
/// Banners start this high over the character's feet (cells).
const BANNER_HEIGHT: f32 = 3.3 * SPRITE_SCALE;

#[derive(Resource)]
struct RingAssets {
    mesh: Handle<Mesh>,
    gold: Handle<StandardMaterial>,
    blue: Handle<StandardMaterial>,
}

impl FromWorld for RingAssets {
    fn from_world(world: &mut World) -> Self {
        let mesh = world.resource_mut::<Assets<Mesh>>().add(Annulus::new(0.5, 0.6));
        let mut materials = world.resource_mut::<Assets<StandardMaterial>>();
        let glow = |color: Color, emissive: LinearRgba| StandardMaterial {
            base_color: color.with_alpha(0.8),
            emissive,
            unlit: true,
            alpha_mode: AlphaMode::Add,
            double_sided: true,
            cull_mode: None,
            ..default()
        };
        Self {
            mesh,
            gold: materials.add(glow(GOLD, LinearRgba::rgb(4.0, 3.0, 0.8))),
            blue: materials.add(glow(JOB_BLUE, LinearRgba::rgb(1.0, 2.5, 4.0))),
        }
    }
}

#[derive(Component)]
struct LevelRing {
    age: f32,
    delay: f32,
}

#[derive(Component)]
struct LevelLight {
    age: f32,
    peak: f32,
}

#[derive(Component)]
struct LevelBanner {
    owner: Entity,
    age: f32,
    /// Stacked banners (base and job together) sit apart.
    row: f32,
}

fn start_effects(
    mut commands: Commands,
    mut leveled: MessageReader<LeveledUp>,
    assets: Res<RingAssets>,
    characters: Query<(), With<Transform>>,
) {
    let flat = Quat::from_rotation_x(-std::f32::consts::FRAC_PI_2);
    for up in leveled.read() {
        if !characters.contains(up.entity) {
            continue;
        }
        let material = if up.base { &assets.gold } else { &assets.blue };
        commands.entity(up.entity).with_children(|character| {
            for i in 0..RINGS {
                character.spawn((
                    Name::new("Level Up Ring"),
                    LevelRing {
                        age: 0.0,
                        delay: i as f32 * RING_GAP,
                    },
                    Mesh3d(assets.mesh.clone()),
                    MeshMaterial3d(material.clone()),
                    Transform::from_xyz(0.0, 0.05, 0.0)
                        .with_rotation(flat)
                        .with_scale(Vec3::ZERO),
                    NotShadowCaster,
                ));
            }
            let peak = 120_000.0;
            character.spawn((
                Name::new("Level Up Light"),
                LevelLight { age: 0.0, peak },
                PointLight {
                    color: if up.base { GOLD } else { JOB_BLUE },
                    intensity: peak,
                    range: 7.0,
                    ..default()
                },
                Transform::from_xyz(0.0, 1.5 * SPRITE_SCALE, 0.0),
            ));
        });
        let banners = [(up.base, "Level Up!", GOLD), (up.job, "Job Level Up!", JOB_BLUE)];
        for (row, (_, label, color)) in banners.into_iter().filter(|(shown, ..)| *shown).enumerate() {
            commands.spawn((
                Name::new("Level Up Banner"),
                LevelBanner {
                    owner: up.entity,
                    age: 0.0,
                    row: row as f32,
                },
                Text::new(label),
                TextFont::from_font_size(24.0),
                TextColor(color),
                TextShadow {
                    offset: Vec2::splat(2.0),
                    color: Color::srgba(0.25, 0.12, 0.0, 0.9),
                },
                TextLayout {
                    justify: Justify::Center,
                    ..default()
                },
                Node {
                    position_type: PositionType::Absolute,
                    width: Val::Px(260.0),
                    ..default()
                },
                Visibility::Hidden,
            ));
        }
    }
}

/// Rings start wide at the feet and shrink as they rise past the head, one after another.
fn animate_rings(mut commands: Commands, time: Res<Time>, mut rings: Query<(Entity, &mut LevelRing, &mut Transform)>) {
    for (entity, mut ring, mut transform) in &mut rings {
        ring.age += time.delta_secs();
        let t = (ring.age - ring.delay) / RING_SECS;
        if t >= 1.0 {
            commands.entity(entity).try_despawn();
            continue;
        }
        if t <= 0.0 {
            continue; // waiting for its turn
        }
        transform.scale = Vec3::splat(1.5 - 0.9 * t);
        // Fast at first, easing to a stop just over the head.
        transform.translation.y = 0.05 + 3.0 * t * (2.0 - t);
    }
}

fn animate_lights(
    mut commands: Commands,
    time: Res<Time>,
    mut lights: Query<(Entity, &mut LevelLight, &mut PointLight)>,
) {
    for (entity, mut light, mut point) in &mut lights {
        light.age += time.delta_secs();
        let t = light.age / LIGHT_SECS;
        if t >= 1.0 {
            commands.entity(entity).try_despawn();
            continue;
        }
        point.intensity = light.peak * (1.0 - t) * (1.0 - t);
    }
}

/// Banners hang over their character, drift up a little and fade out.
fn place_banners(
    mut commands: Commands,
    time: Res<Time>,
    camera: Single<(&Camera, &GlobalTransform), With<MainCamera>>,
    curve: Res<WorldCurve>,
    owners: Query<&GlobalTransform>,
    mut banners: Query<(Entity, &mut LevelBanner, &mut Node, &mut TextColor, &mut Visibility)>,
) {
    let (camera, camera_transform) = *camera;
    for (entity, mut banner, mut node, mut color, mut visibility) in &mut banners {
        banner.age += time.delta_secs();
        let Ok(owner) = owners.get(banner.owner) else {
            commands.entity(entity).despawn();
            continue;
        };
        if banner.age >= BANNER_SECS {
            commands.entity(entity).despawn();
            continue;
        }
        let anchor = owner.translation() + Vec3::Y * BANNER_HEIGHT;
        let Some(screen) = curve.to_viewport(camera, camera_transform, anchor) else {
            continue;
        };
        let rise = 18.0 * banner.age + 28.0 * banner.row;
        node.left = Val::Px(screen.x - 130.0);
        node.top = Val::Px(screen.y - 30.0 - rise);
        let fade = ((BANNER_SECS - banner.age) / 0.8).clamp(0.0, 1.0);
        color.0.set_alpha(fade);
        visibility.set_if_neq(Visibility::Inherited);
    }
}
