//! The player: a layered RO sprite (body, head, dagger) with RO stats. Turns the move stick into a
//! camera-relative 8-way move intent, or, with an attack order, walks into melee range of the
//! target and fights. Falls at 0 HP and respawns at the spawn point with half HP.

use bevy::prelude::*;
use leafwing_input_manager::prelude::*;

use crate::camera::{CameraRig, CameraTarget};
use crate::combat::formulas::max_hp;
use crate::combat::{
    melee_reach, AttackCooldown, AttackOrder, Combatant, Dead, DisplayName, Engaged, Health, Stats, Swing,
};
use crate::input::{Action, InputOverride};
use crate::level::cell_center;
use crate::loot::{Inventory, PickupOrder};
use crate::level::test_field::PLAYER_SPAWN;
use crate::level::walk_grid::WalkGrid;
use crate::movement::{
    follow_path, into_waypoints, snap_8, Dir8, Facing, MoveIntent, Mover, SimPosition, SimSystems,
};
use crate::sprite3d::{
    blob_shadow, BlobShadowAssets, BodySheet, LayerRole, RestAnimation, SpriteAnimation, SpriteLayer,
};
use crate::targeting::{screen_to_ground, Targeting};

pub struct PlayerPlugin;

impl Plugin for PlayerPlugin {
    fn build(&self, app: &mut App) {
        app.add_systems(Startup, spawn_player).add_systems(
            FixedUpdate,
            (
                (refresh_combatant, regenerate_hp, respawn).before(SimSystems::Intent),
                player_move_intent.in_set(SimSystems::Intent),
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
const PLAYER_NAME: &str = "Player";
const BODY_SPRITE: &str = "sprites/gm_female_body.sprite.ron";
/// Starting stats: a level-1 character that kills a 10 HP Drops in about two hits.
/// Edit them live in the F1 inspector; ATK, HIT, FLEE, ASPD and max HP follow.
const START_STATS: Stats = Stats {
    level: 1,
    str: 3,
    agi: 5,
    vit: 5,
    int: 1,
    dex: 5,
    luk: 3,
};
/// ATK of the equipped weapon (a basic dagger for now).
const WEAPON_ATK: i32 = 3;
/// Class/weapon base attack speed (RO's ASPD scale; 150 = one attack per second).
const BASE_ASPD: f32 = 150.0;
/// Natural HP regeneration interval while alive.
const REGEN_SECS: f32 = 4.0;

/// Countdown to the next natural HP regeneration tick.
#[derive(Component, Default)]
struct HpRegen(f32);
const HEAD_SPRITE: &str = "sprites/female_heads.sprite.ron";
const WEAPON_SPRITE: &str = "sprites/thief_daggers.sprite.ron";
/// The female Dagger's row in the weapon sheet.
const WEAPON_ROW: u32 = 0;

fn spawn_player(
    mut commands: Commands,
    asset_server: Res<AssetServer>,
    mut meshes: ResMut<Assets<Mesh>>,
    shadow: Res<BlobShadowAssets>,
) {
    let spawn = cell_center(PLAYER_SPAWN);
    let body = asset_server.load(BODY_SPRITE);
    commands
        .spawn((
            Name::new("Player"),
            DisplayName(PLAYER_NAME.to_string()),
            Player,
            CameraTarget,
            Mover {
                speed: PLAYER_SPEED,
                radius: PLAYER_RADIUS,
            },
            SimPosition::at(Vec2::new(spawn.x, spawn.z)),
            SpriteAnimation::new("idle"),
            BodySheet(body.clone()),
            (
                START_STATS,
                Combatant::from_stats(&START_STATS, WEAPON_ATK, BASE_ASPD),
                Health::full(max_hp(&START_STATS)),
                AttackCooldown::default(),
                HpRegen::default(),
                Inventory::default(),
            ),
            Targeting::default(),
            Action::default_input_map(),
            Transform::from_translation(spawn),
            Visibility::default(),
        ))
        .with_children(|player| {
            player.spawn((
                Name::new("Body"),
                SpriteLayer {
                    sheet: body,
                    role: LayerRole::Body,
                    row_offset: 0,
                }
                .bundle(&mut meshes),
            ));
            player.spawn((
                Name::new("Head"),
                SpriteLayer {
                    sheet: asset_server.load(HEAD_SPRITE),
                    role: LayerRole::Head,
                    row_offset: 0,
                }
                .bundle(&mut meshes),
            ));
            player.spawn((
                Name::new("Weapon"),
                SpriteLayer {
                    sheet: asset_server.load(WEAPON_SPRITE),
                    role: LayerRole::Weapon,
                    row_offset: WEAPON_ROW,
                }
                .bundle(&mut meshes),
            ));
            player.spawn(blob_shadow(&shadow, 0.45));
        });
}

/// The move stick wins (except mid-swing, which always plays out): it snaps to 8 directions,
/// rotated by the camera's (snapped) yaw so "up" always walks away from the camera along a grid
/// direction, and cancels any attack order.
/// Without stick input, an attack order walks the player into melee range and faces the target.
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
            Option<&mut AttackOrder>,
        ),
        (With<Player>, Without<Dead>),
    >,
    targets: Query<&SimPosition, Without<Player>>,
) {
    let (entity, actions, mover, pos, mut intent, mut facing, anim, order) = player.into_inner();
    // A swing plays out: movement is locked until the attack animation finishes.
    if anim.name == "attack" && !anim.finished {
        intent.0 = Vec2::ZERO;
        return;
    }
    let stick = input_override
        .stick
        .unwrap_or_else(|| actions.clamped_axis_pair(&Action::Move));
    if let Some(dir) = snap_8(stick, STICK_DEADZONE) {
        intent.0 = screen_to_ground(dir, rig.target_yaw());
        if order.is_some() {
            // Moving between swings cancels the attack.
            commands
                .entity(entity)
                .remove::<(AttackOrder, RestAnimation, Engaged, Swing)>();
        }
        return;
    }
    intent.0 = Vec2::ZERO;

    let Some(mut order) = order else {
        return;
    };
    let Ok(target) = targets.get(order.target) else {
        commands
            .entity(entity)
            .remove::<(AttackOrder, RestAnimation, Engaged)>();
        return;
    };
    let here = pos.current;
    let to_target = target.current - here;
    if to_target.length() <= melee_reach(order.in_reach) {
        order.path.clear();
        if let Some(dir) = Dir8::from_vec(to_target) {
            facing.set_if_neq(Facing(dir));
        }
        if !order.in_reach {
            order.in_reach = true;
            info!("In melee range of {}", order.target);
            commands
                .entity(entity)
                .insert((RestAnimation("stance"), Engaged(order.target)));
        }
        return;
    }
    if order.in_reach {
        order.in_reach = false;
        commands.entity(entity).remove::<(RestAnimation, Engaged)>();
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

/// Keeps ATK, HIT, FLEE, ASPD and max HP in step with stats (e.g. edited in the inspector).
fn refresh_combatant(
    mut players: Query<(&Stats, &mut Combatant, &mut Health), (With<Player>, Changed<Stats>)>,
) {
    for (stats, mut combatant, mut health) in &mut players {
        *combatant = Combatant::from_stats(stats, WEAPON_ATK, BASE_ASPD);
        health.max = max_hp(stats);
        health.current = health.current.min(health.max);
    }
}

/// Natural regeneration: a little HP every few seconds while alive.
fn regenerate_hp(
    time: Res<Time>,
    mut players: Query<(&mut HpRegen, &mut Health), (With<Player>, Without<Dead>)>,
) {
    for (mut regen, mut health) in &mut players {
        regen.0 += time.delta_secs();
        if regen.0 >= REGEN_SECS {
            regen.0 = 0.0;
            health.current = (health.current + (health.max / 40).max(1)).min(health.max);
        }
    }
}

/// After falling, stand up again at the spawn point with half HP.
fn respawn(
    mut commands: Commands,
    time: Res<Time>,
    mut players: Query<
        (Entity, &mut Dead, &mut SimPosition, &mut Health, &mut SpriteAnimation, &mut Targeting),
        With<Player>,
    >,
) {
    for (entity, mut dead, mut pos, mut health, mut anim, mut targeting) in &mut players {
        dead.respawn_in -= time.delta_secs();
        if dead.respawn_in > 0.0 {
            continue;
        }
        let spawn = cell_center(PLAYER_SPAWN);
        *pos = SimPosition::at(Vec2::new(spawn.x, spawn.z));
        health.current = (health.max / 2).max(1);
        anim.restart("idle");
        targeting.target = None;
        commands.entity(entity).remove::<(Dead, PickupOrder)>();
        info!("Respawned at the spawn point with {}/{} HP", health.current, health.max);
    }
}
