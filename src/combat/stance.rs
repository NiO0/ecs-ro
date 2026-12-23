//! The combat stance: a fighter stands in its ready pose ("stance") while fighting, and for a few
//! seconds after its last swing or hit, then relaxes back to "idle". Walking still shows the walk;
//! the stance is the pose between steps.

use bevy::{platform::collections::HashSet, prelude::*};

use super::{DamageDealt, Dead, Engaged, Swing};
use crate::skills::{Casting, PlayingDead, Sitting};
use crate::sprite3d::{RestAnimation, SpriteAnimation};

/// Seconds the stance lasts after the last swing or hit.
pub const STANCE_SECS: f32 = 5.0;

/// A character that takes up a stance when fighting (the player).
#[derive(Component, Debug, Default)]
pub struct CombatStance {
    /// Seconds left before relaxing back to idle.
    pub remaining: f32,
}

/// Fighting (engaged, swinging, or hitting or being hit this step) keeps the stance up; after
/// that it runs down and the rest pose goes back to idle. Lying down or sitting drops it.
#[allow(clippy::type_complexity)]
pub fn update_stance(
    mut commands: Commands,
    time: Res<Time>,
    mut damage: MessageReader<DamageDealt>,
    mut fighters: Query<(
        Entity,
        &mut CombatStance,
        &SpriteAnimation,
        Has<Engaged>,
        Has<Swing>,
        Has<RestAnimation>,
        Has<Dead>,
        Has<PlayingDead>,
        Has<Sitting>,
        Has<Casting>,
    )>,
) {
    let in_a_fight: HashSet<Entity> = damage.read().flat_map(|hit| [hit.attacker, hit.target]).collect();
    for (entity, mut stance, anim, engaged, swinging, resting, dead, playing_dead, sitting, casting) in &mut fighters {
        if dead || playing_dead || sitting {
            stance.remaining = 0.0;
        } else if engaged || swinging || casting || anim.is_attacking() || in_a_fight.contains(&entity) {
            stance.remaining = STANCE_SECS;
        } else {
            stance.remaining = (stance.remaining - time.delta_secs()).max(0.0);
        }
        let wanted = stance.remaining > 0.0;
        if wanted && !resting {
            commands.entity(entity).try_insert(RestAnimation("stance"));
        } else if !wanted && resting {
            commands.entity(entity).try_remove::<RestAnimation>();
        }
    }
}

#[cfg(test)]
mod tests {
    use bevy::time::TimeUpdateStrategy;
    use std::time::Duration;

    use super::*;

    #[test]
    fn the_stance_holds_after_a_fight_then_relaxes() {
        let mut app = App::new();
        app.add_plugins(MinimalPlugins)
            .insert_resource(TimeUpdateStrategy::ManualDuration(Duration::from_millis(100)))
            .add_message::<DamageDealt>()
            .add_systems(Update, update_stance);
        let fighter = app
            .world_mut()
            .spawn((
                CombatStance::default(),
                SpriteAnimation::new("idle"),
                Engaged(Entity::PLACEHOLDER),
            ))
            .id();
        app.update();
        assert!(app.world().get::<RestAnimation>(fighter).is_some(), "fighting: stance");

        // The fight ends: the stance stays for STANCE_SECS, then it's back to idle.
        app.world_mut().entity_mut(fighter).remove::<Engaged>();
        let steps = (STANCE_SECS / 0.1) as usize;
        for _ in 0..steps - 5 {
            app.update();
        }
        assert!(app.world().get::<RestAnimation>(fighter).is_some(), "still on guard");
        for _ in 0..10 {
            app.update();
        }
        assert!(app.world().get::<RestAnimation>(fighter).is_none(), "relaxed");

        // Getting hit puts it back up.
        app.world_mut().write_message(DamageDealt {
            attacker: Entity::PLACEHOLDER,
            target: fighter,
            outcome: super::super::HitOutcome::Miss,
            skill: None,
            edge: super::super::tactics::EdgeFlags::default(),
        });
        app.update();
        assert!(app.world().get::<RestAnimation>(fighter).is_some(), "hit: stance again");
    }
}
