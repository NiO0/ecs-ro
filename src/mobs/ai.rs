//! Monster AI (PLAN.md §5.6), run by whoever has authority, in the fixed step.
//!
//! - **Perception:** a monster sees ahead (a [`SIGHT_CONE_DEG`] cone out to its `view_range`)
//!   and hears all round, closer ([`HEARING`] cells). A concealed player (tall grass, see
//!   `stealth`) is only noticed up close; one hidden by the Hiding skill not at all, unless the
//!   monster detects hiding.
//! - **States:** Idle and Wander; Alert (a fight heard nearby: an aggressive monster goes to look;
//!   a passive one minds its own business); Chase;
//!   Search (it lost sight of its target: it goes where it last saw it and looks around before
//!   giving up); Return home; Flee (a coward runs when badly hurt); Windup → Special → Exposed (a
//!   telegraphed special attack, then a moment of weakness, see `Special`); Skirmish (a darting
//!   monster hops back after a blow and circles before coming in again).
//! - **Turning:** monsters turn one 45° step at a time (their `turn_secs`) and only attack what
//!   they face, so a quick player can get behind them.
//! - **Packs:** a `pack` monster joins a fight its own kind starts within [`PACK_CALL`] cells.
//!
//! Chasers claim different cells around their target, so they surround it instead of stacking.
//! In co-op every party member is fair game, and only the host thinks for its monsters.

use std::collections::HashMap;

use bevy::prelude::*;

use super::{Aggro, Dying, Mob, MobDef, Special, SpecialKind, random_walkable_cell};
use crate::combat::{AttackCooldown, DamageDealt, Dead, Engaged, Health, melee_reach};
use crate::level::walk_grid::{MonsterGrid, WalkGrid};
use crate::movement::{
    Dash, Dir8, Facing, MoveIntent, Mover, SimPosition, SimSystems, cell_center_2d, follow_path, into_waypoints,
};
use crate::net::{RemotePlayer, has_authority};
use crate::player::Player;
use crate::rng::GameRng;
use crate::skills::PlayingDead;
use crate::stealth::{COVER_SIGHT, Concealed};

pub struct AiPlugin;

impl Plugin for AiPlugin {
    fn build(&self, app: &mut App) {
        app.init_resource::<AiPaused>()
            .init_resource::<Noises>()
            .add_message::<SpecialStrike>()
            .add_systems(Update, hear_fights)
            .add_systems(FixedUpdate, think.in_set(SimSystems::Intent).run_if(has_authority));
    }
}

/// When set (F7), every monster stands still.
#[derive(Resource, Default)]
pub struct AiPaused(pub bool);

#[derive(Reflect, Clone, Copy, Debug, PartialEq)]
pub enum BrainState {
    Idle,
    Wander,
    /// Heard a fight here: going to look.
    Alert(Vec2),
    Chase(Entity),
    /// Lost sight of its target: going to where it was last seen, then looking around.
    Search(Entity),
    Return,
    /// Running from this attacker.
    Flee(Entity),
    /// Winding up its special at this spot (where the target stood).
    Windup(Entity, Vec2),
    /// Carrying out its special (dashing or leaping).
    Special(Entity),
    /// Left open after its special.
    Exposed(Entity),
    /// Darting back out after a blow, circling (`side` is which way round).
    Skirmish(Entity, f32),
}

impl BrainState {
    /// Not fighting anyone: going about its business.
    pub fn calm(self) -> bool {
        matches!(
            self,
            BrainState::Idle | BrainState::Wander | BrainState::Alert(_) | BrainState::Return
        )
    }
}

#[derive(Component, Reflect, Debug)]
#[reflect(Component)]
pub struct Brain {
    pub state: BrainState,
    pub home: IVec2,
    pub wander_radius: i32,
    /// Seconds until the next decision in the current state.
    pub timer: f32,
    /// Remaining waypoints; the next one is last.
    pub path: Vec<IVec2>,
    /// The cell next to the target this monster is heading for while chasing.
    pub goal: Option<IVec2>,
    /// Where its target was last seen, and how long ago.
    pub last_seen: Option<Vec2>,
    pub unseen_for: f32,
    /// Seconds until its special is ready, and until it may flee again.
    pub special_ready: f32,
    pub flee_ready: f32,
    /// Time towards its next 45° turn.
    pub turning: f32,
    /// It has called its pack to the current fight.
    pub rallied: bool,
    /// Players its current special has already struck (a lunge strikes each once).
    pub struck: Vec<Entity>,
}

impl Brain {
    pub fn new(home: IVec2, wander_radius: i32, first_wait: f32) -> Self {
        Self {
            state: BrainState::Idle,
            home,
            wander_radius,
            timer: first_wait,
            path: Vec::new(),
            goal: None,
            last_seen: None,
            unseen_for: 0.0,
            special_ready: 2.0,
            flee_ready: 0.0,
            turning: 0.0,
            rallied: false,
            struck: Vec::new(),
        }
    }

    /// Stores a path from `find_path` (start cell first) as waypoints.
    fn set_path(&mut self, cells: Vec<IVec2>) {
        self.path = into_waypoints(cells);
    }

    /// Something hit it: unless it's already fighting (or mid-special), it goes after them.
    pub fn provoke(&mut self, attacker: Entity) {
        if self.state.calm() || matches!(self.state, BrainState::Search(_)) {
            self.chase(attacker);
        }
    }

    fn chase(&mut self, target: Entity) {
        self.state = BrainState::Chase(target);
        self.path.clear();
        self.timer = 0.0;
        self.unseen_for = 0.0;
        self.rallied = false;
    }
}

/// A monster's special attack reached a player: roll it (see `combat`).
#[derive(Message, Clone, Copy, Debug)]
pub struct SpecialStrike {
    pub attacker: Entity,
    pub target: Entity,
    /// Damage as a multiple of the monster's normal attack.
    pub power: f32,
}

/// The monster is open to punishment: it takes `bonus` times the damage, and every blow lands
/// critically (see `combat::tactics`).
#[derive(Component, Debug, Clone, Copy)]
pub struct Exposed {
    pub bonus: f32,
}

/// The monster is winding up a special at `to` (for the warning shown on the ground, see
/// `tells`).
#[derive(Component, Debug, Clone, Copy)]
pub struct Telegraph {
    pub kind: SpecialKind,
    pub to: Vec2,
    pub total: f32,
    pub remaining: f32,
}

/// A monster mid-leap: how far its dash had to go (for the arc, see `tells`).
#[derive(Component, Debug, Clone, Copy)]
pub struct Leaping {
    pub distance: f32,
    /// How high (world units) the arc goes.
    pub height: f32,
}

/// Fights going on recently, which calm monsters nearby hear.
#[derive(Resource, Default)]
pub struct Noises(Vec<(Vec2, f32)>);

/// A chase ends once the target is this far from the monster (wherever it has got to).
const LEASH: f32 = 14.0;
const CHASE_REPATH_SECS: f32 = 0.5;
/// The sight cone's full width, and how far a monster hears all round (cells).
pub const SIGHT_CONE_DEG: f32 = 150.0;
pub const HEARING: f32 = 2.0;
/// A target out of sight this long is lost: the monster starts searching.
const LOSE_AFTER: f32 = 1.2;
const SEARCH_SECS: f32 = 4.0;
/// A fight this near is heard (cells); a heard noise lingers this long.
const NOISE_RANGE: f32 = 7.0;
const NOISE_SECS: f32 = 0.6;
/// A pack monster answers its kind's fights this far away (cells).
pub const PACK_CALL: f32 = 7.0;
/// Dash speeds (cells per second): a lunge, and how long a leap takes.
const LUNGE_SPEED: f32 = 13.0;
const LEAP_SECS: f32 = 0.42;
/// How close (cells) a lunge passes or a leap lands to strike a player.
const LUNGE_WIDTH: f32 = 0.9;
const LEAP_RADIUS: f32 = 1.3;
/// A skirmisher hops back this far, then circles for a moment; how often it does after a blow.
const SKIRMISH_HOP: f32 = 1.8;
const SKIRMISH_CHANCE: f32 = 0.35;
const FLEE_SECS: f32 = 2.5;
/// How high (world units) a leaping monster arcs.
const LEAP_HEIGHT: f32 = 1.4;
const FLEE_COOLDOWN: f32 = 10.0;

/// Whether a monster at `here` facing `facing` notices a player at `target`.
pub fn perceives(
    here: Vec2,
    facing: Dir8,
    view_range: f32,
    detects_hidden: bool,
    target: Vec2,
    concealed: Option<Concealed>,
) -> bool {
    let to = target - here;
    let distance = to.length();
    match concealed {
        Some(Concealed { hidden: true }) if !detects_hidden => false,
        Some(_) => distance <= COVER_SIGHT,
        None => {
            if distance <= HEARING {
                return true;
            }
            let half_cone = (SIGHT_CONE_DEG / 2.0).to_radians().cos();
            distance <= view_range && to.normalize_or_zero().dot(facing.to_vec()) >= half_cone
        }
    }
}

/// Turns one 45° step towards `goal` every `turn_secs`; true once facing it (within a step).
fn turn_to(brain: &mut Brain, facing: &mut Facing, goal: Dir8, turn_secs: f32, dt: f32) -> bool {
    if facing.0 == goal {
        brain.turning = 0.0;
        return true;
    }
    brain.turning += dt;
    while brain.turning >= turn_secs && facing.0 != goal {
        brain.turning -= turn_secs;
        facing.0 = facing.0.turn_toward(goal);
    }
    facing.0.steps_to(goal) <= 1
}

/// Fights make noise: calm monsters nearby come to look.
fn hear_fights(
    time: Res<Time>,
    mut noises: ResMut<Noises>,
    mut blows: MessageReader<DamageDealt>,
    positions: Query<&SimPosition>,
) {
    let dt = time.delta_secs();
    noises.0.retain_mut(|(_, ttl)| {
        *ttl -= dt;
        *ttl > 0.0
    });
    for blow in blows.read() {
        if let Ok(pos) = positions.get(blow.target) {
            noises.0.push((pos.current, NOISE_SECS));
        }
    }
}

#[allow(clippy::too_many_arguments, clippy::type_complexity)]
fn think(
    mut commands: Commands,
    time: Res<Time>,
    paused: Res<AiPaused>,
    noises: Res<Noises>,
    // Buildings are blocked on it: monsters never wander or chase indoors.
    grid: MonsterGrid,
    defs: Res<Assets<MobDef>>,
    mut rng: ResMut<GameRng>,
    mut strikes: MessageWriter<SpecialStrike>,
    // Someone playing dead (see `skills`) isn't worth a look.
    players: Query<
        (Entity, &SimPosition, Option<&Concealed>),
        (
            Or<(With<Player>, With<RemotePlayer>)>,
            Without<Dead>,
            Without<PlayingDead>,
        ),
    >,
    mut mobs: Query<
        (
            Entity,
            &Mob,
            (&Mover, &SimPosition, &mut MoveIntent, &mut Facing),
            &mut Brain,
            (&Health, &AttackCooldown, Option<&Engaged>, Option<&Dash>),
        ),
        Without<Dying>,
    >,
) {
    let Some(grid) = grid.get() else {
        return;
    };
    let dt = time.delta_secs();

    // Where every monster stands and which cell each chaser has claimed, so they spread out.
    let cells: Vec<(Entity, IVec2)> = mobs
        .iter()
        .map(|(e, _, (_, pos, ..), ..)| (e, WalkGrid::cell_at(pos.current)))
        .collect();
    let mut claims: HashMap<IVec2, Entity> = mobs
        .iter()
        .filter_map(|(e, _, _, brain, _)| brain.goal.map(|g| (g, e)))
        .collect();
    // Pack calls this step: (kind, where, target).
    let mut calls: Vec<(AssetId<MobDef>, Vec2, Entity)> = Vec::new();

    for (me, mob, (mover, pos, mut intent, mut facing), mut brain, (health, cooldown, engaged, dash)) in &mut mobs {
        intent.0 = Vec2::ZERO;
        let Some(def) = defs.get(&mob.def) else {
            continue;
        };
        brain.special_ready -= dt;
        brain.flee_ready -= dt;
        let mut engage = None;
        if paused.0 {
            set_engaged(&mut commands, me, engaged, None);
            continue;
        }
        let here = pos.current;
        let cell = WalkGrid::cell_at(here);
        let step = mover.speed * dt;
        let sees = |target: Entity, facing: Dir8| {
            players
                .get(target)
                .ok()
                .filter(|(_, p, c)| perceives(here, facing, def.view_range, def.detects_hidden, p.current, c.copied()))
        };

        // Calm monsters: an aggressive one notices players it can see, and goes to look at a fight
        // it hears. A passive one only fights back when struck (see `combat::land_hit`).
        if brain.state.calm() || matches!(brain.state, BrainState::Search(_)) {
            let seen = players
                .iter()
                .filter(|(_, p, c)| {
                    perceives(
                        here,
                        facing.0,
                        def.view_range,
                        def.detects_hidden,
                        p.current,
                        c.copied(),
                    )
                })
                .min_by(|a, b| a.1.current.distance(here).total_cmp(&b.1.current.distance(here)));
            match (def.aggro, seen, brain.state) {
                (_, Some((target, ..)), BrainState::Search(lost)) if target == lost => brain.chase(target),
                (Aggro::Aggressive, Some((target, ..)), _) => brain.chase(target),
                (Aggro::Aggressive, _, state) if state.calm() && !matches!(state, BrainState::Alert(_)) => {
                    if let Some((at, _)) = noises.0.iter().find(|(at, _)| at.distance(here) <= NOISE_RANGE) {
                        brain.state = BrainState::Alert(*at);
                        brain.path.clear();
                        brain.timer = SEARCH_SECS;
                    }
                }
                _ => {}
            }
        }

        // A coward runs when badly hurt.
        if let (Some(share), BrainState::Chase(target) | BrainState::Skirmish(target, _)) =
            (def.flee_below, brain.state)
            && health.current as f32 <= health.max as f32 * share
            && brain.flee_ready <= 0.0
        {
            brain.state = BrainState::Flee(target);
            brain.timer = FLEE_SECS;
            brain.flee_ready = FLEE_COOLDOWN;
            brain.path.clear();
        }

        let taken = |c: IVec2, claims: &HashMap<IVec2, Entity>| {
            cells.iter().any(|&(e, at)| e != me && at == c) || claims.get(&c).is_some_and(|&e| e != me)
        };
        match brain.state {
            BrainState::Idle => {
                brain.timer -= dt;
                if brain.timer <= 0.0 {
                    let radius = brain.wander_radius;
                    let path = random_walkable_cell(grid, &mut rng, brain.home, radius)
                        .and_then(|goal| grid.find_path(cell, goal, radius as u32 * 3));
                    match path {
                        Some(path) if path.len() > 1 => {
                            brain.set_path(path);
                            brain.state = BrainState::Wander;
                        }
                        _ => brain.timer = 1.0,
                    }
                }
            }
            BrainState::Wander => {
                intent.0 = follow_path(&mut brain.path, here, step);
                if brain.path.is_empty() {
                    brain.state = BrainState::Idle;
                    brain.timer = rng.range_f32(2.0, 5.0);
                }
            }
            BrainState::Alert(_) | BrainState::Search(_) if brain.timer > 0.0 => {
                let spot = match brain.state {
                    BrainState::Alert(at) => at,
                    _ => brain.last_seen.unwrap_or(here),
                };
                brain.timer -= dt;
                if here.distance(spot) > 1.0 {
                    if brain.path.is_empty() {
                        match grid.find_path(cell, WalkGrid::cell_at(spot), 60) {
                            Some(path) if path.len() > 1 => brain.set_path(path),
                            _ => brain.timer = 0.0,
                        }
                    }
                    intent.0 = follow_path(&mut brain.path, here, step);
                } else {
                    // There: look around, one turn at a time.
                    let goal = Dir8::ALL[((brain.timer * 1.5) as usize) % 8];
                    turn_to(&mut brain, &mut facing, goal, def.turn_secs * 2.0, dt);
                }
            }
            BrainState::Alert(_) | BrainState::Search(_) => {
                brain.state = BrainState::Return;
                brain.path.clear();
            }
            BrainState::Return => {
                if brain.path.is_empty() {
                    match grid.find_path(cell, brain.home, 200) {
                        Some(path) if path.len() > 1 => brain.set_path(path),
                        _ => {
                            brain.state = BrainState::Idle;
                            brain.timer = rng.range_f32(1.0, 3.0);
                        }
                    }
                }
                intent.0 = follow_path(&mut brain.path, here, step);
            }
            BrainState::Flee(from) => {
                brain.timer -= dt;
                let away = players.get(from).map_or(Vec2::ZERO, |(_, p, _)| here - p.current);
                intent.0 = away.normalize_or_zero();
                if brain.timer <= 0.0 {
                    brain.chase(from);
                }
            }
            BrainState::Chase(target) => {
                let Ok((_, target_pos, _)) = players.get(target) else {
                    give_up(&mut brain);
                    set_engaged(&mut commands, me, engaged, None);
                    continue;
                };
                let t = target_pos.current;
                if t.distance(here) > LEASH || !grid.is_walkable(WalkGrid::cell_at(t)) {
                    give_up(&mut brain);
                    set_engaged(&mut commands, me, engaged, None);
                    continue;
                }
                if !brain.rallied {
                    brain.rallied = true;
                    if def.pack {
                        calls.push((mob.def.id(), here, target));
                    }
                }
                // Lost from sight long enough: go and look where it was.
                if sees(target, facing.0).is_some() {
                    brain.last_seen = Some(t);
                    brain.unseen_for = 0.0;
                } else {
                    brain.unseen_for += dt;
                    if brain.unseen_for >= LOSE_AFTER {
                        brain.state = BrainState::Search(target);
                        brain.timer = SEARCH_SECS;
                        brain.path.clear();
                        set_engaged(&mut commands, me, engaged, None);
                        continue;
                    }
                }
                let distance = t.distance(here);
                // Its special, when ready, in range and in sight: wind up at where the target stands.
                if let Some(special) = def.special
                    && brain.special_ready <= 0.0
                    && brain.unseen_for == 0.0
                    && (special.range.0..=special.range.1).contains(&distance)
                {
                    brain.state = BrainState::Windup(target, t);
                    brain.timer = special.windup;
                    brain.path.clear();
                    if let Some(dir) = Dir8::from_vec(t - here) {
                        facing.set_if_neq(Facing(dir));
                    }
                    commands.entity(me).try_insert(Telegraph {
                        kind: special.kind,
                        to: t,
                        total: special.windup,
                        remaining: special.windup,
                    });
                    set_engaged(&mut commands, me, engaged, None);
                    continue;
                }
                // A darting monster hops back out after landing a blow.
                if def.skirmish
                    && engaged.is_some()
                    && cooldown.0 > def.attack_delay - dt * 1.5
                    && rng.unit() < SKIRMISH_CHANCE
                {
                    let away = (here - t).normalize_or(Vec2::X);
                    commands.entity(me).try_insert(Dash {
                        velocity: away * 7.0,
                        remaining: SKIRMISH_HOP,
                    });
                    let side = if rng.unit() < 0.5 { 1.0 } else { -1.0 };
                    brain.state = BrainState::Skirmish(target, side);
                    brain.timer = rng.range_f32(0.8, 1.4);
                    set_engaged(&mut commands, me, engaged, None);
                    continue;
                }
                // Another monster got to this cell first: find another spot.
                let crowded = cells
                    .iter()
                    .any(|&(e, at)| e != me && at == cell && e.index() < me.index());
                let reach = melee_reach(engaged == Some(&Engaged(target)));
                if distance <= reach && !crowded {
                    brain.path.clear();
                    // It turns to face its target, and strikes once it does.
                    if let Some(dir) = Dir8::from_vec(t - here)
                        && turn_to(&mut brain, &mut facing, dir, def.turn_secs, dt)
                    {
                        engage = Some(target);
                    }
                } else {
                    brain.timer -= dt;
                    let goal_lost = brain.goal.is_some_and(|g| taken(g, &claims));
                    if brain.timer <= 0.0 || brain.path.is_empty() || goal_lost {
                        brain.timer = CHASE_REPATH_SECS;
                        if let Some(old) = brain.goal.take()
                            && claims.get(&old) == Some(&me)
                        {
                            claims.remove(&old);
                        }
                        let target_cell = WalkGrid::cell_at(t);
                        brain.goal = free_cell_beside(grid, target_cell, here, |c| taken(c, &claims));
                        if let Some(goal) = brain.goal {
                            claims.insert(goal, me);
                        }
                        let goal = brain.goal.unwrap_or(target_cell);
                        match grid.find_path(cell, goal, LEASH as u32 * 3) {
                            Some(path) => brain.set_path(path),
                            None => brain.path.clear(),
                        }
                    }
                    intent.0 = follow_path(&mut brain.path, here, step);
                    if brain.path.is_empty() {
                        // At the goal cell (or no path): close the last gap directly.
                        intent.0 = (t - here).normalize_or_zero();
                    }
                }
            }
            BrainState::Windup(target, to) => {
                brain.timer -= dt;
                if brain.timer > 0.0 {
                    continue;
                }
                let Some(special) = def.special else {
                    brain.chase(target);
                    continue;
                };
                commands.entity(me).remove::<Telegraph>();
                let to_spot = to - here;
                let (velocity, distance) = match special.kind {
                    // Straight through where the target stood, and a little past.
                    SpecialKind::Lunge => {
                        let distance = (to_spot.length() + 1.0).min(special.range.1 + 1.0);
                        (to_spot.normalize_or(Vec2::X) * LUNGE_SPEED, distance)
                    }
                    SpecialKind::Leap => {
                        let distance = to_spot.length();
                        (
                            to_spot.normalize_or(Vec2::X) * (distance / LEAP_SECS).max(1.0),
                            distance,
                        )
                    }
                };
                commands.entity(me).try_insert(Dash {
                    velocity,
                    remaining: distance,
                });
                if special.kind == SpecialKind::Leap {
                    commands.entity(me).try_insert(Leaping {
                        distance,
                        height: LEAP_HEIGHT,
                    });
                }
                brain.state = BrainState::Special(target);
                brain.timer = 2.0;
                brain.goal = None;
                brain.path.clear();
                brain.struck.clear();
            }
            BrainState::Special(target) => {
                brain.timer -= dt;
                let Some(special) = def.special else {
                    brain.chase(target);
                    continue;
                };
                let dashing = dash.is_some() && brain.timer > 0.0;
                if special.kind == SpecialKind::Lunge {
                    // Strike whoever the lunge passes through, each once.
                    for (player, p, _) in &players {
                        if p.current.distance(here) <= LUNGE_WIDTH && !brain.struck.contains(&player) {
                            strikes.write(SpecialStrike {
                                attacker: me,
                                target: player,
                                power: special.power,
                            });
                            brain.struck.push(player);
                        }
                    }
                }
                if dashing {
                    continue;
                }
                if special.kind == SpecialKind::Leap {
                    commands.entity(me).remove::<Leaping>();
                    for (player, p, _) in &players {
                        if p.current.distance(here) <= LEAP_RADIUS {
                            strikes.write(SpecialStrike {
                                attacker: me,
                                target: player,
                                power: special.power,
                            });
                        }
                    }
                }
                expose(&mut commands, me, &mut brain, target, special);
            }
            BrainState::Exposed(target) => {
                brain.timer -= dt;
                if brain.timer <= 0.0 {
                    commands.entity(me).remove::<Exposed>();
                    brain.chase(target);
                }
            }
            BrainState::Skirmish(target, side) => {
                brain.timer -= dt;
                if let Ok((_, p, _)) = players.get(target)
                    && dash.is_none()
                {
                    // Circle round the target, a couple of cells off.
                    let from = here - p.current;
                    let round = Vec2::new(-from.y, from.x).normalize_or_zero() * side;
                    let keep = from.normalize_or_zero() * (2.2 - from.length()).clamp(-1.0, 1.0);
                    intent.0 = (round + keep).normalize_or_zero();
                }
                if brain.timer <= 0.0 {
                    brain.chase(target);
                }
            }
        }
        if !matches!(brain.state, BrainState::Chase(_)) {
            brain.goal = None;
        }
        set_engaged(&mut commands, me, engaged, engage);
    }

    // Pack monsters answer their kind's calls.
    if !calls.is_empty() {
        for (_, mob, (_, pos, ..), mut brain, _) in &mut mobs {
            if !brain.state.calm() || !defs.get(&mob.def).is_some_and(|d| d.pack) {
                continue;
            }
            if let Some((_, _, target)) = calls
                .iter()
                .find(|(kind, at, _)| *kind == mob.def.id() && at.distance(pos.current) <= PACK_CALL)
            {
                brain.chase(*target);
            }
        }
    }
}

/// The special has gone off: the monster is left open for a moment.
fn expose(commands: &mut Commands, me: Entity, brain: &mut Brain, target: Entity, special: Special) {
    brain.special_ready = special.cooldown;
    brain.path.clear();
    if special.exposed > 0.0 {
        brain.state = BrainState::Exposed(target);
        brain.timer = special.exposed;
        commands.entity(me).try_insert(Exposed {
            bonus: special.exposed_bonus,
        });
    } else {
        brain.chase(target);
    }
}

fn give_up(brain: &mut Brain) {
    brain.state = BrainState::Return;
    brain.path.clear();
    brain.goal = None;
}

fn set_engaged(commands: &mut Commands, me: Entity, current: Option<&Engaged>, wanted: Option<Entity>) {
    match (wanted, current) {
        (Some(target), current) if current != Some(&Engaged(target)) => {
            commands.entity(me).try_insert(Engaged(target));
        }
        (None, Some(_)) => {
            commands.entity(me).remove::<Engaged>();
        }
        _ => {}
    }
}

/// The free walkable cell next to `target` closest to `from`, if any.
fn free_cell_beside(grid: &WalkGrid, target: IVec2, from: Vec2, taken: impl Fn(IVec2) -> bool) -> Option<IVec2> {
    (-1..=1)
        .flat_map(|dz| (-1..=1).map(move |dx| target + IVec2::new(dx, dz)))
        .filter(|&c| c != target && grid.is_walkable(c) && !taken(c))
        .min_by(|a, b| {
            let da = cell_center_2d(*a).distance_squared(from);
            let db = cell_center_2d(*b).distance_squared(from);
            da.total_cmp(&db)
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn free_cell_beside_skips_taken_and_blocked_cells() {
        let mut grid = WalkGrid::new(IVec2::splat(-5), IVec2::splat(10));
        grid.block(IVec2::new(1, 0));
        let from = Vec2::new(3.5, 0.5); // east of the target
        // Nearest free neighbour of (0, 0) seen from the east: (1, 0) is blocked, so a diagonal.
        let first = free_cell_beside(&grid, IVec2::ZERO, from, |_| false).unwrap();
        assert!(first == IVec2::new(1, 1) || first == IVec2::new(1, -1), "{first}");
        // With that one taken, the other diagonal.
        let second = free_cell_beside(&grid, IVec2::ZERO, from, |c| c == first).unwrap();
        assert!(second.x == 1 && second != first, "{second}");
        // Everything taken: nothing.
        assert_eq!(free_cell_beside(&grid, IVec2::ZERO, from, |_| true), None);
    }

    #[test]
    fn set_path_drops_the_start_cell() {
        let mut brain = Brain::new(IVec2::ZERO, 3, 0.0);
        brain.set_path(vec![IVec2::new(0, 0), IVec2::new(1, 0), IVec2::new(2, 1)]);
        assert_eq!(brain.path, vec![IVec2::new(2, 1), IVec2::new(1, 0)]);
    }

    #[test]
    fn monsters_see_ahead_hear_around_and_miss_what_hides() {
        let here = Vec2::ZERO;
        // Facing north (-z): ahead is seen far, behind only when close enough to hear.
        assert!(perceives(here, Dir8::N, 8.0, false, Vec2::new(0.0, -6.0), None));
        assert!(!perceives(here, Dir8::N, 8.0, false, Vec2::new(0.0, 6.0), None));
        assert!(perceives(here, Dir8::N, 8.0, false, Vec2::new(0.0, 1.5), None));
        // In tall grass: only up close, ahead or not.
        let grass = Some(Concealed { hidden: false });
        assert!(!perceives(here, Dir8::N, 8.0, false, Vec2::new(0.0, -4.0), grass));
        assert!(perceives(here, Dir8::N, 8.0, false, Vec2::new(0.0, -2.0), grass));
        // Hidden: never, unless it detects hiding.
        let hidden = Some(Concealed { hidden: true });
        assert!(!perceives(here, Dir8::N, 8.0, false, Vec2::new(0.0, -1.0), hidden));
        assert!(perceives(here, Dir8::N, 8.0, true, Vec2::new(0.0, -1.0), hidden));
    }

    #[test]
    fn turning_takes_time() {
        let mut brain = Brain::new(IVec2::ZERO, 3, 0.0);
        let mut facing = Facing(Dir8::N);
        // Turning right round is four steps: at 0.2 s a step, not done in half a second...
        assert!(!turn_to(&mut brain, &mut facing, Dir8::S, 0.2, 0.5));
        assert_eq!(facing.0.steps_to(Dir8::S), 2);
        // ...but within a step of it after another 0.2 s.
        assert!(turn_to(&mut brain, &mut facing, Dir8::S, 0.2, 0.2));
    }
}
