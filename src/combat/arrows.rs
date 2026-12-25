//! Arrows: a bow's shot leaves the bow on the attack's release frame, arcs over to the target
//! and the hit lands as it arrives (see `start_swings`).

use bevy::{light::NotShadowCaster, prelude::*};

use crate::sprite3d::SPRITE_SCALE;

pub struct ArrowsPlugin;

impl Plugin for ArrowsPlugin {
    fn build(&self, app: &mut App) {
        app.init_resource::<ArrowAssets>().add_systems(Update, fly_arrows);
    }
}

/// Cells per second.
pub const ARROW_SPEED: f32 = 16.0;
/// Heights (cells) the arrow leaves from and aims at.
const BOW_HEIGHT: f32 = 1.4 * SPRITE_SCALE;
const TARGET_HEIGHT: f32 = 0.7 * SPRITE_SCALE;
/// How high the flight arcs at its middle.
const ARC: f32 = 0.35;

#[derive(Resource)]
pub struct ArrowAssets {
    mesh: Handle<Mesh>,
    material: Handle<StandardMaterial>,
}

impl FromWorld for ArrowAssets {
    fn from_world(world: &mut World) -> Self {
        let mesh = world
            .resource_mut::<Assets<Mesh>>()
            .add(Cuboid::new(0.03, 0.03, 0.6 * SPRITE_SCALE));
        let material = world.resource_mut::<Assets<StandardMaterial>>().add(StandardMaterial {
            base_color: Color::srgb(0.55, 0.38, 0.22),
            perceptual_roughness: 0.9,
            ..default()
        });
        Self { mesh, material }
    }
}

/// An arrow on its way.
#[derive(Component)]
pub struct Arrow {
    shooter: Entity,
    target: Entity,
    /// Seconds until it leaves the bow, then how long it flies.
    wait: f32,
    flight: f32,
    age: f32,
}

impl Arrow {
    /// Who shot it.
    pub fn shooter(&self) -> Entity {
        self.shooter
    }

    /// It has left the bow (the shot's release frame has passed).
    pub fn released(&self) -> bool {
        self.age >= self.wait
    }
}

/// Shoots an arrow from `shooter` at `target`: it leaves after `wait` seconds and takes
/// `flight` seconds to arrive.
pub fn shoot(commands: &mut Commands, assets: &ArrowAssets, shooter: Entity, target: Entity, wait: f32, flight: f32) {
    commands.spawn((
        Name::new("Arrow"),
        Arrow {
            shooter,
            target,
            wait,
            flight: flight.max(0.01),
            age: 0.0,
        },
        Mesh3d(assets.mesh.clone()),
        MeshMaterial3d(assets.material.clone()),
        Transform::default(),
        Visibility::Hidden,
        NotShadowCaster,
    ));
}

/// Arrows follow their target as they fly, so they always arrive on it.
fn fly_arrows(
    mut commands: Commands,
    time: Res<Time>,
    mut arrows: Query<(Entity, &mut Arrow, &mut Transform, &mut Visibility)>,
    units: Query<&GlobalTransform>,
) {
    for (entity, mut arrow, mut transform, mut visibility) in &mut arrows {
        arrow.age += time.delta_secs();
        let (Ok(shooter), Ok(target)) = (units.get(arrow.shooter), units.get(arrow.target)) else {
            commands.entity(entity).despawn();
            continue;
        };
        let t = (arrow.age - arrow.wait) / arrow.flight;
        if t < 0.0 {
            continue;
        }
        if t >= 1.0 {
            commands.entity(entity).despawn();
            continue;
        }
        let from = shooter.translation() + Vec3::Y * BOW_HEIGHT;
        let to = target.translation() + Vec3::Y * TARGET_HEIGHT;
        let at = |t: f32| from.lerp(to, t) + Vec3::Y * ARC * 4.0 * t * (1.0 - t);
        let here = at(t);
        let ahead = at((t + 0.02).min(1.0)) - here;
        transform.translation = here;
        if ahead.length_squared() > 1e-8 {
            transform.look_to(ahead, Vec3::Y);
        }
        visibility.set_if_neq(Visibility::Inherited);
    }
}
