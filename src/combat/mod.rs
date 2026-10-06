//! Combat (PLAN.md §5.5, M6). A unit that is [`Engaged`] with a target in melee reach swings on
//! its attack-speed timer; damage lands on the attack animation's hit frame. Hits make passive
//! monsters fight back, and a unit at 0 HP dies: monsters play their death and respawn from their
//! spawner, the player falls and respawns at the spawn point (see `player`).

mod feedback;
pub mod formulas;

pub use feedback::DisplayName;
pub use formulas::{Combatant, HitOutcome, Stats};

use bevy::prelude::*;

use crate::mobs::ai::{Brain, BrainState};
use crate::mobs::{kill, Dying, Mob};
use crate::movement::{MoveIntent, SimPosition, SimSystems};
use crate::player::Player;
use crate::rng::GameRng;
use crate::sprite3d::{BodySheet, RestAnimation, SpriteAnimation, SpriteSheet};
use formulas::roll_attack;

pub struct CombatPlugin;

impl Plugin for CombatPlugin {
    fn build(&self, app: &mut App) {
        app.add_message::<DamageDealt>()
            .add_systems(
                FixedUpdate,
                (tick_cooldowns, start_swings, resolve_swings)
                    .chain()
                    .in_set(SimSystems::Combat),
            )
            .add_plugins(feedback::FeedbackPlugin);
    }
}

#[derive(Component, Reflect, Clone, Copy, Debug, PartialEq, Eq)]
#[reflect(Component)]
pub struct Health {
    pub current: i32,
    pub max: i32,
}

impl Health {
    pub fn full(max: i32) -> Self {
        Self { current: max, max }
    }
}

/// Centre-to-centre distance (cells) within which a melee attacker can hit: adjacent cells,
/// diagonals included.
pub const MELEE_RANGE: f32 = 1.45;
/// Once engaged, a unit stays engaged until the target is this much further than
/// [`MELEE_RANGE`], so a target shuffling at the edge doesn't flip it in and out of reach.
pub const REACH_HYSTERESIS: f32 = 0.3;

/// Melee reach for a unit that is (or isn't yet) in reach.
pub fn melee_reach(already_in_reach: bool) -> f32 {
    if already_in_reach {
        MELEE_RANGE + REACH_HYSTERESIS
    } else {
        MELEE_RANGE
    }
}
/// Seconds the player lies fallen before respawning.
pub const RESPAWN_SECS: f32 = 3.0;
/// A swing still lands if the target has stepped this little bit out of reach meanwhile.
const SWING_LEEWAY: f32 = 0.5;

/// An order to attack `target`: walk into melee range, face it, and swing.
#[derive(Component, Debug)]
pub struct AttackOrder {
    pub target: Entity,
    /// Waypoints towards the target (next one last).
    pub path: Vec<IVec2>,
    /// Seconds until the path is recomputed.
    pub repath: f32,
    pub in_reach: bool,
}

impl AttackOrder {
    pub fn new(target: Entity) -> Self {
        Self {
            target,
            path: Vec::new(),
            repath: 0.0,
            in_reach: false,
        }
    }
}

/// The unit is in melee reach of this target and swings at it whenever its cooldown allows.
#[derive(Component, Debug, Clone, Copy, PartialEq, Eq)]
pub struct Engaged(pub Entity);

/// Seconds until the unit may start its next swing.
#[derive(Component, Debug, Default)]
pub struct AttackCooldown(pub f32);

/// A swing in progress; the damage lands when `until_hit` runs out.
#[derive(Component, Debug)]
pub struct Swing {
    pub target: Entity,
    pub until_hit: f32,
}

/// The player has fallen and respawns when the timer runs out.
#[derive(Component, Debug)]
pub struct Dead {
    pub respawn_in: f32,
}

/// One attack's result, for damage numbers, HP bars and logs.
#[derive(Message, Clone, Copy, Debug)]
pub struct DamageDealt {
    pub attacker: Entity,
    pub target: Entity,
    pub outcome: HitOutcome,
}

fn tick_cooldowns(time: Res<Time>, mut cooldowns: Query<&mut AttackCooldown>) {
    for mut cooldown in &mut cooldowns {
        if cooldown.0 > 0.0 {
            cooldown.0 -= time.delta_secs();
        }
    }
}

/// Engaged units off cooldown start a swing: the attack animation restarts (sped up when attacks
/// come faster than it plays, as in RO) and the hit is timed to its hit frame.
#[allow(clippy::type_complexity)]
fn start_swings(
    mut commands: Commands,
    sheets: Res<Assets<SpriteSheet>>,
    mut units: Query<
        (
            Entity,
            &Engaged,
            &Combatant,
            &mut AttackCooldown,
            &mut SpriteAnimation,
            Option<&BodySheet>,
        ),
        (Without<Swing>, Without<Dying>, Without<Dead>),
    >,
) {
    for (entity, engaged, fighter, mut cooldown, mut anim, body) in &mut units {
        if cooldown.0 > 0.0 {
            continue;
        }
        cooldown.0 = fighter.attack_delay;
        let (duration, hit_at) = body
            .and_then(|b| sheets.get(&b.0))
            .and_then(|s| s.timing("attack"))
            .unwrap_or((0.4, 0.2));
        let speed = (duration / fighter.attack_delay).max(1.0);
        anim.restart("attack");
        anim.speed = speed;
        commands.entity(entity).insert(Swing {
            target: engaged.0,
            until_hit: hit_at / speed,
        });
    }
}

#[allow(clippy::type_complexity)]
fn resolve_swings(
    mut commands: Commands,
    time: Res<Time>,
    mut rng: ResMut<GameRng>,
    mut damage_out: MessageWriter<DamageDealt>,
    names: Query<&Name>,
    mut swings: Query<(Entity, &mut Swing, &Combatant, &SimPosition), (Without<Dying>, Without<Dead>)>,
    mut targets: Query<
        (
            &Combatant,
            &SimPosition,
            &mut Health,
            &mut SpriteAnimation,
            Option<&mut Brain>,
            Has<Swing>,
            Has<Mob>,
            Has<Player>,
        ),
        (Without<Dying>, Without<Dead>),
    >,
) {
    for (attacker, mut swing, fighter, pos) in &mut swings {
        swing.until_hit -= time.delta_secs();
        if swing.until_hit > 0.0 {
            continue;
        }
        commands.entity(attacker).remove::<Swing>();
        let Ok((defender, target_pos, mut health, mut anim, brain, swinging, is_mob, is_player)) =
            targets.get_mut(swing.target)
        else {
            continue;
        };
        if pos.current.distance(target_pos.current) > MELEE_RANGE + SWING_LEEWAY {
            continue;
        }

        let outcome = roll_attack(fighter, defender, &mut rng);
        health.current -= outcome.damage();
        damage_out.write(DamageDealt {
            attacker,
            target: swing.target,
            outcome,
        });
        let name = |e: Entity| names.get(e).map_or("?".to_string(), |n| n.to_string());
        info!("{} -> {}: {:?} (HP {}/{})", name(attacker), name(swing.target), outcome, health.current, health.max);

        // Passive monsters fight back.
        if let Some(mut brain) = brain
            && !matches!(brain.state, BrainState::Chase(_))
        {
            brain.state = BrainState::Chase(attacker);
            brain.path.clear();
            brain.timer = 0.0;
        }

        if health.current > 0 {
            if outcome != HitOutcome::Miss && !swinging {
                anim.play("hurt");
            }
            continue;
        }
        if is_mob {
            info!("{} was defeated", name(swing.target));
            kill(&mut commands, swing.target, &mut anim);
        } else if is_player {
            info!("{} has fallen", name(swing.target));
            anim.play("dead");
            commands
                .entity(swing.target)
                .insert((Dead { respawn_in: RESPAWN_SECS }, MoveIntent::default()))
                .remove::<(AttackOrder, Engaged, Swing, RestAnimation)>();
        }
    }
}
