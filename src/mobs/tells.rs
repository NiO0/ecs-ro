//! What a monster's special attack looks like coming (see `ai`):
//!
//! - **Wind-up:** a red warning on the ground where it will strike (a stripe along a lunge's
//!   path, a ring where a leap will land), filling in as the moment nears, while the monster
//!   blinks red. Step out of it.
//! - **Leap:** the monster arcs through the air (its shadow stays on the ground). Anything else
//!   with [`Leaping`] hops the same way (a Thief's Back Slide).
//! - **Exposed:** stars circle its head while it's open to punishment.

use std::f32::consts::{FRAC_PI_2, TAU};

use bevy::{light::NotShadowCaster, prelude::*};

use super::SpecialKind;
use super::ai::{Exposed, Leaping, Telegraph};
use crate::combat::juice::{Flash, Lift};
use crate::movement::Dash;
use crate::sprite3d::SPRITE_SCALE;
use crate::world_curve::Flat;

pub struct TellsPlugin;

impl Plugin for TellsPlugin {
    fn build(&self, app: &mut App) {
        app.init_resource::<TellAssets>()
            .add_systems(Update, (show_warnings, lift_leapers, daze_exposed));
    }
}

/// How wide (cells) a lunge's warning stripe is, and the radius of a leap's ring: what the
/// strike covers (see `ai`).
const LUNGE_WARNING_WIDTH: f32 = 1.8;
const LEAP_WARNING_RADIUS: f32 = 1.3;
/// The monster blinks red this often while winding up.
const BLINK_SECS: f32 = 0.22;

#[derive(Resource)]
struct TellAssets {
    stripe: Handle<Mesh>,
    ring: Handle<Mesh>,
    disc: Handle<Mesh>,
    star: Handle<Mesh>,
    star_material: Handle<StandardMaterial>,
}

impl FromWorld for TellAssets {
    fn from_world(world: &mut World) -> Self {
        let mut meshes = world.resource_mut::<Assets<Mesh>>();
        let stripe = meshes.add(Plane3d::default().mesh().size(1.0, 1.0));
        let ring = meshes.add(Annulus::new(0.9, 1.0));
        let disc = meshes.add(Circle::new(1.0));
        let star = meshes.add(Sphere::new(0.09).mesh().ico(1).unwrap());
        let star_material = world.resource_mut::<Assets<StandardMaterial>>().add(StandardMaterial {
            base_color: Color::LinearRgba(LinearRgba::rgb(3.0, 2.4, 0.6)),
            emissive: LinearRgba::rgb(3.0, 2.4, 0.6),
            unlit: true,
            ..default()
        });
        Self {
            stripe,
            ring,
            disc,
            star,
            star_material,
        }
    }
}

/// The warning on the ground for a monster's wind-up.
#[derive(Component)]
struct Warning {
    owner: Entity,
    /// The part that fills in (a growing stripe or disc), and its outline.
    fill: bool,
}

/// The owner has its warning drawn.
#[derive(Component)]
struct Warned;

fn red(materials: &mut Assets<StandardMaterial>, alpha: f32) -> Handle<StandardMaterial> {
    materials.add(StandardMaterial {
        base_color: Color::srgba(1.0, 0.12, 0.08, alpha),
        unlit: true,
        alpha_mode: AlphaMode::Blend,
        double_sided: true,
        cull_mode: None,
        ..default()
    })
}

#[allow(clippy::type_complexity)]
fn show_warnings(
    mut commands: Commands,
    time: Res<Time>,
    assets: Res<TellAssets>,
    mut materials: ResMut<Assets<StandardMaterial>>,
    mut owners: Query<(Entity, &mut Telegraph, &Transform, Has<Warned>)>,
    mut warnings: Query<(Entity, &Warning, &mut Transform, &MeshMaterial3d<StandardMaterial>), Without<Telegraph>>,
    unwarned: Query<Entity, (With<Warned>, Without<Telegraph>)>,
) {
    let dt = time.delta_secs();
    for (owner, mut tell, transform, warned) in &mut owners {
        let before = tell.remaining;
        tell.remaining = (tell.remaining - dt).max(0.0);
        // Blink red now and then.
        if (before / BLINK_SECS).floor() != (tell.remaining / BLINK_SECS).floor() {
            commands.entity(owner).try_insert(Flash::new(0.08, true));
        }
        if !warned {
            commands.entity(owner).try_insert(Warned);
            let (outline, fill) = match tell.kind {
                SpecialKind::Lunge => (assets.stripe.clone(), assets.stripe.clone()),
                SpecialKind::Leap => (assets.ring.clone(), assets.disc.clone()),
            };
            for (mesh, fill_part, alpha) in [(outline, false, 0.28), (fill, true, 0.55)] {
                commands.spawn((
                    Name::new("Attack Warning"),
                    Warning { owner, fill: fill_part },
                    Mesh3d(mesh),
                    MeshMaterial3d(red(&mut materials, alpha)),
                    Transform::from_translation(transform.translation).with_scale(Vec3::ZERO),
                    Flat,
                    NotShadowCaster,
                ));
            }
        }
    }
    for owner in &unwarned {
        commands.entity(owner).remove::<Warned>();
    }
    for (entity, warning, mut transform, _) in &mut warnings {
        let Ok((_, tell, owner_at, _)) = owners.get(warning.owner) else {
            commands.entity(entity).despawn();
            continue;
        };
        let progress = 1.0 - tell.remaining / tell.total.max(1e-3);
        let floor = owner_at.translation.y + 0.04 + if warning.fill { 0.01 } else { 0.0 };
        let to = Vec3::new(tell.to.x, floor, tell.to.y);
        match tell.kind {
            SpecialKind::Lunge => {
                // A stripe from the monster through the target spot (and the overshoot past it).
                let from = Vec3::new(owner_at.translation.x, floor, owner_at.translation.z);
                let along = (to - from).with_y(0.0);
                let length = along.length() + 1.0;
                let dir = along.normalize_or(Vec3::X);
                let shown = if warning.fill { length * progress } else { length };
                transform.translation = from + dir * shown / 2.0;
                transform.rotation = Quat::from_rotation_arc(Vec3::X, dir);
                transform.scale = Vec3::new(shown, 1.0, LUNGE_WARNING_WIDTH);
            }
            SpecialKind::Leap => {
                let radius = if warning.fill {
                    LEAP_WARNING_RADIUS * progress
                } else {
                    LEAP_WARNING_RADIUS
                };
                transform.translation = to;
                transform.rotation = Quat::from_rotation_x(-FRAC_PI_2);
                transform.scale = Vec3::splat(radius);
            }
        }
    }
}

/// A leaper arcs over the ground as its dash carries it along, and lands when the dash ends.
fn lift_leapers(
    mut commands: Commands,
    leapers: Query<(Entity, &Leaping, Option<&Dash>)>,
    landed: Query<Entity, (With<Lift>, Without<Leaping>)>,
) {
    for (entity, leap, dash) in &leapers {
        let Some(dash) = dash else {
            commands.entity(entity).remove::<(Leaping, Lift)>();
            continue;
        };
        let progress = 1.0 - dash.remaining / leap.distance.max(1e-3);
        let height = (progress.clamp(0.0, 1.0) * std::f32::consts::PI).sin() * leap.height;
        commands.entity(entity).try_insert(Lift(height));
    }
    for entity in &landed {
        commands.entity(entity).remove::<Lift>();
    }
}

/// Stars circling an exposed monster's head.
#[derive(Component)]
struct DazeStar {
    owner: Entity,
    phase: f32,
}

/// The owner has its stars.
#[derive(Component)]
struct Dazed;

#[allow(clippy::type_complexity)]
fn daze_exposed(
    mut commands: Commands,
    time: Res<Time>,
    assets: Res<TellAssets>,
    exposed: Query<(Entity, &Transform, Has<Dazed>), With<Exposed>>,
    recovered: Query<Entity, (With<Dazed>, Without<Exposed>)>,
    mut stars: Query<(Entity, &DazeStar, &mut Transform), Without<Exposed>>,
) {
    for (owner, _, dazed) in &exposed {
        if !dazed {
            commands.entity(owner).try_insert(Dazed);
            for i in 0..3 {
                commands.spawn((
                    Name::new("Daze Star"),
                    DazeStar {
                        owner,
                        phase: i as f32 / 3.0 * TAU,
                    },
                    Mesh3d(assets.star.clone()),
                    MeshMaterial3d(assets.star_material.clone()),
                    Transform::default(),
                    Flat,
                    NotShadowCaster,
                ));
            }
        }
    }
    for owner in &recovered {
        commands.entity(owner).remove::<Dazed>();
    }
    let t = time.elapsed_secs();
    for (entity, star, mut transform) in &mut stars {
        let Ok((_, owner_at, _)) = exposed.get(star.owner) else {
            commands.entity(entity).despawn();
            continue;
        };
        let angle = star.phase + t * 4.0;
        transform.translation =
            owner_at.translation + Vec3::new(angle.cos() * 0.45, 1.6, angle.sin() * 0.45) * SPRITE_SCALE;
    }
}
