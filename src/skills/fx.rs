//! What skills look like: a magic circle under a caster while the cast runs, bolts falling on
//! the target one after the other, blasts and impacts, rings rising around a healed or blessed
//! character, and the skill's name shouted over the caster's head, RO-style ("Bash!!").
//!
//! Everything is a glowing, unlit mesh whose material fades as it plays out. The strikes land on
//! the same beat (see [`strike_times`]).

use std::f32::consts::{FRAC_PI_2, TAU};

use bevy::{light::NotShadowCaster, prelude::*};

use super::cast::{BOW_RELEASE, STRAFE_GAP, strike_times};
use super::{Casting, SkillId, SkillUsed};
use crate::camera::{MainCamera, update_camera_rig};
use crate::combat::arrows::{self, ARROW_SPEED, ArrowAssets};
use crate::sprite3d::SPRITE_SCALE;
use crate::world_curve::{Flat, WorldCurve};

pub struct SkillFxPlugin;

impl Plugin for SkillFxPlugin {
    fn build(&self, app: &mut App) {
        app.init_resource::<FxAssets>().add_systems(
            Update,
            (cast_circles, start_effects, animate_effects, animate_shouts)
                .chain()
                .after(update_camera_rig),
        );
    }
}

/// Seconds a bolt takes to fall.
const FALL_SECS: f32 = 0.22;
/// Seconds the shout floats over the caster.
const SHOUT_SECS: f32 = 1.4;
/// How high (cells) over a character's feet things happen: its middle, and over its head.
const CHEST: f32 = 0.8 * SPRITE_SCALE;
const OVERHEAD: f32 = 3.0 * SPRITE_SCALE;

#[derive(Resource)]
struct FxAssets {
    ring: Handle<Mesh>,
    circle: Handle<Mesh>,
    orb: Handle<Mesh>,
    shard: Handle<Mesh>,
    beam: Handle<Mesh>,
}

impl FromWorld for FxAssets {
    fn from_world(world: &mut World) -> Self {
        let mut meshes = world.resource_mut::<Assets<Mesh>>();
        Self {
            ring: meshes.add(Annulus::new(0.86, 1.0)),
            circle: meshes.add(Annulus::new(0.62, 0.7)),
            orb: meshes.add(Sphere::new(0.5).mesh().ico(2).unwrap()),
            shard: meshes.add(Cone::new(0.14, 0.8)),
            beam: meshes.add(Cuboid::new(0.14, 1.0, 0.14)),
        }
    }
}

/// How an effect moves while it plays.
#[derive(Clone, Copy)]
enum Motion {
    /// Lies on the ground and grows from one radius to another.
    Ring { from: f32, to: f32 },
    /// Falls from one point to another, speeding up.
    Fall { from: Vec3, to: Vec3 },
    /// A flat ring rising from the feet past the head, shrinking a little.
    Rise { base: Vec3, radius: f32 },
    /// Swells out to `size` from where it is.
    Burst { size: f32 },
    /// A flickering column of `height`.
    Beam { height: f32 },
}

#[derive(Component)]
struct Fx {
    age: f32,
    /// Seconds before it appears, then how long it plays.
    delay: f32,
    life: f32,
    motion: Motion,
    color: LinearRgba,
}

/// Spawns effects (each with its own material, so it can fade).
struct Spawner<'a, 'w, 's> {
    commands: &'a mut Commands<'w, 's>,
    materials: &'a mut Assets<StandardMaterial>,
}

impl Spawner<'_, '_, '_> {
    fn spawn(
        &mut self,
        mesh: &Handle<Mesh>,
        transform: Transform,
        delay: f32,
        life: f32,
        motion: Motion,
        color: LinearRgba,
    ) {
        self.commands.spawn((
            Name::new("Skill Effect"),
            Fx {
                age: 0.0,
                delay,
                life,
                motion,
                color,
            },
            Mesh3d(mesh.clone()),
            MeshMaterial3d(glow(self.materials, color)),
            transform,
            Visibility::Hidden,
            Flat,
            NotShadowCaster,
        ));
    }
}

/// The magic circle under someone casting.
#[derive(Component)]
struct CastCircle {
    owner: Entity,
    material: Handle<StandardMaterial>,
}

/// The skill's name over the caster's head.
#[derive(Component)]
struct Shout {
    owner: Entity,
    age: f32,
}

fn glow(materials: &mut Assets<StandardMaterial>, color: LinearRgba) -> Handle<StandardMaterial> {
    materials.add(StandardMaterial {
        base_color: Color::LinearRgba(color),
        emissive: color,
        unlit: true,
        alpha_mode: AlphaMode::Add,
        double_sided: true,
        cull_mode: None,
        ..default()
    })
}

/// A skill's colour (bright enough to bloom).
fn hue(skill: SkillId) -> LinearRgba {
    let rgb = |r: f32, g: f32, b: f32| LinearRgba::new(r * 2.2, g * 2.2, b * 2.2, 1.0);
    match skill {
        SkillId::FireBolt | SkillId::MagnumBreak => rgb(1.0, 0.42, 0.1),
        SkillId::ColdBolt => rgb(0.45, 0.8, 1.0),
        SkillId::LightningBolt => rgb(1.0, 1.0, 0.55),
        SkillId::NapalmBeat => rgb(0.72, 0.4, 1.0),
        SkillId::Heal | SkillId::FirstAid => rgb(0.4, 1.0, 0.5),
        SkillId::Blessing | SkillId::Mammonite => rgb(1.0, 0.82, 0.35),
        SkillId::IncreaseAgi => rgb(0.35, 1.0, 0.9),
        SkillId::LoudExclamation => rgb(1.0, 0.3, 0.25),
        SkillId::Envenom => rgb(0.55, 1.0, 0.25),
        SkillId::Steal => rgb(1.0, 0.95, 0.5),
        _ => rgb(1.0, 1.0, 1.0),
    }
}

/// A circle turns under every caster with a cast time; it goes when the cast does.
fn cast_circles(
    mut commands: Commands,
    time: Res<Time>,
    assets: Res<FxAssets>,
    mut materials: ResMut<Assets<StandardMaterial>>,
    started: Query<(Entity, &Casting), Added<Casting>>,
    casters: Query<(&Transform, &Casting), Without<CastCircle>>,
    mut circles: Query<(Entity, &CastCircle, &mut Transform)>,
) {
    for (owner, cast) in &started {
        if cast.total <= 0.0 {
            continue;
        }
        let material = glow(&mut materials, hue(cast.skill) * 0.7);
        commands.spawn((
            Name::new("Cast Circle"),
            CastCircle {
                owner,
                material: material.clone(),
            },
            Mesh3d(assets.circle.clone()),
            MeshMaterial3d(material),
            Transform::default().with_scale(Vec3::ZERO),
            Flat,
            NotShadowCaster,
        ));
    }
    for (entity, circle, mut transform) in &mut circles {
        let Ok((caster, cast)) = casters.get(circle.owner) else {
            commands.entity(entity).despawn();
            continue;
        };
        let progress = 1.0 - (cast.remaining / cast.total.max(1e-3)).clamp(0.0, 1.0);
        let spin = time.elapsed_secs() * 1.6;
        transform.translation = caster.translation + Vec3::Y * 0.04;
        transform.rotation = Quat::from_rotation_y(spin) * Quat::from_rotation_x(-FRAC_PI_2);
        // It opens out quickly, then tightens as the cast completes.
        let open = (progress * 6.0).min(1.0);
        transform.scale = Vec3::splat(1.6 * open * (1.0 - 0.25 * progress));
        if let Some(mut material) = materials.get_mut(&circle.material) {
            let pulse = 0.75 + 0.25 * (time.elapsed_secs() * 9.0).sin();
            material.base_color.set_alpha(pulse);
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn start_effects(
    mut commands: Commands,
    mut used: MessageReader<SkillUsed>,
    assets: Res<FxAssets>,
    arrow_assets: Res<ArrowAssets>,
    mut materials: ResMut<Assets<StandardMaterial>>,
    units: Query<&Transform>,
) {
    let flat = Quat::from_rotation_x(-FRAC_PI_2);
    for u in used.read() {
        let Ok(caster) = units.get(u.caster).map(|t| t.translation) else {
            continue;
        };
        let target = u
            .target
            .and_then(|t| units.get(t).ok())
            .map_or(caster, |t| t.translation);
        let color = hue(u.skill);
        let distance = target.xz().distance(caster.xz());
        let times = strike_times(u.skill, u.level, distance);
        let mut fx = Spawner {
            commands: &mut commands,
            materials: &mut materials,
        };
        let ground = |at: Vec3| Transform::from_translation(at + Vec3::Y * 0.05).with_rotation(flat);
        let burst = |at: Vec3, size: f32| (Transform::from_translation(at), Motion::Burst { size });
        match u.skill {
            SkillId::FireBolt | SkillId::ColdBolt | SkillId::LightningBolt => {
                for (i, &land) in times.iter().enumerate() {
                    // Each bolt comes from a slightly different spot overhead.
                    let angle = i as f32 * 2.4;
                    let side = Vec3::new(angle.cos(), 0.0, angle.sin()) * 0.6;
                    let hit = target + Vec3::Y * CHEST;
                    if u.skill == SkillId::LightningBolt {
                        let column = Transform::from_translation(target + Vec3::Y * 3.0 + side * 0.3);
                        fx.spawn(
                            &assets.beam,
                            column,
                            land - 0.05,
                            0.18,
                            Motion::Beam { height: 6.0 },
                            color,
                        );
                    } else {
                        let from = hit + Vec3::Y * 5.5 + side * 2.0;
                        let mesh = if u.skill == SkillId::FireBolt {
                            &assets.orb
                        } else {
                            &assets.shard
                        };
                        let fall = Motion::Fall { from, to: hit };
                        fx.spawn(
                            mesh,
                            Transform::from_translation(from),
                            land - FALL_SECS,
                            FALL_SECS,
                            fall,
                            color,
                        );
                    }
                    let (at, motion) = burst(hit, 1.1);
                    fx.spawn(&assets.orb, at.with_scale(Vec3::ZERO), land, 0.3, motion, color);
                }
            }
            SkillId::NapalmBeat | SkillId::MagnumBreak => {
                let land = times[0];
                let radius = u.skill.area().unwrap_or(1.5);
                let center = if u.skill == SkillId::MagnumBreak {
                    caster
                } else {
                    target
                };
                fx.spawn(
                    &assets.ring,
                    ground(center),
                    land,
                    0.45,
                    Motion::Ring {
                        from: 0.3,
                        to: radius + 0.4,
                    },
                    color,
                );
                let (at, motion) = burst(center + Vec3::Y * CHEST, radius * 1.4);
                fx.spawn(&assets.orb, at.with_scale(Vec3::ZERO), land, 0.35, motion, color * 0.8);
            }
            SkillId::DoubleStrafe | SkillId::ArrowShower => {
                let flight = distance / ARROW_SPEED;
                if let Some(t) = u.target {
                    arrows::shoot(fx.commands, &arrow_assets, u.caster, t, BOW_RELEASE, flight);
                    if u.skill == SkillId::DoubleStrafe {
                        arrows::shoot(
                            fx.commands,
                            &arrow_assets,
                            u.caster,
                            t,
                            BOW_RELEASE + STRAFE_GAP,
                            flight,
                        );
                    }
                }
                if u.skill == SkillId::ArrowShower {
                    let ring = Motion::Ring { from: 1.8, to: 1.5 };
                    fx.spawn(
                        &assets.ring,
                        ground(target),
                        BOW_RELEASE,
                        flight + 0.35,
                        ring,
                        hue(SkillId::Mammonite) * 0.6,
                    );
                }
                for &land in &times {
                    let (at, motion) = burst(target + Vec3::Y * CHEST, 0.7);
                    fx.spawn(&assets.orb, at.with_scale(Vec3::ZERO), land, 0.2, motion, color * 0.6);
                }
            }
            SkillId::Bash | SkillId::Mammonite | SkillId::Envenom | SkillId::Steal => {
                let land = times[0];
                let size = if u.skill == SkillId::Steal { 0.6 } else { 1.2 };
                let (at, motion) = burst(target + Vec3::Y * CHEST, size);
                fx.spawn(&assets.orb, at.with_scale(Vec3::ZERO), land, 0.25, motion, color);
                fx.spawn(
                    &assets.ring,
                    ground(target),
                    land,
                    0.3,
                    Motion::Ring { from: 0.2, to: size },
                    color * 0.7,
                );
            }
            SkillId::Heal | SkillId::FirstAid | SkillId::Blessing | SkillId::IncreaseAgi | SkillId::LoudExclamation => {
                let rings = if u.skill == SkillId::FirstAid { 1 } else { 3 };
                for i in 0..rings {
                    let rise = Motion::Rise {
                        base: caster,
                        radius: 0.7,
                    };
                    fx.spawn(
                        &assets.ring,
                        ground(caster).with_scale(Vec3::ZERO),
                        i as f32 * 0.14,
                        0.8,
                        rise,
                        color,
                    );
                }
                fx.spawn(
                    &assets.ring,
                    ground(caster),
                    0.0,
                    0.5,
                    Motion::Ring { from: 0.4, to: 1.3 },
                    color * 0.6,
                );
            }
            _ => {}
        }
        if u.skill != SkillId::PlayDead {
            commands.spawn((
                Name::new("Skill Shout"),
                Shout {
                    owner: u.caster,
                    age: 0.0,
                },
                Text::new(format!("{}!!", u.skill.def().name)),
                TextFont::from_font_size(17.0),
                TextColor(Color::srgb(1.0, 0.96, 0.82)),
                TextShadow {
                    offset: Vec2::splat(2.0),
                    color: Color::srgba(0.0, 0.0, 0.0, 0.85),
                },
                TextLayout {
                    justify: Justify::Center,
                    ..default()
                },
                Node {
                    position_type: PositionType::Absolute,
                    width: Val::Px(240.0),
                    ..default()
                },
                Visibility::Hidden,
            ));
        }
    }
}

fn ease_out(t: f32) -> f32 {
    1.0 - (1.0 - t) * (1.0 - t)
}

fn animate_effects(
    mut commands: Commands,
    time: Res<Time>,
    mut effects: Query<(
        Entity,
        &mut Fx,
        &mut Transform,
        &mut Visibility,
        &MeshMaterial3d<StandardMaterial>,
    )>,
    mut materials: ResMut<Assets<StandardMaterial>>,
) {
    for (entity, mut fx, mut transform, mut visibility, material) in &mut effects {
        fx.age += time.delta_secs();
        let played = fx.age - fx.delay;
        if played < 0.0 {
            continue;
        }
        if played >= fx.life {
            commands.entity(entity).despawn();
            continue;
        }
        visibility.set_if_neq(Visibility::Visible);
        let t = played / fx.life;
        let alpha = match fx.motion {
            Motion::Ring { from, to } => {
                transform.scale = Vec3::splat(from + (to - from) * ease_out(t));
                1.0 - t * t
            }
            Motion::Fall { from, to } => {
                transform.translation = from.lerp(to, t * t);
                let down = (to - from).normalize_or(Vec3::NEG_Y);
                // Orbs stretch into streaks, shards point the way they fall.
                transform.rotation = Quat::from_rotation_arc(Vec3::NEG_Y, down);
                transform.scale = Vec3::new(0.7, 1.6, 0.7);
                1.0
            }
            Motion::Rise { base, radius } => {
                transform.translation = base + Vec3::Y * (0.05 + OVERHEAD * ease_out(t));
                transform.scale = Vec3::splat(radius * (1.0 - 0.35 * t));
                (t * std::f32::consts::PI).sin()
            }
            Motion::Burst { size } => {
                transform.scale = Vec3::splat(size * (0.35 + 0.65 * ease_out(t)));
                1.0 - t
            }
            Motion::Beam { height } => {
                let flicker = 0.6 + 0.8 * ((fx.age * 97.0).sin() * 0.5 + 0.5);
                transform.scale = Vec3::new(flicker, height, flicker);
                transform.rotation = Quat::from_rotation_y(fx.age * TAU * 3.0);
                1.0 - t
            }
        };
        if let Some(mut material) = materials.get_mut(&material.0) {
            material.base_color = Color::LinearRgba(fx.color.with_alpha(alpha.clamp(0.0, 1.0)));
        }
    }
}

/// Shouts float up over their caster's head and fade.
fn animate_shouts(
    mut commands: Commands,
    time: Res<Time>,
    camera: Single<(&Camera, &GlobalTransform), With<MainCamera>>,
    curve: Res<WorldCurve>,
    units: Query<&Transform>,
    mut shouts: Query<(Entity, &mut Shout, &mut Node, &mut TextColor, &mut Visibility)>,
) {
    let (camera, camera_transform) = *camera;
    for (entity, mut shout, mut node, mut color, mut visibility) in &mut shouts {
        shout.age += time.delta_secs();
        let Ok(owner) = units.get(shout.owner) else {
            commands.entity(entity).despawn();
            continue;
        };
        if shout.age >= SHOUT_SECS {
            commands.entity(entity).despawn();
            continue;
        }
        let rise = 0.35 * ease_out((shout.age / 0.4).min(1.0));
        let Some(screen) = curve.to_viewport(
            camera,
            camera_transform,
            owner.translation + Vec3::Y * (OVERHEAD + rise),
        ) else {
            continue;
        };
        node.left = Val::Px(screen.x - 120.0);
        node.top = Val::Px(screen.y - 12.0);
        let fade = 1.0 - ((shout.age - SHOUT_SECS * 0.6) / (SHOUT_SECS * 0.4)).clamp(0.0, 1.0);
        color.0.set_alpha(fade);
        visibility.set_if_neq(Visibility::Inherited);
    }
}
