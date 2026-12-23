//! Combat (PLAN.md §5.5, M6). A unit that is [`Engaged`] with a target in reach swings on its
//! attack-speed timer; damage lands on the attack animation's hit frame (or, from a bow, when
//! the arrow arrives). A swing that has started always lands, as a hit or a miss, even if the
//! target has stepped away meanwhile (as in RO: once the attack motion begins, it connects). Weapons differ in speed, reach and damage by target size (see
//! [`WeaponKind`]). Hits make passive monsters fight back, and a unit at 0 HP dies: monsters
//! play their death and respawn from their spawner, the player falls and respawns at the spawn
//! point (see `player`). Fighting puts the player in a stance that lasts a few seconds after
//! the fight (see `stance`).
//!
//! In co-op only the host rolls hits. A guest's swing that reaches its hit frame becomes a
//! [`SwingLanded`], which `net` sends to the host; the host's results come back as
//! [`DamageDealt`].

pub mod arrows;
pub mod element;
mod feedback;
pub mod formulas;
pub mod juice;
mod stance;
pub mod tactics;

pub use feedback::DisplayName;
pub use formulas::{Combatant, HitOutcome, Size, Stats, Weapon, WeaponKind};
pub use stance::CombatStance;

use bevy::{ecs::system::SystemParam, prelude::*};

use crate::level::walk_grid::WalkGrid;
use crate::mobs::ai::{Brain, Exposed, SpecialStrike};
use crate::mobs::{Dying, Mob, MobDef, kill};
use crate::movement::{Facing, MoveIntent, SimPosition, SimSystems};
use crate::net::NetRole;
use crate::orders::drop_everything;
use crate::player::Player;
use crate::rng::GameRng;
use crate::skills::{PlayingDead, SkillId};
use crate::sprite3d::{BodySheet, SpriteAnimation, SpriteSheet};
use crate::stealth::Concealed;
use element::Element;
use formulas::{crit_damage, roll_attack, roll_hit_damage};
use tactics::{Edge, EdgeFlags, high_ground, is_behind};

pub struct CombatPlugin;

impl Plugin for CombatPlugin {
    fn build(&self, app: &mut App) {
        app.add_message::<DamageDealt>()
            .add_message::<SwingLanded>()
            .add_message::<Healed>()
            .add_systems(
                FixedUpdate,
                (
                    tick_cooldowns,
                    start_swings,
                    resolve_swings,
                    resolve_special_strikes,
                    stance::update_stance,
                )
                    .chain()
                    .in_set(SimSystems::Combat),
            )
            .add_plugins((feedback::FeedbackPlugin, arrows::ArrowsPlugin, juice::JuicePlugin));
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

/// Spell points, spent on skills.
#[derive(Component, Reflect, Clone, Copy, Debug, PartialEq, Eq)]
#[reflect(Component)]
pub struct Sp {
    pub current: i32,
    pub max: i32,
}

impl Sp {
    pub fn full(max: i32) -> Self {
        Self { current: max, max }
    }
}

/// Who has hurt this monster and how much, for sharing its EXP (see `progression`).
#[derive(Component, Debug, Default)]
pub struct HitBy(pub Vec<(Entity, i32)>);

impl HitBy {
    pub fn record(&mut self, attacker: Entity, damage: i32) {
        match self.0.iter_mut().find(|(who, _)| *who == attacker) {
            Some((_, total)) => *total += damage,
            None => self.0.push((attacker, damage)),
        }
    }
}

/// HP restored (by a skill or an item), for the green numbers.
#[derive(Message, Clone, Copy, Debug)]
pub struct Healed {
    pub target: Entity,
    pub amount: i32,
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

/// An order to attack `target`: walk into melee range, face it, and swing (see `orders`).
#[derive(Debug)]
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

/// A swing in progress; it lands (hit or miss) when `until_hit` runs out, wherever the target
/// has got to.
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

/// One attack's result, for damage numbers, HP bars, sounds and logs.
#[derive(Message, Clone, Copy, Debug)]
pub struct DamageDealt {
    pub attacker: Entity,
    pub target: Entity,
    pub outcome: HitOutcome,
    /// The skill that struck, if it wasn't a plain swing.
    pub skill: Option<SkillId>,
    /// What its position and moment added (from behind, an ambush, a weak element...).
    pub edge: EdgeFlags,
}

/// A co-op guest's swing (its own character's: the only one it simulates) reached its hit frame
/// on `target`; the host rolls it (see `net`).
#[derive(Message, Clone, Copy, Debug)]
pub struct SwingLanded {
    pub target: Entity,
}

/// A player at 0 HP falls: plays "dead", stops whatever they were doing, and respawns after
/// [`RESPAWN_SECS`].
pub fn fall(commands: &mut Commands, entity: Entity, anim: &mut SpriteAnimation) {
    anim.play("dead");
    let mut player = commands.entity(entity);
    drop_everything(&mut player);
    player.insert((
        Dead {
            respawn_in: RESPAWN_SECS,
        },
        MoveIntent::default(),
    ));
}

fn tick_cooldowns(time: Res<Time>, mut cooldowns: Query<&mut AttackCooldown>) {
    for mut cooldown in &mut cooldowns {
        if cooldown.0 > 0.0 {
            cooldown.0 -= time.delta_secs();
        }
    }
}

/// Engaged units off cooldown start a swing: their weapon's attack animation restarts (sped up
/// when attacks come faster than it plays, as in RO) and the hit is timed to its hit frame. A
/// bow's hit lands when the arrow arrives instead.
#[allow(clippy::type_complexity)]
fn start_swings(
    mut commands: Commands,
    sheets: Res<Assets<SpriteSheet>>,
    arrows: Res<arrows::ArrowAssets>,
    mut units: Query<
        (
            Entity,
            &Engaged,
            &Combatant,
            &SimPosition,
            &mut AttackCooldown,
            &mut SpriteAnimation,
            Option<&BodySheet>,
        ),
        (Without<Swing>, Without<Dying>, Without<Dead>),
    >,
    positions: Query<&SimPosition>,
) {
    for (entity, engaged, fighter, pos, mut cooldown, mut anim, body) in &mut units {
        if cooldown.0 > 0.0 {
            continue;
        }
        cooldown.0 = fighter.attack_delay;
        let sheet = body.and_then(|b| sheets.get(&b.0));
        // A body without this weapon's own attack uses the plain one.
        let name = Some(fighter.weapon.attack_animation())
            .filter(|name| sheet.is_none_or(|s| s.animation(name).is_some()))
            .unwrap_or("attack");
        let (duration, hit_at) = sheet.and_then(|s| s.timing(name)).unwrap_or((0.4, 0.2));
        let speed = (duration / fighter.attack_delay).max(1.0);
        anim.restart(name);
        anim.speed = speed;
        let release = hit_at / speed;
        let mut until_hit = release;
        if fighter.weapon.ranged() {
            let distance = positions
                .get(engaged.0)
                .map_or(0.0, |t| t.current.distance(pos.current));
            let flight = distance / arrows::ARROW_SPEED;
            until_hit += flight;
            arrows::shoot(&mut commands, &arrows, entity, engaged.0, release, flight);
        }
        commands.entity(entity).insert(Swing {
            target: engaged.0,
            until_hit,
        });
    }
}

/// Everything a hit can land on, and what landing it touches.
pub type Hittable<'w, 's> = Query<
    'w,
    's,
    (
        &'static Combatant,
        &'static SimPosition,
        &'static mut Health,
        &'static mut SpriteAnimation,
        Option<&'static mut Brain>,
        Option<&'static mut HitBy>,
        Has<Swing>,
        Has<Mob>,
        Has<Player>,
    ),
    // Someone playing dead can't be hit (see `skills`).
    (Without<Dying>, Without<Dead>, Without<PlayingDead>),
>;

/// Lands a rolled hit (a swing's or a skill's) on `target`, on the authority: takes the HP,
/// tells the damage numbers and sounds (`DamageDealt`), records who did it (EXP), makes a passive
/// monster fight back, plays the hurt animation, and fells the target at 0 HP. False if the
/// target can't be hit (gone, dying, playing dead).
#[allow(clippy::too_many_arguments)]
pub fn land_hit(
    commands: &mut Commands,
    targets: &mut Hittable,
    damage_out: &mut MessageWriter<DamageDealt>,
    names: &Query<&Name>,
    attacker: Entity,
    target: Entity,
    outcome: HitOutcome,
    skill: Option<SkillId>,
    edge: EdgeFlags,
) -> bool {
    let Ok((_, _, mut health, mut anim, brain, hit_by, swinging, is_mob, is_player)) = targets.get_mut(target) else {
        return false;
    };
    health.current -= outcome.damage();
    if let Some(mut hit_by) = hit_by {
        hit_by.record(attacker, outcome.damage());
    }
    damage_out.write(DamageDealt {
        attacker,
        target,
        outcome,
        skill,
        edge,
    });
    let name = |e: Entity| names.get(e).map_or("?".to_string(), |n| n.to_string());
    let with = skill.map_or(String::new(), |s| format!(" [{}]", s.def().name));
    info!(
        "{} -> {}: {:?}{with} (HP {}/{})",
        name(attacker),
        name(target),
        outcome,
        health.current,
        health.max
    );

    // Monsters fight back (unless already busy fighting or mid-special).
    if let Some(mut brain) = brain {
        brain.provoke(attacker);
    }

    if health.current > 0 {
        if outcome != HitOutcome::Miss && !swinging {
            anim.play("hurt");
        }
    } else if is_mob {
        info!("{} was defeated", name(target));
        kill(commands, target, &mut anim);
    } else if is_player {
        info!("{} has fallen", name(target));
        fall(commands, target, &mut anim);
    }
    true
}

/// Reads what a blow's position and moment add (see [`tactics`]).
#[derive(SystemParam)]
pub struct Edges<'w, 's> {
    units: Query<
        'w,
        's,
        (
            &'static SimPosition,
            Option<&'static Facing>,
            Option<&'static Mob>,
            Option<&'static Exposed>,
            Option<&'static Concealed>,
        ),
    >,
    defs: Res<'w, Assets<MobDef>>,
    grid: Option<Res<'w, WalkGrid>>,
}

impl Edges<'_, '_> {
    /// The edge of a blow of `element` from `attacker` on `target`.
    pub fn edge(&self, attacker: Entity, target: Entity, element: Element) -> Edge {
        let (Ok((from, ..)), Ok((at, facing, mob, exposed, _))) = (self.units.get(attacker), self.units.get(target))
        else {
            return Edge::default();
        };
        let ambush = self
            .units
            .get(attacker)
            .is_ok_and(|(.., concealed)| concealed.is_some());
        let def = mob.and_then(|m| self.defs.get(&m.def));
        let behind = facing.is_some_and(|f| is_behind(at.current, f.0, from.current));
        let height = |p: &SimPosition| self.grid.as_ref().map_or(0.0, |g| g.height_at(p.current));
        Edge {
            element: element.against(def.map_or(Element::Neutral, |d| d.element)),
            // Only a monster with a weak back takes more from behind (a blob has none).
            back: def.filter(|d| behind && d.back > 1.0).map(|d| d.back),
            behind,
            high_ground: high_ground(height(from), height(at)),
            ambush,
            exposed: exposed.map(|e| e.bonus),
        }
    }

    /// Whether `attacker` stands behind `target` (for skills that need it, like Back Stab).
    pub fn behind(&self, attacker: Entity, target: Entity) -> bool {
        match (self.units.get(attacker), self.units.get(target)) {
            (Ok((from, ..)), Ok((at, Some(facing), ..))) => is_behind(at.current, facing.0, from.current),
            _ => false,
        }
    }
}

#[allow(clippy::type_complexity, clippy::too_many_arguments)]
fn resolve_swings(
    mut commands: Commands,
    time: Res<Time>,
    mut rng: ResMut<GameRng>,
    role: Res<NetRole>,
    mut damage_out: MessageWriter<DamageDealt>,
    mut landed: MessageWriter<SwingLanded>,
    names: Query<&Name>,
    mut swings: Query<(Entity, &mut Swing, &Combatant), (Without<Dying>, Without<Dead>)>,
    mut targets: Hittable,
    edges: Edges,
) {
    for (attacker, mut swing, fighter) in &mut swings {
        swing.until_hit -= time.delta_secs();
        if swing.until_hit > 0.0 {
            continue;
        }
        commands.entity(attacker).remove::<Swing>();
        // A started swing always lands: only a target that is gone (or down) escapes it.
        let Ok((defender, ..)) = targets.get(swing.target) else {
            continue;
        };
        if !role.has_authority() {
            landed.write(SwingLanded { target: swing.target });
            continue;
        }

        let defender = *defender;
        // A weapon swing is Neutral; its position and moment may add to it.
        let edge = edges.edge(attacker, swing.target, Element::Neutral);
        let fighter = Combatant {
            hit: fighter.hit + edge.hit_bonus(),
            ..*fighter
        };
        let roll = |rng: &mut GameRng| {
            let outcome = roll_attack(&fighter, &defender, rng);
            edge.apply(
                outcome,
                || roll_hit_damage(&fighter, &defender, rng),
                || crit_damage(&fighter, &defender),
            )
        };
        let outcome = roll(&mut rng);
        land_hit(
            &mut commands,
            &mut targets,
            &mut damage_out,
            &names,
            attacker,
            swing.target,
            outcome,
            None,
            edge.flags(),
        );
        // A Thief's Double Attack: the dagger strikes again.
        if outcome != HitOutcome::Miss && fighter.double_attack > 0.0 && rng.unit() < fighter.double_attack {
            let again = roll(&mut rng);
            land_hit(
                &mut commands,
                &mut targets,
                &mut damage_out,
                &names,
                attacker,
                swing.target,
                again,
                None,
                edge.flags(),
            );
        }
    }
}

/// A monster's special attack reached a player (see `mobs::ai`): rolled like a swing, with the
/// monster's attack scaled by the special's power. Getting out of the warning is the defence.
#[allow(clippy::too_many_arguments)]
fn resolve_special_strikes(
    mut commands: Commands,
    mut rng: ResMut<GameRng>,
    role: Res<NetRole>,
    mut strikes: MessageReader<SpecialStrike>,
    mut damage_out: MessageWriter<DamageDealt>,
    names: Query<&Name>,
    fighters: Query<&Combatant, With<Mob>>,
    mut targets: Hittable,
) {
    if !role.has_authority() {
        strikes.clear();
        return;
    }
    for strike in strikes.read() {
        let Ok(monster) = fighters.get(strike.attacker) else {
            continue;
        };
        let Ok((defender, ..)) = targets.get(strike.target) else {
            continue;
        };
        let defender = *defender;
        let scale = |atk: i32| (atk as f32 * strike.power).round() as i32;
        let blow = Combatant {
            atk_min: scale(monster.atk_min),
            atk_max: scale(monster.atk_max),
            ..*monster
        };
        let outcome = roll_attack(&blow, &defender, &mut rng);
        land_hit(
            &mut commands,
            &mut targets,
            &mut damage_out,
            &names,
            strike.attacker,
            strike.target,
            outcome,
            None,
            EdgeFlags::default(),
        );
    }
}

#[cfg(test)]
mod tests {
    use bevy::{ecs::message::Messages, time::TimeUpdateStrategy};
    use std::time::Duration;

    use super::*;

    /// Whatever a player was doing when they fell is over: nothing carries on after they respawn.
    #[test]
    fn falling_ends_hiding() {
        let mut world = World::new();
        let mut anim = SpriteAnimation::new("sit");
        let player = world
            .spawn(crate::stealth::Hiding {
                drain_every: 4.0,
                until_drain: 4.0,
            })
            .id();
        fall(&mut world.commands(), player, &mut anim);
        world.flush();
        assert!(world.get::<Dead>(player).is_some());
        assert!(world.get::<crate::stealth::Hiding>(player).is_none(), "still hiding");
    }

    const STATS: Stats = Stats {
        level: 5,
        str: 10,
        agi: 5,
        vit: 5,
        int: 1,
        dex: 10,
        luk: 1,
    };

    #[test]
    fn a_started_swing_lands_even_if_the_target_walked_away() {
        let mut app = App::new();
        app.add_plugins(MinimalPlugins)
            .insert_resource(TimeUpdateStrategy::ManualDuration(Duration::from_millis(50)))
            .insert_resource(GameRng::seeded(1))
            .init_resource::<NetRole>()
            .init_resource::<Assets<MobDef>>()
            .add_message::<DamageDealt>()
            .add_message::<SwingLanded>()
            .add_systems(Update, resolve_swings);
        // The target is thirty cells off by the time the swing reaches its hit frame.
        let target = app
            .world_mut()
            .spawn((
                Name::new("Runner"),
                Combatant::for_monster(&STATS, (1, 2), 0, 1.0, Size::Small),
                SimPosition::at(Vec2::new(30.0, 0.0)),
                Health::full(500),
                SpriteAnimation::new("walk"),
            ))
            .id();
        app.world_mut().spawn((
            Name::new("Swinger"),
            Combatant::for_player(&STATS, None),
            SimPosition::at(Vec2::ZERO),
            Swing {
                target,
                until_hit: 0.03,
            },
        ));
        app.update();
        app.update();
        // One blow resolved, hit or miss.
        assert_eq!(app.world().resource::<Messages<DamageDealt>>().len(), 1);
    }
}
