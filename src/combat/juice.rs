//! Combat feel: what makes a blow land with weight. Every swing or skill strike that resolves
//! (`DamageDealt`) sets off, scaled by how big it was (a crit, a killing blow, a skill) and by
//! whether the player is in it:
//!
//! - **Hit stop:** attacker and target freeze for a few frames at the moment of impact, the
//!   target trembling in place (like RO's flinch, a monster hit stops for a moment).
//! - **Flash:** the target flashes white (the player red).
//! - **Recoil:** the target's sprite is knocked back and squashes, then settles; the attacker
//!   leans into the blow. A miss makes the target sway aside instead.
//! - **Sparks:** a burst of embers and a flash where the blow lands; golden and bigger on a crit.
//! - **Screen shake:** blows the player lands or takes shake the camera, crits and kills harder,
//!   and a crit punches the zoom in for an instant.
//!
//! All of it is visual (the sprites, not the units, move), except the hit stop, which also holds
//! the units still. The HP bars' damage trail and the damage numbers' pop are in `feedback`, the
//! impact thump in `audio`. Strengths are in F3 → Combat feel.

use std::f32::consts::PI;

use bevy::{light::NotShadowCaster, platform::collections::HashMap, prelude::*};

use super::{Combatant, DamageDealt, Health, HitOutcome};
use crate::camera::CameraRig;
use crate::mobs::Dying;
use crate::movement::HitStop;
use crate::player::Player;
use crate::sprite3d::{BodySheet, SPRITE_SCALE, SpriteAnimation, SpriteLayer, SpriteSheet};
use crate::world_curve::{CurvedMaterial, Flat};

pub struct JuicePlugin;

impl Plugin for JuicePlugin {
    fn build(&self, app: &mut App) {
        app.init_resource::<CombatFeel>()
            .init_resource::<SparkAssets>()
            .init_resource::<FlashMaterials>()
            .add_systems(
                Update,
                (react_to_blows, tick_hit_stops, pose_sprites, flash_sprites, fly_sparks).chain(),
            );
    }
}

/// How strong each part of the feel is (1 = as designed), and the switches.
#[derive(Resource, Clone, Copy, Debug, PartialEq)]
pub struct CombatFeel {
    pub hit_stop: f32,
    pub shake: f32,
    pub recoil: f32,
    pub flash: bool,
    pub sparks: bool,
}

impl Default for CombatFeel {
    fn default() -> Self {
        Self {
            hit_stop: 1.0,
            shake: 1.0,
            recoil: 1.0,
            flash: true,
            sparks: true,
        }
    }
}

/// What a blow was, for sizing its effects.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Blow {
    pub miss: bool,
    pub crit: bool,
    pub skill: bool,
    pub kill: bool,
}

impl Blow {
    /// Seconds the target holds still (a plain blow is capped by the attacker's swing rate, so fast
    /// attackers don't spend their time frozen).
    pub fn hit_stop(self, attack_delay: f32) -> f32 {
        if self.miss {
            0.0
        } else if self.kill {
            0.15
        } else if self.crit {
            0.12
        } else if self.skill {
            0.09
        } else {
            0.075_f32.min(attack_delay * 0.3).max(0.035)
        }
    }

    /// How far (cells) the target is knocked back, and how much it squashes.
    pub fn knock(self) -> (f32, f32) {
        if self.kill {
            (0.36, 0.22)
        } else if self.crit {
            (0.3, 0.2)
        } else if self.skill {
            (0.24, 0.16)
        } else {
            (0.16, 0.12)
        }
    }

    /// Screen shake for the player landing it.
    pub fn shake_dealt(self) -> f32 {
        let base = if self.crit {
            0.3
        } else if self.skill {
            0.18
        } else {
            0.11
        };
        base + if self.kill { 0.14 } else { 0.0 }
    }

    /// Embers it throws.
    pub fn sparks(self) -> usize {
        if self.crit {
            16
        } else if self.kill {
            14
        } else if self.skill {
            11
        } else {
            9
        }
    }
}

/// Screen shake for a blow the player takes, by the share of their HP it took.
pub fn shake_taken(share: f32) -> f32 {
    (0.25 + share * 1.2).min(0.7)
}

/// A sprite knocked or leaning out of place, easing back.
#[derive(Component, Debug, Clone, Copy)]
pub struct Recoil {
    offset: Vec3,
    squash: f32,
    age: f32,
    life: f32,
    /// A knock jumps out and settles back; a sway eases out and back (a lunge, a dodge).
    sway: bool,
}

/// The sprite flashes for `remaining` seconds.
#[derive(Component, Debug, Clone, Copy)]
pub struct Flash {
    remaining: f32,
    red: bool,
}

/// A layer showing its flash material; this is the one to put back.
#[derive(Component)]
pub(crate) struct FlashedFrom(Handle<CurvedMaterial>);

impl Flash {
    /// A flash for `secs` seconds, white or red (e.g. a monster's warning glow).
    pub fn new(secs: f32, red: bool) -> Self {
        Self { remaining: secs, red }
    }
}

/// Raises a unit's sprite off the ground by this much (a monster's leap), shadow left below.
#[derive(Component, Debug, Clone, Copy, Default)]
pub struct Lift(pub f32);

/// Each sprite material's flashing twin (white, or red for the player).
#[derive(Resource, Default)]
struct FlashMaterials(HashMap<(AssetId<CurvedMaterial>, bool), Handle<CurvedMaterial>>);

/// Layers moved by a recoil or a tremble, to put back once both are over.
#[derive(Component)]
struct Displaced;

/// Small random numbers for the effects (the game's dice stay for the game).
fn roll(seed: &mut u32) -> f32 {
    *seed ^= *seed << 13;
    *seed ^= *seed >> 17;
    *seed ^= *seed << 5;
    *seed as f32 / u32::MAX as f32
}

#[allow(clippy::too_many_arguments, clippy::type_complexity)]
fn react_to_blows(
    mut commands: Commands,
    feel: Res<CombatFeel>,
    sparks: Res<SparkAssets>,
    mut blows: MessageReader<DamageDealt>,
    units: Query<(&Transform, Option<&Health>, Option<&Combatant>, Has<Dying>)>,
    mut stops: Query<&mut HitStop>,
    (mut anims, sheets): (Query<(&mut SpriteAnimation, &BodySheet)>, Res<Assets<SpriteSheet>>),
    player: Option<Single<Entity, With<Player>>>,
    mut rig: Single<&mut CameraRig>,
    mut seed: Local<u32>,
) {
    if *seed == 0 {
        *seed = 0x2545_F491;
    }
    let me = player.map(|p| *p);
    for blow in blows.read() {
        let Ok((target_at, health, _, dying)) = units.get(blow.target) else {
            continue;
        };
        let attacker = units.get(blow.attacker).ok();
        let from = attacker.map_or(target_at.translation - Vec3::X, |(t, ..)| t.translation);
        let flat = (target_at.translation - from).with_y(0.0);
        let dir = flat.normalize_or(Vec3::X);
        let ranged = flat.length() > 2.6;
        let kind = Blow {
            miss: blow.outcome == HitOutcome::Miss,
            crit: matches!(blow.outcome, HitOutcome::Crit(_)),
            skill: blow.skill.is_some(),
            kill: dying || health.is_some_and(|h| h.current <= 0),
        };
        let mine = me == Some(blow.attacker);
        let hurt_me = me == Some(blow.target);
        // Blows between others (a guard and a monster, party members) feel lighter.
        let weight = if mine || hurt_me { 1.0 } else { 0.6 };

        if kind.miss {
            let side = if roll(&mut seed) < 0.5 { 1.0 } else { -1.0 };
            let aside = Vec3::new(-dir.z, 0.0, dir.x) * side;
            commands.entity(blow.target).try_insert(Recoil {
                offset: aside * 0.22 * feel.recoil,
                squash: 0.0,
                age: 0.0,
                life: 0.28,
                sway: true,
            });
            continue;
        }

        // Hit stop: the target trembles, a melee attacker holds its pose.
        let delay = attacker.and_then(|(_, _, c, _)| c).map_or(1.0, |c| c.attack_delay);
        let stop = kind.hit_stop(delay) * feel.hit_stop * weight * if hurt_me { 0.6 } else { 1.0 };
        if stop > 0.0 {
            let mut freeze = |entity: Entity, tremble: bool| match stops.get_mut(entity) {
                Ok(mut held) => held.remaining = held.remaining.max(stop),
                Err(_) => {
                    commands.entity(entity).try_insert(HitStop {
                        remaining: stop,
                        tremble,
                    });
                }
            };
            freeze(blow.target, true);
            if !ranged && attacker.is_some() {
                freeze(blow.attacker, false);
                // Hold the strike itself: the blow can land a frame before its sprite gets
                // there, and the freeze would hold the wind-up.
                if let Ok((mut anim, body)) = anims.get_mut(blow.attacker)
                    && anim.is_attacking()
                    && let Some(hit) = sheets
                        .get(&body.0)
                        .and_then(|s| s.animation(&anim.name))
                        .and_then(|a| a.hit_frame)
                    && anim.frame < hit
                {
                    anim.frame = hit;
                    anim.elapsed = 0.0;
                }
            }
        }

        if feel.flash {
            commands.entity(blow.target).try_insert(Flash {
                remaining: if kind.crit || kind.kill { 0.14 } else { 0.1 },
                red: hurt_me,
            });
        }
        let (distance, squash) = kind.knock();
        commands.entity(blow.target).try_insert(Recoil {
            offset: dir * distance * feel.recoil * weight,
            squash: squash * feel.recoil,
            age: 0.0,
            life: 0.22,
            sway: false,
        });
        if !ranged && attacker.is_some() {
            // The attacker leans in at once (half way through the sway: its peak), holds there
            // through the hit stop, then eases back.
            commands.entity(blow.attacker).try_insert(Recoil {
                offset: dir * 0.13 * feel.recoil,
                squash: 0.0,
                age: 0.1,
                life: 0.2,
                sway: true,
            });
        }

        if feel.sparks {
            let at = target_at.translation + (Vec3::Y * 0.75 - dir * 0.25) * SPRITE_SCALE;
            let tint = if hurt_me {
                SparkTint::Red
            } else if kind.crit {
                SparkTint::Gold
            } else {
                SparkTint::White
            };
            let count = (kind.sparks() as f32 * weight).round() as usize;
            spawn_sparks(
                &mut commands,
                &sparks,
                at,
                dir,
                count,
                tint,
                kind.crit || kind.kill,
                &mut seed,
            );
        }

        if mine {
            rig.add_shake(kind.shake_dealt() * feel.shake);
            if kind.crit {
                rig.punch = feel.shake.min(1.0);
            }
        }
        if hurt_me && let Some(health) = health {
            let share = blow.outcome.damage() as f32 / health.max.max(1) as f32;
            rig.add_shake(shake_taken(share) * feel.shake);
        }
    }
}

fn tick_hit_stops(mut commands: Commands, time: Res<Time>, mut stops: Query<(Entity, &mut HitStop)>) {
    for (entity, mut stop) in &mut stops {
        stop.remaining -= time.delta_secs();
        if stop.remaining <= 0.0 {
            commands.entity(entity).remove::<HitStop>();
        }
    }
}

/// Moves the sprite layers (not the unit) for recoils and trembles, and puts them back after.
#[allow(clippy::type_complexity)]
fn pose_sprites(
    mut commands: Commands,
    time: Res<Time>,
    mut units: Query<
        (Entity, Option<&mut Recoil>, Option<&HitStop>, Option<&Lift>, &Children),
        Or<(With<Recoil>, With<HitStop>, With<Displaced>, With<Lift>)>,
    >,
    mut layers: Query<&mut Transform, With<SpriteLayer>>,
) {
    let dt = time.delta_secs();
    for (entity, recoil, stop, lift, children) in &mut units {
        let mut offset = Vec3::Y * lift.map_or(0.0, |l| l.0);
        let mut scale = Vec3::ONE;
        let frozen = stop.is_some();
        if let Some(mut recoil) = recoil {
            // The knock holds while the hit stop does, then settles.
            if !frozen {
                recoil.age += dt;
            }
            let t = (recoil.age / recoil.life).clamp(0.0, 1.0);
            let k = if recoil.sway {
                (PI * t).sin()
            } else {
                (1.0 - t) * (1.0 - t)
            };
            offset += recoil.offset * k;
            let s = recoil.squash * k;
            scale = Vec3::new(1.0 + s, 1.0 - 0.8 * s, 1.0 + s);
            if t >= 1.0 {
                commands.entity(entity).remove::<Recoil>();
            }
        }
        if let Some(stop) = stop
            && stop.tremble
        {
            let t = time.elapsed_secs();
            offset += Vec3::new((t * 95.0).sin(), 0.0, (t * 83.0).cos()) * 0.035;
        }
        let resting = offset == Vec3::ZERO && scale == Vec3::ONE;
        for child in children.iter() {
            if let Ok(mut transform) = layers.get_mut(child) {
                transform.translation = offset;
                transform.scale = scale;
            }
        }
        if resting {
            commands.entity(entity).remove::<Displaced>();
        } else {
            commands.entity(entity).try_insert(Displaced);
        }
    }
}

/// Swaps a flashing unit's layers to their flash twins, and back when it's over.
#[allow(clippy::type_complexity)]
fn flash_sprites(
    mut commands: Commands,
    time: Res<Time>,
    mut units: Query<(Entity, &mut Flash, &Children)>,
    layers: Query<(&MeshMaterial3d<CurvedMaterial>, Option<&FlashedFrom>), With<SpriteLayer>>,
    mut materials: ResMut<Assets<CurvedMaterial>>,
    mut twins: ResMut<FlashMaterials>,
) {
    for (entity, mut flash, children) in &mut units {
        flash.remaining -= time.delta_secs();
        let on = flash.remaining > 0.0;
        for child in children.iter() {
            let Ok((material, flashed)) = layers.get(child) else {
                continue;
            };
            match (on, flashed) {
                (true, None) => {
                    let original = material.0.clone();
                    let key = (original.id(), flash.red);
                    let twin = match twins.0.get(&key) {
                        Some(twin) => twin.clone(),
                        None => {
                            let Some(mut copy) = materials.get(&original).cloned() else {
                                continue;
                            };
                            copy.base.emissive = if flash.red {
                                LinearRgba::rgb(2.6, 0.3, 0.2)
                            } else {
                                LinearRgba::rgb(2.0, 2.0, 2.0)
                            };
                            let twin = materials.add(copy);
                            twins.0.insert(key, twin.clone());
                            twin
                        }
                    };
                    commands
                        .entity(child)
                        .try_insert((MeshMaterial3d(twin), FlashedFrom(original)));
                }
                (false, Some(from)) => {
                    commands
                        .entity(child)
                        .try_insert(MeshMaterial3d(from.0.clone()))
                        .remove::<FlashedFrom>();
                }
                _ => {}
            }
        }
        if !on {
            commands.entity(entity).remove::<Flash>();
        }
    }
}

// ---------------------------------------------------------------- sparks

#[derive(Clone, Copy)]
enum SparkTint {
    White,
    Gold,
    Red,
}

#[derive(Resource)]
struct SparkAssets {
    ember: Handle<Mesh>,
    orb: Handle<Mesh>,
    white: Handle<StandardMaterial>,
    gold: Handle<StandardMaterial>,
    red: Handle<StandardMaterial>,
}

impl FromWorld for SparkAssets {
    fn from_world(world: &mut World) -> Self {
        let mut meshes = world.resource_mut::<Assets<Mesh>>();
        let ember = meshes.add(Cuboid::new(0.6, 0.6, 2.2));
        let orb = meshes.add(Sphere::new(1.0).mesh().ico(1).unwrap());
        let mut materials = world.resource_mut::<Assets<StandardMaterial>>();
        let mut glow = |r: f32, g: f32, b: f32| {
            let color = LinearRgba::rgb(r, g, b);
            materials.add(StandardMaterial {
                base_color: Color::LinearRgba(color),
                emissive: color,
                unlit: true,
                alpha_mode: AlphaMode::Add,
                ..default()
            })
        };
        Self {
            ember,
            orb,
            white: glow(3.0, 2.7, 2.1),
            gold: glow(3.6, 2.4, 0.5),
            red: glow(3.4, 0.5, 0.3),
        }
    }
}

/// An ember flying from a blow, falling and burning out.
#[derive(Component)]
struct Spark {
    velocity: Vec3,
    age: f32,
    life: f32,
    size: f32,
}

/// The flash at the point of impact: swells, then shrinks away.
#[derive(Component)]
struct ImpactFlash {
    age: f32,
    life: f32,
    size: f32,
}

#[allow(clippy::too_many_arguments)]
fn spawn_sparks(
    commands: &mut Commands,
    assets: &SparkAssets,
    at: Vec3,
    dir: Vec3,
    count: usize,
    tint: SparkTint,
    big: bool,
    seed: &mut u32,
) {
    let material = match tint {
        SparkTint::White => &assets.white,
        SparkTint::Gold => &assets.gold,
        SparkTint::Red => &assets.red,
    };
    for _ in 0..count {
        // Mostly onward (the way the blow went) and up, spread wide.
        let spread = Vec3::new(roll(seed) - 0.5, roll(seed) * 0.8, roll(seed) - 0.5) * 2.0;
        let velocity = (dir * (1.0 + roll(seed) * 2.0) + spread + Vec3::Y * (1.2 + roll(seed) * 2.2))
            * if big { 1.4 } else { 1.0 };
        commands.spawn((
            Name::new("Spark"),
            Spark {
                velocity,
                age: 0.0,
                life: 0.18 + roll(seed) * 0.2,
                size: (0.12 + roll(seed) * 0.08) * if big { 1.35 } else { 1.0 },
            },
            Mesh3d(assets.ember.clone()),
            MeshMaterial3d(material.clone()),
            Transform::from_translation(at).with_scale(Vec3::ZERO),
            Flat,
            NotShadowCaster,
        ));
    }
    commands.spawn((
        Name::new("Impact Flash"),
        ImpactFlash {
            age: 0.0,
            life: if big { 0.16 } else { 0.11 },
            size: if big { 0.55 } else { 0.32 },
        },
        Mesh3d(assets.orb.clone()),
        MeshMaterial3d(material.clone()),
        Transform::from_translation(at).with_scale(Vec3::ZERO),
        Flat,
        NotShadowCaster,
    ));
}

fn fly_sparks(
    mut commands: Commands,
    time: Res<Time>,
    mut sparks: Query<(Entity, &mut Spark, &mut Transform), Without<ImpactFlash>>,
    mut flashes: Query<(Entity, &mut ImpactFlash, &mut Transform), Without<Spark>>,
) {
    let dt = time.delta_secs();
    for (entity, mut spark, mut transform) in &mut sparks {
        spark.age += dt;
        if spark.age >= spark.life {
            commands.entity(entity).despawn();
            continue;
        }
        spark.velocity.y -= 9.0 * dt;
        spark.velocity *= 1.0 - 2.5 * dt;
        transform.translation += spark.velocity * dt;
        // Streaks along their flight, burning down to nothing.
        if spark.velocity.length_squared() > 1e-6 {
            transform.look_to(spark.velocity, Vec3::Y);
        }
        transform.scale = Vec3::splat(spark.size * (1.0 - spark.age / spark.life));
    }
    for (entity, mut flash, mut transform) in &mut flashes {
        flash.age += dt;
        let t = flash.age / flash.life;
        if t >= 1.0 {
            commands.entity(entity).despawn();
            continue;
        }
        let k = if t < 0.3 { t / 0.3 } else { 1.0 - (t - 0.3) / 0.7 };
        transform.scale = Vec3::splat(flash.size * k);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const PLAIN: Blow = Blow {
        miss: false,
        crit: false,
        skill: false,
        kill: false,
    };

    #[test]
    fn bigger_blows_land_harder() {
        let crit = Blow { crit: true, ..PLAIN };
        let kill = Blow { kill: true, ..PLAIN };
        let miss = Blow { miss: true, ..PLAIN };
        assert!(crit.hit_stop(1.0) > PLAIN.hit_stop(1.0));
        assert!(kill.hit_stop(1.0) >= crit.hit_stop(1.0));
        assert_eq!(miss.hit_stop(1.0), 0.0);
        assert!(crit.knock().0 > PLAIN.knock().0);
        assert!(crit.shake_dealt() > PLAIN.shake_dealt());
        assert!(crit.sparks() > PLAIN.sparks());
        // Fast attackers aren't frozen most of the time: a plain blow's stop shrinks with the
        // swing rate (but never to nothing); a crit's doesn't.
        assert!(PLAIN.hit_stop(0.2) < PLAIN.hit_stop(1.0));
        assert!(PLAIN.hit_stop(0.05) >= 0.035);
        assert_eq!(crit.hit_stop(0.2), crit.hit_stop(1.0));
        // Taking a big blow shakes more than a scratch, within limits.
        assert!(shake_taken(0.5) > shake_taken(0.05));
        assert!(shake_taken(5.0) <= 0.7);
    }
}
