//! Using a skill, from the key press to the damage:
//!
//! 1. [`use_skills`] checks it can be used (learned, SP, the after-cast delay, a bow for the
//!    Archer's) and picks the target: the current one, or the nearest monster ahead. Out of
//!    range, the character walks up first ([`SkillOrder`], [`walk_to_cast`]).
//! 2. [`advance_casts`] counts the cast time down ([`Casting`]). Moving or taking a hit breaks
//!    it off. When it runs out the skill goes off: SP is spent, the after-cast delay starts
//!    ([`SkillDelay`]), and self skills (heals, buffs, Play Dead) take effect at once. A blow or
//!    a spell becomes one [`SkillHit`] per strike, timed to land with its effect (an arrow's
//!    flight, each bolt falling), and [`SkillUsed`] tells the effects and sounds.
//! 3. [`apply_skill_hits`] rolls the strikes on the authority, like swings (see `combat`): magic
//!    always hits for MATK × power; a blow rolls to hit with ATK × power. Either takes the
//!    strike's edge (its element against the monster's, from behind, from cover...: see
//!    `combat::tactics`). In co-op the host times and rolls a guest's strikes itself, from word
//!    of the skill they used (see `net::host`).
//!
//! The Thief's moves take effect as they go off: Back Slide leaps back ([`Dash`]), Hiding hides
//! (see `stealth`), Shadow Step steps out of the shadows behind the target, and Back Stab only
//! goes off from behind (walking round to the target's back if it must).

use bevy::prelude::*;

use super::buffs::{BuffKind, Buffs, effective_stats};
use super::{Busy, FIRST_AID_HEAL, PlayingDead, Sitting, SkillFailed, SkillId, SkillKind, Skills, Target, UseSkill};
use crate::combat::arrows::ARROW_SPEED;
use crate::combat::formulas::{crit_damage, roll_attack, roll_hit_damage};
use crate::combat::tactics::{Edge, is_behind};
use crate::combat::{
    AttackOrder, Combatant, DamageDealt, Dead, Edges, Healed, Health, HitOutcome, Hittable, Sp, Stats, WeaponKind,
    land_hit,
};
use crate::level::walk_grid::WalkGrid;
use crate::loot::{Inventory, ItemDef};
use crate::message_log::LogMessage;
use crate::mobs::ai::Leaping;
use crate::mobs::{Dying, Mob, MobDef};
use crate::movement::{Dash, Dir8, Facing, MoveIntent, Mover, SimPosition, follow_path, into_waypoints};
use crate::net::{NetRole, Puppet};
use crate::orders::{PlayerOrder, cancel_order, give_order};
use crate::player::Player;
use crate::rng::GameRng;
use crate::sprite3d::{BodySheet, RestAnimation, SpriteAnimation, SpriteSheet};
use crate::stealth::{Concealed, Hiding, SHADOW_GRACE_SECS, ShadowGrace};
use crate::targeting::{CONE_HALF_ANGLE, CONE_RANGE, Targeting, cone_candidates};

/// A target may step this far (cells) past the skill's range while it is cast.
const RANGE_SLACK: f32 = 1.0;
/// How often (seconds) the path to a skill's target is recomputed while walking up.
const REPATH_SECS: f32 = 0.4;
/// Seconds from a blow going off to it landing (the attack's swing).
const BLOW_SECS: f32 = 0.18;
/// Seconds before a bow skill's arrow leaves the bow, and between Double Strafe's two.
pub const BOW_RELEASE: f32 = 0.2;
pub const STRAFE_GAP: f32 = 0.12;
/// The first bolt lands this long after the cast, the rest one after the other.
pub const BOLT_FIRST: f32 = 0.3;
pub const BOLT_GAP: f32 = 0.16;
/// Blasts (Magnum Break, Napalm Beat) land almost at once.
const BLAST_SECS: f32 = 0.12;
/// Back Slide: how far (cells) and how fast (cells a second) the leap back goes, and how high
/// (world units) it hops.
const BACK_SLIDE_CELLS: f32 = 5.0;
const BACK_SLIDE_SPEED: f32 = 24.0;
const BACK_SLIDE_HOP: f32 = 0.45;
/// Back Stab walks up to this close (cells) to the spot behind its target.
const BEHIND_REACH: f32 = 0.35;
/// Buffs last this long.
pub fn buff_secs(kind: BuffKind, level: u8) -> f32 {
    match kind {
        BuffKind::Blessing | BuffKind::IncreaseAgi => 60.0 + 20.0 * f32::from(level),
        BuffKind::LoudExclamation => 300.0,
    }
}

/// Casting a skill: it goes off when `remaining` runs out (at once for most).
#[derive(Component, Debug, Clone, Copy)]
pub struct Casting {
    pub skill: SkillId,
    pub level: u8,
    pub target: Option<Entity>,
    pub remaining: f32,
    pub total: f32,
    /// HP when last checked: losing any breaks the cast off.
    last_hp: i32,
    /// Go back to attacking the target afterwards (it was being attacked when the skill was used).
    resume: bool,
}

/// An order to walk into range of `target` and use a skill on it (see `orders`).
#[derive(Debug)]
pub struct SkillOrder {
    pub skill: SkillId,
    pub level: u8,
    pub target: Entity,
    path: Vec<IVec2>,
    repath: f32,
    resume: bool,
}

/// The after-cast delay: no skill can be used until it runs out.
#[derive(Component, Debug, Clone, Copy, Default)]
pub struct SkillDelay {
    pub remaining: f32,
    pub total: f32,
}

/// A monster something has been stolen from: it has nothing more to give.
#[derive(Component, Debug)]
pub struct Stolen;

/// A skill went off: for its effect, sound and shout (and in co-op, for the others to see).
#[derive(Message, Clone, Copy, Debug)]
pub struct SkillUsed {
    pub caster: Entity,
    pub skill: SkillId,
    pub level: u8,
    pub target: Option<Entity>,
    /// Where it went off: the target's feet, or the caster's for self and area skills.
    pub at: Vec2,
}

/// One strike of a skill (a blow, an arrow, a bolt, a blast, a theft) to roll, on the
/// authority (see [`apply_skill_hits`]).
#[derive(Message, Clone, Copy, Debug, PartialEq)]
pub struct SkillHit {
    pub caster: Entity,
    pub skill: SkillId,
    pub level: u8,
    pub target: Option<Entity>,
    pub at: Vec2,
}

/// A thief lifted an item from a monster.
#[derive(Message, Clone, Debug)]
pub struct Stole {
    pub thief: Entity,
    pub item: Handle<ItemDef>,
}

/// A Steal came to nothing, and why.
#[derive(Message, Clone, Debug)]
pub struct StealFailed {
    pub thief: Entity,
    pub text: String,
}

/// Strikes on their way, with the seconds until each lands.
#[derive(Resource, Default)]
pub struct PendingHits(Vec<(f32, SkillHit)>);

impl PendingHits {
    /// Sends every strike of a skill that just went off on its way to a target `distance` cells
    /// off.
    pub fn send(&mut self, hit: SkillHit, distance: f32) {
        let times = strike_times(hit.skill, hit.level, distance);
        self.0.extend(times.into_iter().map(|wait| (wait, hit)));
    }
}

/// When each of a skill's strikes lands, in seconds after it goes off, for a target `distance`
/// cells away (none for the skills that strike nobody). The effects (see `fx`) are timed the
/// same way.
pub fn strike_times(skill: SkillId, level: u8, distance: f32) -> Vec<f32> {
    let flight = distance / ARROW_SPEED;
    match skill {
        SkillId::FireBolt | SkillId::ColdBolt | SkillId::LightningBolt => (0..skill.hits(level))
            .map(|i| BOLT_FIRST + f32::from(i) * BOLT_GAP)
            .collect(),
        SkillId::DoubleStrafe => vec![BOW_RELEASE + flight, BOW_RELEASE + STRAFE_GAP + flight],
        SkillId::ArrowShower => vec![BOW_RELEASE + flight],
        SkillId::MagnumBreak | SkillId::NapalmBeat => vec![BLAST_SECS],
        SkillId::FirstAid
        | SkillId::PlayDead
        | SkillId::Heal
        | SkillId::Blessing
        | SkillId::IncreaseAgi
        | SkillId::LoudExclamation
        | SkillId::BackSlide
        | SkillId::Hiding
        | SkillId::ShadowStep => Vec::new(),
        _ => vec![BLOW_SECS],
    }
}

fn refuse(log: &mut MessageWriter<LogMessage>, failed: &mut MessageWriter<SkillFailed>, text: String) {
    log.write(LogMessage::warn(text));
    failed.write(SkillFailed);
}

/// Starts casting: drops whatever the character was doing (but lets a swing in progress land).
fn start_cast(
    commands: &mut Commands,
    caster: Entity,
    skill: SkillId,
    level: u8,
    target: Option<Entity>,
    hp: i32,
    resume: bool,
) {
    let total = skill.cast_time(level);
    let mut player = commands.entity(caster);
    cancel_order(&mut player);
    player.remove::<Sitting>().insert(Casting {
        skill,
        level,
        target,
        remaining: total,
        total,
        last_hp: hp,
        resume,
    });
}

/// The player asked for a skill (hotkey, hotbar or skill window): check it, pick its target,
/// and start casting it, or walking into range.
#[allow(clippy::type_complexity)]
pub fn use_skills(
    mut commands: Commands,
    mut uses: MessageReader<UseSkill>,
    player: Single<
        (
            Entity,
            (&Skills, &Sp, &Health, &SimPosition, &Facing, &Combatant),
            &mut Targeting,
            &mut SpriteAnimation,
            (Option<&SkillDelay>, Option<&PlayerOrder>),
            (Has<Dead>, Has<PlayingDead>, Has<Casting>, Has<Sitting>),
            (Has<Hiding>, Has<Concealed>),
        ),
        With<Player>,
    >,
    monsters: Query<(Entity, &SimPosition, &Mover), (With<Mob>, Without<Dying>)>,
    edges: Edges,
    mut log: MessageWriter<LogMessage>,
    mut failed: MessageWriter<SkillFailed>,
) {
    let (entity, (skills, sp, health, pos, facing, fighter), mut targeting, mut anim, (delay, order), flags, cover) =
        player.into_inner();
    let (dead, mut playing_dead, mut casting, mut sitting) = flags;
    let (mut hiding, concealed) = cover;
    for &UseSkill(skill) in uses.read() {
        let def = skill.def();
        let level = skills.level(skill);
        if dead {
            continue;
        }
        if level == 0 {
            refuse(&mut log, &mut failed, format!("You haven't learned {} yet.", def.name));
            continue;
        }
        if def.kind == SkillKind::Passive {
            log.write(LogMessage::info(format!(
                "{} is passive: it works on its own.",
                def.name
            )));
            continue;
        }
        // Getting up is free.
        if skill == SkillId::PlayDead && playing_dead {
            commands.entity(entity).remove::<PlayingDead>();
            anim.restart("idle");
            playing_dead = false;
            continue;
        }
        if playing_dead {
            refuse(&mut log, &mut failed, "You can't do that while playing dead.".into());
            continue;
        }
        // So is coming out of hiding.
        if skill == SkillId::Hiding && hiding {
            commands.entity(entity).remove::<Hiding>();
            anim.restart("idle");
            log.write(LogMessage::info("You come out of hiding."));
            hiding = false;
            continue;
        }
        if casting {
            refuse(&mut log, &mut failed, "You're already casting.".into());
            continue;
        }
        if delay.is_some_and(|d| d.remaining > 0.0) {
            // The hotbar shows the delay running down; a sound says "not yet".
            failed.write(SkillFailed);
            continue;
        }
        if skill.needs_bow() && fighter.weapon != WeaponKind::Bow {
            refuse(&mut log, &mut failed, format!("{} needs a bow in hand.", def.name));
            continue;
        }
        if skill.needs_cover() && !concealed {
            refuse(
                &mut log,
                &mut failed,
                format!("{} needs cover: stand in tall grass, or hide first.", def.name),
            );
            continue;
        }
        let cost = skill.sp(level);
        if sp.current < cost {
            refuse(
                &mut log,
                &mut failed,
                format!("Not enough SP ({} needs {cost}).", def.name),
            );
            continue;
        }
        let range = skill.range(fighter.range);
        let target = match def.target {
            Target::Caster => None,
            Target::Enemy => {
                let here = pos.current;
                let ahead = || {
                    let aim = targeting.aim.unwrap_or(facing.0.to_vec());
                    let units = monsters.iter().map(|(e, p, m)| (e, p.current, m.radius));
                    cone_candidates(here, aim, CONE_HALF_ANGLE, CONE_RANGE, units)
                        .first()
                        .copied()
                };
                let nearest_in_range = || {
                    monsters
                        .iter()
                        .map(|(e, p, _)| (e, p.current.distance(here)))
                        .filter(|(_, d)| *d <= range)
                        .min_by(|a, b| a.1.total_cmp(&b.1))
                        .map(|(e, _)| e)
                };
                let chosen = targeting
                    .target
                    .filter(|t| monsters.contains(*t))
                    .or_else(ahead)
                    .or_else(nearest_in_range);
                let Some(chosen) = chosen else {
                    refuse(
                        &mut log,
                        &mut failed,
                        format!("{}: no target. Click a monster or aim first.", def.name),
                    );
                    continue;
                };
                targeting.target = Some(chosen);
                Some(chosen)
            }
        };
        // A blow in the middle of a fight goes back to the fight.
        let resume = !skill.magic()
            && target.is_some()
            && matches!(order, Some(PlayerOrder::Attack(o)) if Some(o.target) == target);
        if sitting {
            anim.restart("idle");
            sitting = false;
        }
        if let Some(target) = target
            && let Ok((_, target_pos, _)) = monsters.get(target)
            && target_pos.current.distance(pos.current) > range
        {
            let order = SkillOrder {
                skill,
                level,
                target,
                path: Vec::new(),
                repath: 0.0,
                resume,
            };
            let mut player = commands.entity(entity);
            player.remove::<Sitting>();
            give_order(&mut player, PlayerOrder::Skill(order));
            continue;
        }
        if skill.needs_behind()
            && let Some(target) = target
            && !edges.behind(entity, target)
        {
            refuse(&mut log, &mut failed, format!("{}: get behind it first.", def.name));
            continue;
        }
        start_cast(&mut commands, entity, skill, level, target, health.current, resume);
        casting = true;
    }
}

/// Walks the player into range of a skill's target, then starts the cast.
#[allow(clippy::type_complexity)]
pub fn walk_to_cast(
    mut commands: Commands,
    time: Res<Time>,
    grid: Option<Res<WalkGrid>>,
    mut players: Query<
        (
            Entity,
            &Mover,
            &SimPosition,
            &mut MoveIntent,
            &mut Facing,
            &Combatant,
            &Health,
            &SpriteAnimation,
            &mut PlayerOrder,
        ),
        (With<Player>, Without<Dead>),
    >,
    targets: Query<(&SimPosition, Option<&Facing>), (With<Mob>, Without<Dying>, Without<Player>)>,
) {
    for (entity, mover, pos, mut intent, mut facing, fighter, health, anim, mut order) in &mut players {
        let PlayerOrder::Skill(order) = &mut *order else {
            continue;
        };
        if anim.is_attacking() {
            intent.0 = Vec2::ZERO;
            continue;
        }
        let Ok((target, target_facing)) = targets.get(order.target) else {
            cancel_order(&mut commands.entity(entity));
            continue;
        };
        let here = pos.current;
        let to_target = target.current - here;
        // Back Stab goes round to the target's back first.
        let behind = order.skill.needs_behind().then_some(target_facing).flatten().map(|f| {
            (
                target.current - f.0.to_vec() * 0.9,
                is_behind(target.current, f.0, here),
            )
        });
        let goal = behind.map_or(target.current, |(spot, _)| spot);
        let placed = behind.is_none_or(|(spot, from_behind)| from_behind || here.distance(spot) <= BEHIND_REACH);
        if to_target.length() <= order.skill.range(fighter.range) && placed {
            intent.0 = Vec2::ZERO;
            if let Some(dir) = Dir8::from_vec(to_target) {
                facing.set_if_neq(Facing(dir));
            }
            start_cast(
                &mut commands,
                entity,
                order.skill,
                order.level,
                Some(order.target),
                health.current,
                order.resume,
            );
            continue;
        }
        order.repath -= time.delta_secs();
        if (order.repath <= 0.0 || order.path.is_empty())
            && let Some(grid) = &grid
        {
            order.repath = REPATH_SECS;
            let path = grid.find_path(WalkGrid::cell_at(here), WalkGrid::cell_at(goal), 60);
            order.path = path.map(into_waypoints).unwrap_or_default();
        }
        intent.0 = follow_path(&mut order.path, here, mover.speed * time.delta_secs());
        if intent.0 == Vec2::ZERO {
            intent.0 = (goal - here).normalize_or_zero();
        }
    }
}

/// Counts casts down; a blow breaks one off. A finished cast goes off.
#[allow(clippy::type_complexity, clippy::too_many_arguments)]
pub fn advance_casts(
    mut commands: Commands,
    time: Res<Time>,
    mut casters: Query<
        (
            Entity,
            &mut Casting,
            (&Skills, &Stats, &Combatant, &mut SimPosition),
            &mut Facing,
            (&mut Sp, &mut Health, &mut Buffs),
            &mut SpriteAnimation,
        ),
        (With<Player>, Without<Dead>),
    >,
    targets: Query<(&SimPosition, Option<&Facing>), (With<Mob>, Without<Dying>, Without<Player>)>,
    grid: Option<Res<WalkGrid>>,
    mut pending: ResMut<PendingHits>,
    (mut used, mut healed): (MessageWriter<SkillUsed>, MessageWriter<Healed>),
    mut log: MessageWriter<LogMessage>,
    mut failed: MessageWriter<SkillFailed>,
) {
    for (entity, mut cast, (skills, stats, fighter, mut pos), mut facing, (mut sp, mut health, mut buffs), mut anim) in
        &mut casters
    {
        if health.current < cast.last_hp {
            commands.entity(entity).remove::<Casting>();
            refuse(
                &mut log,
                &mut failed,
                format!("{} was interrupted!", cast.skill.def().name),
            );
            continue;
        }
        cast.last_hp = health.current;
        cast.remaining -= time.delta_secs();
        if cast.remaining > 0.0 {
            continue;
        }
        commands.entity(entity).remove::<Casting>();
        let Casting {
            skill, level, target, ..
        } = *cast;
        let def = skill.def();
        let cost = skill.sp(level);
        if sp.current < cost {
            refuse(
                &mut log,
                &mut failed,
                format!("Not enough SP ({} needs {cost}).", def.name),
            );
            continue;
        }
        let here = pos.current;
        let (target_at, target_facing) = match target {
            None => (None, None),
            Some(t) => match targets.get(t) {
                Ok((p, f)) if p.current.distance(here) <= skill.range(fighter.range) + RANGE_SLACK => {
                    (Some(p.current), f.map(|f| f.0))
                }
                _ => {
                    refuse(&mut log, &mut failed, format!("{}: the target got away.", def.name));
                    continue;
                }
            },
        };
        if skill.needs_behind()
            && let (Some(t), Some(f)) = (target_at, target_facing)
            && !is_behind(t, f, here)
        {
            refuse(&mut log, &mut failed, format!("{}: it turned to face you.", def.name));
            continue;
        }
        // Shadow Step needs somewhere to step out to.
        let shadow_spot = match (skill, target_at, target_facing) {
            (SkillId::ShadowStep, Some(t), Some(f)) => match spot_behind(t, f, grid.as_deref()) {
                Some(spot) => Some(spot),
                None => {
                    refuse(&mut log, &mut failed, format!("{}: no room behind it.", def.name));
                    continue;
                }
            },
            _ => None,
        };
        sp.current -= cost;
        let pause = skill.delay(level);
        commands.entity(entity).insert(SkillDelay {
            remaining: pause,
            total: pause,
        });
        let at = target_at.unwrap_or(here);
        if let Some(dir) = target_at.and_then(|t| Dir8::from_vec(t - here)) {
            facing.set_if_neq(Facing(dir));
        }
        used.write(SkillUsed {
            caster: entity,
            skill,
            level,
            target,
            at,
        });

        match skill {
            SkillId::FirstAid | SkillId::Heal => {
                let amount = if skill == SkillId::Heal {
                    let s = effective_stats(stats, skills, &buffs);
                    heal_amount(s.level, s.int, level)
                } else {
                    FIRST_AID_HEAL
                };
                health.current = (health.current + amount).min(health.max);
                healed.write(Healed { target: entity, amount });
            }
            SkillId::PlayDead => {
                commands.entity(entity).insert(PlayingDead).remove::<Busy>();
                anim.play("dead");
                log.write(LogMessage::info("You lie still... (use Play Dead again to get up)"));
            }
            SkillId::BackSlide => {
                // Away from where the character faces, still facing the same way.
                let back = -facing.0.to_vec();
                let mut player = commands.entity(entity);
                cancel_order(&mut player);
                player.insert((
                    Dash {
                        velocity: back * BACK_SLIDE_SPEED,
                        remaining: BACK_SLIDE_CELLS,
                    },
                    Leaping {
                        distance: BACK_SLIDE_CELLS,
                        height: BACK_SLIDE_HOP,
                    },
                ));
            }
            SkillId::Hiding => {
                let every = 3.0 + 0.5 * f32::from(level);
                let mut player = commands.entity(entity);
                cancel_order(&mut player);
                player.insert(Hiding {
                    drain_every: every,
                    until_drain: every,
                });
                anim.play("sit");
                log.write(LogMessage::info(
                    "You hide. Monsters can't see you (demons can). Moving, attacking or Hiding again brings you out.",
                ));
            }
            SkillId::ShadowStep => {
                if let (Some(spot), Some(t)) = (shadow_spot, target_at) {
                    *pos = SimPosition::at(spot);
                    if let Some(dir) = Dir8::from_vec(t - spot) {
                        facing.set_if_neq(Facing(dir));
                    }
                    let mut player = commands.entity(entity);
                    cancel_order(&mut player);
                    player.insert(ShadowGrace(SHADOW_GRACE_SECS));
                }
            }
            SkillId::Blessing | SkillId::IncreaseAgi | SkillId::LoudExclamation => {
                let (kind, text) = match skill {
                    SkillId::Blessing => (BuffKind::Blessing, format!("Blessing: STR, DEX and INT +{level}.")),
                    SkillId::IncreaseAgi => (
                        BuffKind::IncreaseAgi,
                        format!("Increase AGI: AGI +{} and quicker steps.", 2 + level),
                    ),
                    _ => (BuffKind::LoudExclamation, "Loud Exclamation: STR +4.".to_string()),
                };
                buffs.add(kind, level, buff_secs(kind, level));
                log.write(LogMessage::party(text));
            }
            _ => {
                // A blow or a spell: the character swings (or waves its rod), and the strikes
                // land as the effect reaches the target.
                anim.restart(fighter.weapon.attack_animation());
                anim.speed = 1.5;
                let hit = SkillHit {
                    caster: entity,
                    skill,
                    level,
                    target,
                    at,
                };
                pending.send(hit, at.distance(here));
                if cast.resume
                    && let Some(target) = target
                {
                    let order = PlayerOrder::Attack(AttackOrder::new(target));
                    give_order(&mut commands.entity(entity), order);
                }
            }
        }
    }
}

/// A free spot just behind a monster at `target` facing `facing` (for Shadow Step): straight
/// behind if there's room, or a little to either side.
pub fn spot_behind(target: Vec2, facing: Dir8, grid: Option<&WalkGrid>) -> Option<Vec2> {
    let back = -facing.to_vec();
    let side = Vec2::new(-back.y, back.x);
    [(1.1, 0.0), (1.1, 0.6), (1.1, -0.6), (0.8, 1.0), (0.8, -1.0), (1.6, 0.0)]
        .into_iter()
        .map(|(b, s)| target + back * b + side * s)
        .find(|spot| grid.is_none_or(|g| g.is_walkable(WalkGrid::cell_at(*spot))))
}

/// While a cast time runs, a body sheet with a "cast" animation stands in it (arms raised)
/// instead of the fighting stance; afterwards the stance comes back. (Other players' poses come
/// with their reports: see `net`.)
#[allow(clippy::type_complexity)]
pub fn cast_pose(
    mut commands: Commands,
    sheets: Res<Assets<SpriteSheet>>,
    casters: Query<
        (Entity, Option<&Casting>, Option<&RestAnimation>, &BodySheet),
        (Or<(With<Casting>, With<RestAnimation>)>, Without<Puppet>),
    >,
) {
    for (entity, cast, rest, body) in &casters {
        let has_pose = sheets.get(&body.0).is_some_and(|s| s.animation("cast").is_some());
        let casting = has_pose && cast.is_some_and(|c| c.total > 0.0);
        let posed = rest.is_some_and(|r| r.0 == "cast");
        if casting && !posed {
            commands.entity(entity).try_insert(RestAnimation("cast"));
        } else if !casting && posed {
            commands.entity(entity).try_insert(RestAnimation("stance"));
        }
    }
}

/// HP Heal restores: (base level + INT) / 8 × (4 + 8 × skill level), at least a little.
pub fn heal_amount(base_level: i32, int: i32, level: u8) -> i32 {
    ((base_level + int) / 8).max(1) * (4 + 8 * i32::from(level))
}

/// Counts the after-cast delay down.
pub fn tick_delays(time: Res<Time>, mut delays: Query<&mut SkillDelay>) {
    for mut delay in &mut delays {
        if delay.remaining > 0.0 {
            delay.remaining = (delay.remaining - time.delta_secs()).max(0.0);
        }
    }
}

/// Lands the strikes that are due (see [`apply_skill_hits`]).
pub fn release_hits(time: Res<Time>, mut pending: ResMut<PendingHits>, mut out: MessageWriter<SkillHit>) {
    let dt = time.delta_secs();
    pending.0.retain_mut(|(wait, hit)| {
        *wait -= dt;
        if *wait > 0.0 {
            return true;
        }
        out.write(*hit);
        false
    });
}

/// Magic striking an exposed monster lands this much harder (its "critical").
const MAGIC_CRIT: f32 = 1.4;

/// One strike's result, with its `edge` (see `combat::tactics`): magic always hits for
/// MATK × power; a blow rolls to hit and for damage with its ATK × power (and never crits, as in
/// RO, unless the monster is exposed). Bash aims better, Envenom adds poison, Back Stab can't
/// miss.
pub fn skill_outcome(
    caster: &Combatant,
    defender: &Combatant,
    skill: SkillId,
    level: u8,
    edge: &Edge,
    rng: &mut GameRng,
) -> HitOutcome {
    let power = skill.power(level);
    if skill.magic() {
        let roll = rng.range_i32(caster.matk_min, caster.matk_max.max(caster.matk_min));
        let damage = ((roll as f32 * power).round() as i32).max(1);
        return edge.apply(
            HitOutcome::Hit(damage),
            || damage,
            || (damage as f32 * MAGIC_CRIT).round() as i32,
        );
    }
    let scale = |atk: i32| (atk as f32 * power).round() as i32;
    let mut blow = Combatant {
        crit_percent: 0.0,
        atk_min: scale(caster.atk_min),
        atk_max: scale(caster.atk_max),
        hit: caster.hit + edge.hit_bonus(),
        ..*caster
    };
    if skill == SkillId::Bash {
        blow.hit += 5 * i32::from(level);
    }
    let poison = if skill == SkillId::Envenom {
        15 * i32::from(level)
    } else {
        0
    };
    let mut outcome = roll_attack(&blow, defender, rng);
    if outcome == HitOutcome::Miss && skill.needs_behind() {
        outcome = HitOutcome::Hit(roll_hit_damage(&blow, defender, rng));
    }
    match edge.apply(
        outcome,
        || roll_hit_damage(&blow, defender, rng),
        || crit_damage(&blow, defender),
    ) {
        HitOutcome::Miss => HitOutcome::Miss,
        HitOutcome::Hit(d) => HitOutcome::Hit(d + poison),
        HitOutcome::Crit(d) => HitOutcome::Crit(d + poison),
    }
}

/// Steal's chance: 10% at level 1, +6% per level.
pub fn steal_chance(level: u8) -> f32 {
    (10.0 + 6.0 * f32::from(level)) / 100.0
}

/// Rolls the strikes that are due (on the authority): damage on the target, or on every monster
/// in an area skill's blast, and Steal's theft.
#[allow(clippy::type_complexity, clippy::too_many_arguments)]
pub fn apply_skill_hits(
    mut commands: Commands,
    role: Res<NetRole>,
    mut rng: ResMut<GameRng>,
    mut hits: MessageReader<SkillHit>,
    fighters: Query<&Combatant>,
    mobs: Query<(Entity, &SimPosition, &Mob, Has<Stolen>), Without<Dying>>,
    defs: Res<Assets<MobDef>>,
    mut targets: Hittable,
    (mut damage_out, mut stole, mut missed): (
        MessageWriter<DamageDealt>,
        MessageWriter<Stole>,
        MessageWriter<StealFailed>,
    ),
    names: Query<&Name>,
    edges: Edges,
) {
    if !role.has_authority() {
        return;
    }
    for hit in hits.read() {
        let Ok(caster) = fighters.get(hit.caster).copied() else {
            continue;
        };
        let victims: Vec<Entity> = match hit.skill.area() {
            Some(radius) => {
                let center = hit
                    .target
                    .and_then(|t| mobs.get(t).ok())
                    .map_or(hit.at, |(_, p, ..)| p.current);
                mobs.iter()
                    .filter(|(_, p, ..)| p.current.distance(center) <= radius)
                    .map(|(e, ..)| e)
                    .collect()
            }
            None => hit.target.into_iter().collect(),
        };
        for victim in victims {
            if hit.skill == SkillId::Steal {
                let Ok((_, _, mob, stolen)) = mobs.get(victim) else {
                    continue;
                };
                let name = names.get(victim).map_or("it".to_string(), |n| n.to_string());
                let loot = defs.get(&mob.def).and_then(|def| {
                    let total: u32 = def.drops.iter().map(|d| d.chance).sum();
                    let mut pick = (rng.unit() * total as f32) as u32;
                    def.drops.iter().find(|d| {
                        let here = pick < d.chance;
                        pick = pick.saturating_sub(d.chance);
                        here
                    })
                });
                let text = match loot {
                    Some(_) if stolen => Err(format!("{name} has nothing left to steal.")),
                    None => Err(format!("{name} has nothing to steal.")),
                    Some(_) if rng.unit() >= steal_chance(hit.level) => Err("Steal failed.".to_string()),
                    Some(entry) => {
                        commands.entity(victim).try_insert(Stolen);
                        stole.write(Stole {
                            thief: hit.caster,
                            item: entry.item.clone(),
                        });
                        Ok(())
                    }
                };
                if let Err(text) = text {
                    missed.write(StealFailed {
                        thief: hit.caster,
                        text,
                    });
                }
                continue;
            }
            let Ok((defender, ..)) = targets.get(victim) else {
                continue;
            };
            let defender = *defender;
            let edge = edges.edge(hit.caster, victim, hit.skill.element());
            let outcome = skill_outcome(&caster, &defender, hit.skill, hit.level, &edge, &mut rng);
            let flags = edge.flags();
            land_hit(
                &mut commands,
                &mut targets,
                &mut damage_out,
                &names,
                hit.caster,
                victim,
                outcome,
                Some(hit.skill),
                flags,
            );
        }
    }
}

/// This game's player takes in what they stole, or hears why they didn't.
pub fn receive_stolen(
    (mut stolen, mut missed): (MessageReader<Stole>, MessageReader<StealFailed>),
    player: Single<(Entity, &mut Inventory, &Stats), With<Player>>,
    items: Res<Assets<ItemDef>>,
    mut log: MessageWriter<LogMessage>,
) {
    let (me, mut inventory, stats) = player.into_inner();
    for miss in missed.read().filter(|m| m.thief == me) {
        log.write(LogMessage::warn(miss.text.clone()));
    }
    for theft in stolen.read().filter(|s| s.thief == me) {
        let name = items
            .get(&theft.item)
            .map_or("something".to_string(), |d| d.name.clone());
        let capacity = inventory.capacity(stats);
        match inventory.try_add(&theft.item, 1, capacity, &items) {
            Ok(()) => log.write(LogMessage::loot(format!("You stole {name}!"))),
            Err(_) => log.write(LogMessage::warn(format!(
                "You stole {name}, but you're carrying too much to keep it."
            ))),
        };
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::combat::formulas::{Size, Weapon};

    const MAGE: Stats = Stats {
        level: 20,
        str: 1,
        agi: 1,
        vit: 1,
        int: 35,
        dex: 10,
        luk: 1,
    };

    #[test]
    fn spells_always_hit_for_matk_and_blows_scale_atk() {
        let mut rng = GameRng::seeded(7);
        let mage = Combatant::for_player(
            &MAGE,
            Some(Weapon {
                kind: WeaponKind::Rod,
                atk: 15,
            }),
        );
        let dummy = Combatant {
            flee: 500,
            ..Combatant::for_monster(&MAGE, (5, 5), 50, 1.0, Size::Medium)
        };
        for _ in 0..50 {
            let HitOutcome::Hit(d) = skill_outcome(&mage, &dummy, SkillId::FireBolt, 1, &Edge::default(), &mut rng)
            else {
                panic!("magic missed");
            };
            assert!((mage.matk_min..=mage.matk_max).contains(&d), "{d}");
        }
        // Napalm Beat level 1 hits for 80% of MATK.
        let HitOutcome::Hit(d) = skill_outcome(&mage, &dummy, SkillId::NapalmBeat, 1, &Edge::default(), &mut rng)
        else {
            panic!()
        };
        assert!(d <= (mage.matk_max as f32 * 0.8).round() as i32);

        let fighter = Combatant {
            hit: 1000,
            ..Combatant::for_player(
                &MAGE,
                Some(Weapon {
                    kind: WeaponKind::Sword,
                    atk: 100,
                }),
            )
        };
        let soft = Combatant::for_monster(&MAGE, (1, 1), 0, 1.0, Size::Medium);
        let plain: i32 = (0..40)
            .map(|_| {
                roll_attack(
                    &Combatant {
                        crit_percent: 0.0,
                        ..fighter
                    },
                    &soft,
                    &mut rng,
                )
                .damage()
            })
            .sum();
        let bashed: i32 = (0..40)
            .map(|_| skill_outcome(&fighter, &soft, SkillId::Bash, 10, &Edge::default(), &mut rng).damage())
            .sum();
        // Bash 10 is 400% ATK.
        assert!(bashed > plain * 3, "{bashed} vs {plain}");
    }

    #[test]
    fn back_stab_never_misses_and_edges_scale_skills() {
        let mut rng = GameRng::seeded(3);
        let thief = Combatant {
            hit: 0,
            ..Combatant::for_player(
                &MAGE,
                Some(Weapon {
                    kind: WeaponKind::Dagger,
                    atk: 30,
                }),
            )
        };
        let nimble = Combatant {
            flee: 1000,
            ..Combatant::for_monster(&MAGE, (5, 5), 0, 1.0, Size::Medium)
        };
        let none = Edge::default();
        for _ in 0..30 {
            assert_ne!(
                skill_outcome(&thief, &nimble, SkillId::BackStab, 1, &none, &mut rng),
                HitOutcome::Miss
            );
        }
        assert_eq!(
            skill_outcome(&thief, &nimble, SkillId::Envenom, 1, &none, &mut rng),
            HitOutcome::Miss
        );

        // Fire on a weak monster, and magic into an exposed one lands critically.
        let mage = Combatant::for_player(
            &MAGE,
            Some(Weapon {
                kind: WeaponKind::Rod,
                atk: 15,
            }),
        );
        let weak = Edge { element: 2.0, ..none };
        let HitOutcome::Hit(d) = skill_outcome(&mage, &nimble, SkillId::FireBolt, 1, &weak, &mut rng) else {
            panic!()
        };
        assert!(d >= mage.matk_min * 2, "{d}");
        let open = Edge {
            exposed: Some(1.5),
            ..none
        };
        assert!(matches!(
            skill_outcome(&mage, &nimble, SkillId::FireBolt, 1, &open, &mut rng),
            HitOutcome::Crit(_)
        ));
    }

    #[test]
    fn shadow_step_lands_behind_the_target() {
        let target = Vec2::new(4.5, 4.5);
        let spot = spot_behind(target, Dir8::E, None).unwrap();
        assert!(is_behind(target, Dir8::E, spot), "{spot}");
        assert!(spot.x < target.x);
    }

    #[test]
    fn strikes_are_timed_and_heals_grow() {
        assert_eq!(strike_times(SkillId::FireBolt, 3, 5.0).len(), 3);
        let strafe = strike_times(SkillId::DoubleStrafe, 1, 4.0);
        assert!(strafe[1] > strafe[0] && strafe[0] > BOW_RELEASE);
        assert_eq!(heal_amount(10, 6, 1), 2 * 12);
        assert_eq!(heal_amount(1, 1, 1), 12, "never nothing");
        assert!((steal_chance(10) - 0.7).abs() < 1e-6);
    }
}
