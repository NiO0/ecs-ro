//! The player: a layered RO sprite (body, head, weapon) with RO stats, levels, skills and an
//! equipped weapon (see `progression`, `skills` and `equipment`). Turns the move stick into a
//! camera-relative 8-way move intent, or, with an attack order, walks into reach of the target
//! (melee, or a bow's range) and fights. Falls at 0 HP and respawns at the spawn point with half
//! HP.

use bevy::prelude::*;
use leafwing_input_manager::prelude::*;

use crate::camera::{CameraRig, CameraTarget, FOCUS_HEIGHT};
use crate::combat::formulas::{Weapon, max_hp, max_sp, sp_regen};
use crate::combat::{AttackCooldown, CombatStance, Combatant, Dead, DisplayName, Engaged, Health, Sp, Stats};
use crate::equipment::{BaseLook, Equipment};
use crate::input::{Action, InputOverride};
use crate::level::walk_grid::WalkGrid;
use crate::level::{LevelEntered, PlayerSpawn, cell_center};
use crate::loot::{Inventory, ItemDef, ItemStack, Look};
use crate::movement::{Dir8, Facing, MoveIntent, Mover, SimPosition, SimSystems, follow_path, into_waypoints, snap_8};
use crate::npc::dialogue::no_dialogue;
use crate::orders::{PlayerOrder, cancel_order, drop_everything};
use crate::progression::Progress;
use crate::progression::tables::Job;
use crate::skills::buffs::{
    Buffs, apply_passives, carry_bonus, effective_stats, hp_regen_bonus, sp_regen_bonus, walk_speed_factor,
};
use crate::skills::{Sitting, Skills};
use crate::sprite3d::{BlobShadowAssets, BodySheet, LayerRole, SpriteAnimation, SpriteLayer, blob_shadow};
use crate::targeting::{Targeting, screen_to_ground};

pub struct PlayerPlugin;

impl Plugin for PlayerPlugin {
    fn build(&self, app: &mut App) {
        app.add_systems(Startup, spawn_player)
            .add_systems(Update, (enter_level, dress_for_class))
            .add_systems(
                FixedUpdate,
                (
                    (refresh_combatant, refresh_pools, regenerate, respawn).before(SimSystems::Intent),
                    player_move_intent.in_set(SimSystems::Intent).run_if(no_dialogue),
                ),
            );
    }
}

#[derive(Component)]
pub struct Player;

/// RO's default walk speed is 150 ms per cell (≈ 6.7 cells/s).
const PLAYER_SPEED: f32 = 6.0;
const PLAYER_RADIUS: f32 = 0.35;
const STICK_DEADZONE: f32 = 0.3;
/// How often (seconds) the path to an attack target is recomputed while approaching.
const APPROACH_REPATH_SECS: f32 = 0.4;
/// The name shown under the player.
pub const PLAYER_NAME: &str = "Player";
const BODY_SPRITE: &str = "sprites/gm_female_body.sprite.ron";
/// Starting stats: a level-1 character that kills a 10 HP Drops in about two hits.
/// Edit them live in the F1 inspector; ATK, HIT, FLEE, ASPD and max HP follow.
pub const START_STATS: Stats = Stats {
    level: 1,
    str: 3,
    agi: 5,
    vit: 5,
    int: 1,
    dex: 5,
    luk: 3,
};
/// Natural HP and SP regeneration intervals while alive (halved while sitting).
const HP_REGEN_SECS: f32 = 4.0;
const SP_REGEN_SECS: f32 = 8.0;

/// Time towards the next natural HP and SP regeneration ticks.
#[derive(Component, Default)]
struct Regen {
    hp: f32,
    sp: f32,
}
const HEAD_SPRITE: &str = "sprites/female_heads.sprite.ron";

/// The body a class wears. Classes without sprites of their own yet keep the Novice's.
pub fn class_body(job: Job) -> &'static str {
    match job {
        Job::Mage => "sprites/mage_female_body.sprite.ron",
        Job::Swordman => "sprites/swordman_female_body.sprite.ron",
        _ => BODY_SPRITE,
    }
}

/// A class's own look (body and head); a weapon with a look of its own still wins (see
/// `equipment`).
pub fn class_look(asset_server: &AssetServer, job: Job) -> BaseLook {
    BaseLook(Look {
        body: asset_server.load(class_body(job)),
        head: asset_server.load(HEAD_SPRITE),
    })
}

/// Changing class changes clothes.
fn dress_for_class(
    asset_server: Res<AssetServer>,
    mut players: Query<(&Progress, &mut BaseLook), (With<Player>, Changed<Progress>)>,
) {
    for (progress, mut look) in &mut players {
        let wanted = class_body(progress.job);
        if look.0.body.path().is_none_or(|p| p.path().to_str() != Some(wanted)) {
            *look = class_look(&asset_server, progress.job);
        }
    }
}
/// Every new character starts with a Knife in hand, as in RO.
const START_WEAPON: &str = "items/knife.item.ron";

fn spawn_player(
    mut commands: Commands,
    asset_server: Res<AssetServer>,
    mut meshes: ResMut<Assets<Mesh>>,
    shadow: Res<BlobShadowAssets>,
) {
    // Placed on the level's spawn once the level is built (see `enter_level`).
    let player = spawn_character(&mut commands, &asset_server, &mut meshes, &shadow, PLAYER_NAME, 0);
    let knife: Handle<ItemDef> = asset_server.load(START_WEAPON);
    commands.entity(player).insert((
        Name::new("Player"),
        Player,
        CameraTarget,
        (
            START_STATS,
            // Recomputed with the weapon once its item has loaded (see `refresh_combatant`).
            Combatant::for_player(&START_STATS, None),
            Health::full(max_hp(&START_STATS, Job::Novice)),
            Sp::full(max_sp(&START_STATS, Job::Novice)),
            AttackCooldown::default(),
            Regen::default(),
            CombatStance::default(),
        ),
        (
            Inventory {
                stacks: vec![ItemStack {
                    item: knife.clone(),
                    qty: 1,
                }],
                ..default()
            },
            Equipment { weapon: Some(knife) },
        ),
        (Progress::default(), Skills::default(), Buffs::default()),
        Targeting::default(),
        Action::default_input_map(),
    ));
}

/// A player character as everyone sees it: the layered sprite (body, and head with hairstyle
/// `hair`), its name, walking and blob shadow. The weapon layer follows its [`Equipment`] (see
/// `equipment`). The player and the other party members (see `net`) are built on it.
pub fn spawn_character(
    commands: &mut Commands,
    asset_server: &AssetServer,
    meshes: &mut Assets<Mesh>,
    shadow: &BlobShadowAssets,
    name: &str,
    hair: u32,
) -> Entity {
    let body = asset_server.load(BODY_SPRITE);
    let head = asset_server.load(HEAD_SPRITE);
    commands
        .spawn((
            Name::new(name.to_string()),
            DisplayName(name.to_string()),
            Mover {
                speed: PLAYER_SPEED,
                radius: PLAYER_RADIUS,
            },
            SimPosition::at(Vec2::ZERO),
            SpriteAnimation::new("idle"),
            BodySheet(body.clone()),
            Equipment::default(),
            BaseLook(Look {
                body: body.clone(),
                head: head.clone(),
            }),
            Transform::default(),
            Visibility::default(),
        ))
        .with_children(|character| {
            character.spawn((
                Name::new("Body"),
                SpriteLayer {
                    sheet: body,
                    role: LayerRole::Body,
                    row_offset: 0,
                }
                .bundle(meshes),
            ));
            character.spawn((
                Name::new("Head"),
                SpriteLayer {
                    sheet: head,
                    role: LayerRole::Head,
                    row_offset: hair,
                }
                .bundle(meshes),
            ));
            character.spawn(blob_shadow(shadow, 0.45));
        })
        .id()
}

/// A move direction being held, and the camera turn it's read against.
#[derive(Default)]
pub struct HeldMove {
    dir: Vec2,
    yaw: f32,
    /// Whether the camera was locked (indoors) when last checked.
    locked: bool,
    /// The camera jumped to or from a building's fixed view while this direction was held: keep
    /// walking the way it pointed before.
    latched: bool,
}

/// The camera turn to read a held move direction against. Normally the camera's own, so turning
/// the camera steers. But when the camera jumps to (or from) a building's fixed view while the
/// direction is held, it keeps its old meaning until the stick changes or is let go: you walk
/// straight through a side door instead of veering off as the view swings round.
pub fn move_yaw(held: &mut Option<HeldMove>, dir: Vec2, camera_yaw: f32, camera_locked: bool) -> f32 {
    match held {
        Some(h) if h.dir == dir => {
            if h.locked != camera_locked {
                h.locked = camera_locked;
                h.latched = true;
            }
            if !h.latched {
                h.yaw = camera_yaw;
            }
            h.yaw
        }
        _ => {
            *held = Some(HeldMove {
                dir,
                yaw: camera_yaw,
                locked: camera_locked,
                latched: false,
            });
            camera_yaw
        }
    }
}

/// The move stick wins (except mid-swing, which always plays out): it snaps to 8 directions,
/// rotated by the camera's (snapped) yaw so "up" always walks away from the camera along a grid
/// direction (see [`move_yaw`] for the camera jumping at a building's door), and cancels any
/// order.
/// Without stick input, an attack order walks the player into reach (melee, or a bow's range)
/// and faces the target.
#[allow(clippy::type_complexity)]
pub fn player_move_intent(
    mut commands: Commands,
    time: Res<Time>,
    rig: Single<&CameraRig>,
    grid: Option<Res<WalkGrid>>,
    input_override: Res<InputOverride>,
    player: Single<
        (
            Entity,
            &ActionState<Action>,
            &Mover,
            &SimPosition,
            &mut MoveIntent,
            &mut Facing,
            &SpriteAnimation,
            &Combatant,
            Option<&mut PlayerOrder>,
        ),
        (With<Player>, Without<Dead>),
    >,
    targets: Query<&SimPosition, Without<Player>>,
    mut held: Local<Option<HeldMove>>,
) {
    let (entity, actions, mover, pos, mut intent, mut facing, anim, fighter, order) = player.into_inner();
    // A swing plays out: movement is locked until the attack animation finishes.
    if anim.is_attacking() {
        intent.0 = Vec2::ZERO;
        return;
    }
    let stick = input_override
        .stick
        .unwrap_or_else(|| actions.clamped_axis_pair(&Action::Move));
    if let Some(dir) = snap_8(stick, STICK_DEADZONE) {
        intent.0 = screen_to_ground(dir, move_yaw(&mut held, dir, rig.target_yaw(), rig.locked));
        if order.is_some() {
            // A cast is broken off by the move itself (see `skills::hold_pose`).
            cancel_order(&mut commands.entity(entity));
        }
        return;
    }
    *held = None;
    intent.0 = Vec2::ZERO;

    let Some(PlayerOrder::Attack(order)) = order.map(Mut::into_inner) else {
        return;
    };
    let Ok(target) = targets.get(order.target) else {
        cancel_order(&mut commands.entity(entity));
        return;
    };
    let here = pos.current;
    let to_target = target.current - here;
    if to_target.length() <= fighter.reach(order.in_reach) {
        order.path.clear();
        if let Some(dir) = Dir8::from_vec(to_target) {
            facing.set_if_neq(Facing(dir));
        }
        if !order.in_reach {
            order.in_reach = true;
            info!("In reach of {}", order.target);
            commands.entity(entity).insert(Engaged(order.target));
        }
        return;
    }
    if order.in_reach {
        order.in_reach = false;
        commands.entity(entity).remove::<Engaged>();
    }
    order.repath -= time.delta_secs();
    if (order.repath <= 0.0 || order.path.is_empty())
        && let Some(grid) = &grid
    {
        order.repath = APPROACH_REPATH_SECS;
        let path = grid.find_path(WalkGrid::cell_at(here), WalkGrid::cell_at(target.current), 60);
        order.path = path.map(into_waypoints).unwrap_or_default();
    }
    intent.0 = follow_path(&mut order.path, here, mover.speed * time.delta_secs());
    if intent.0 == Vec2::ZERO {
        // Same cell as the target, or no path: close in directly.
        intent.0 = to_target.normalize_or_zero();
    }
}

/// A player character's combat numbers, from its stats, skills, buffs and the weapon in hand.
pub fn fighter(stats: &Stats, skills: &Skills, buffs: &Buffs, weapon: Option<Weapon>) -> Combatant {
    let mut fighter = Combatant::for_player(&effective_stats(stats, skills, buffs), weapon);
    apply_passives(&mut fighter, skills);
    fighter
}

/// Keeps ATK, HIT, FLEE, ASPD, reach and the rest in step with stats (buffs included),
/// passive skills and the weapon in hand (stats raised in the status window or edited in the
/// inspector, weapons swapped in the bag). Increase AGI quickens the walk; Enlarge Weight Limit
/// lightens the bag.
#[allow(clippy::type_complexity)]
fn refresh_combatant(
    items: Res<Assets<ItemDef>>,
    mut players: Query<
        (
            &Stats,
            &Skills,
            &Buffs,
            &Equipment,
            &mut Combatant,
            &mut Mover,
            &mut Inventory,
        ),
        With<Player>,
    >,
) {
    for (stats, skills, buffs, equipment, mut combatant, mut mover, mut inventory) in &mut players {
        combatant.set_if_neq(fighter(stats, skills, buffs, equipment.weapon(&items)));
        let speed = PLAYER_SPEED * walk_speed_factor(buffs);
        if mover.speed != speed {
            mover.speed = speed;
        }
        let extra = carry_bonus(skills);
        if inventory.extra_capacity != extra {
            inventory.extra_capacity = extra;
        }
    }
}

/// Keeps max HP and max SP in step with stats (buffs included) and the class.
#[allow(clippy::type_complexity)]
fn refresh_pools(
    mut players: Query<
        (&Stats, &Progress, &Skills, &Buffs, &mut Health, &mut Sp),
        (
            With<Player>,
            Or<(Changed<Stats>, Changed<Progress>, Changed<Buffs>, Changed<Skills>)>,
        ),
    >,
) {
    for (stats, progress, skills, buffs, mut health, mut sp) in &mut players {
        let s = effective_stats(stats, skills, buffs);
        let (hp, most_sp) = (max_hp(&s, progress.job), max_sp(&s, progress.job));
        if health.max != hp {
            health.max = hp;
            health.current = health.current.min(hp);
        }
        if sp.max != most_sp {
            sp.max = most_sp;
            sp.current = sp.current.min(most_sp);
        }
    }
}

/// Natural regeneration while alive: a little HP every few seconds and some SP every few more,
/// twice as fast sitting down, and more with Increase HP / SP Recovery.
#[allow(clippy::type_complexity)]
fn regenerate(
    time: Res<Time>,
    mut players: Query<
        (&mut Regen, &mut Health, &mut Sp, &Stats, &Skills, Has<Sitting>),
        (With<Player>, Without<Dead>),
    >,
) {
    for (mut regen, mut health, mut sp, stats, skills, sitting) in &mut players {
        let dt = time.delta_secs() * if sitting { 2.0 } else { 1.0 };
        regen.hp += dt;
        if regen.hp >= HP_REGEN_SECS {
            regen.hp = 0.0;
            let gain = (health.max / 40).max(1) + hp_regen_bonus(skills, health.max);
            health.current = (health.current + gain).min(health.max);
        }
        regen.sp += dt;
        if regen.sp >= SP_REGEN_SECS {
            regen.sp = 0.0;
            let gain = sp_regen(stats, sp.max) + sp_regen_bonus(skills);
            sp.current = (sp.current + gain).min(sp.max);
        }
    }
}

/// After falling, stand up again at the spawn point with half HP.
fn respawn(
    mut commands: Commands,
    time: Res<Time>,
    level_spawn: Res<PlayerSpawn>,
    mut players: Query<
        (
            Entity,
            &mut Dead,
            &mut SimPosition,
            &mut Health,
            &mut SpriteAnimation,
            &mut Targeting,
        ),
        With<Player>,
    >,
) {
    for (entity, mut dead, mut pos, mut health, mut anim, mut targeting) in &mut players {
        dead.respawn_in -= time.delta_secs();
        if dead.respawn_in > 0.0 {
            continue;
        }
        let spawn = cell_center(level_spawn.0);
        *pos = SimPosition::at(Vec2::new(spawn.x, spawn.z));
        health.current = (health.max / 2).max(1);
        anim.restart("idle");
        targeting.target = None;
        let mut player = commands.entity(entity);
        drop_everything(&mut player);
        player.remove::<Dead>();
        info!("Respawned at the spawn point with {}/{} HP", health.current, health.max);
    }
}

/// A level was built: arrive on its spawn (or the warp's), dropping whatever the player was
/// doing, with the camera already there. A hot reload keeps the player in place if they can
/// still stand there.
#[allow(clippy::type_complexity)]
fn enter_level(
    mut commands: Commands,
    mut entered: MessageReader<LevelEntered>,
    grid: Option<Res<WalkGrid>>,
    level_spawn: Res<PlayerSpawn>,
    player: Single<
        (
            Entity,
            &mut SimPosition,
            &mut Transform,
            &mut Targeting,
            &mut MoveIntent,
            &mut SpriteAnimation,
            Has<Dead>,
        ),
        With<Player>,
    >,
    mut rig: Single<&mut CameraRig>,
) {
    let Some(message) = entered.read().last() else {
        return;
    };
    let (entity, mut pos, mut transform, mut targeting, mut intent, mut anim, dead) = player.into_inner();
    let here = WalkGrid::cell_at(pos.current);
    let still_fine = message.spawn.is_none() && grid.as_ref().is_some_and(|g| g.is_walkable(here));
    if still_fine {
        return;
    }
    // A spot nobody can stand on (a warp that points into a wall) counts as none.
    let asked = message
        .spawn
        .filter(|cell| grid.as_ref().is_none_or(|g| g.is_walkable(*cell)));
    let spawn = cell_center(asked.unwrap_or(level_spawn.0));
    *pos = SimPosition::at(Vec2::new(spawn.x, spawn.z));
    transform.translation = spawn;
    intent.0 = Vec2::ZERO;
    targeting.target = None;
    rig.focus = spawn + Vec3::Y * FOCUS_HEIGHT;
    drop_everything(&mut commands.entity(entity));
    if !dead && matches!(anim.name.as_str(), "sit" | "dead") {
        // Up from sitting, hiding or playing dead.
        anim.restart("idle");
    }
}

#[cfg(test)]
mod held_move_tests {
    use super::*;
    use std::f32::consts::FRAC_PI_2;

    #[test]
    fn a_held_direction_survives_the_camera_jumping_at_a_door() {
        let mut held = None;
        let up = Vec2::new(0.0, 1.0);
        // Outdoors, looking north: "up" is read against yaw 0.
        assert_eq!(move_yaw(&mut held, up, 0.0, false), 0.0);
        // Turning the camera outdoors steers as usual.
        assert_eq!(move_yaw(&mut held, up, 0.3, false), 0.3);
        // Stepping in: the view jumps to look west (and locks), but "up" keeps its old meaning...
        assert_eq!(move_yaw(&mut held, up, FRAC_PI_2, true), 0.3);
        assert_eq!(move_yaw(&mut held, up, FRAC_PI_2, true), 0.3);
        // ...until the stick changes, which reads the new view.
        let right = Vec2::new(1.0, 0.0);
        assert_eq!(move_yaw(&mut held, right, FRAC_PI_2, true), FRAC_PI_2);
        // Letting go and pressing again also picks up the new view.
        held = None;
        assert_eq!(move_yaw(&mut held, up, FRAC_PI_2, true), FRAC_PI_2);
    }
}

#[cfg(test)]
mod respawn_tests {
    use super::*;
    use crate::combat::AttackOrder;
    use bevy::ecs::system::RunSystemOnce;

    /// An order given just before falling (or by a click while down) is gone after respawning.
    #[test]
    fn respawning_forgets_old_orders() {
        let mut world = World::new();
        world.init_resource::<Time>();
        world.insert_resource(PlayerSpawn(IVec2::new(3, 4)));
        let monster = world.spawn_empty().id();
        let player = world
            .spawn((
                Player,
                Dead { respawn_in: 0.0 },
                SimPosition::at(Vec2::ZERO),
                Health { current: 0, max: 40 },
                SpriteAnimation::new("dead"),
                Targeting::default(),
                PlayerOrder::Attack(AttackOrder::new(monster)),
            ))
            .id();
        world.run_system_once(respawn).unwrap();
        assert!(world.get::<Dead>(player).is_none());
        assert!(world.get::<PlayerOrder>(player).is_none(), "walks off to attack again");
    }
}
