//! Looting (PLAN.md §5.7, M7). A dying monster rolls its drop table and the items pop out onto
//! the cells around the corpse. The player picks them up by clicking them (mouse) or with the
//! Loot button (the nearest item, walking over if needed), or gets them straight away with
//! auto-loot. Items go into a weight-limited inventory and every pickup is written to the
//! message log. Ground items vanish after a minute, blinking at the end.
//!
//! In co-op the host rolls the drops, and they always land on the ground for anyone to take. A
//! guest asks the host for an item with a [`PickupRequest`], and the first player to ask gets it.

mod inventory;
mod item;
mod ui;

pub use inventory::{Inventory, ItemStack};
pub use item::{ItemDef, Look, WeaponDef, item_path, validate as validate_item};

use bevy::{
    camera::visibility::NoFrustumCulling, ecs::system::SystemParam, light::NotShadowCaster,
    platform::collections::HashMap, prelude::*, ui::RelativeCursorPosition, window::PrimaryWindow,
};
use bevy_egui::input::EguiWantsInput;
use leafwing_input_manager::prelude::*;

use crate::camera::{MainCamera, update_camera_rig};
use crate::combat::{AttackOrder, Dead, Engaged, Stats, Swing};
use crate::input::{Action, BlocksWorldPointer, InputOverride, pointer_over_panel};
use crate::level::{LevelScoped, walk_grid::WalkGrid};
use crate::message_log::LogMessage;
use crate::mobs::{Dying, Mob, MobDef};
use crate::movement::{
    Dir8, Facing, MoveIntent, Mover, SimPosition, SimSystems, cell_center_2d, follow_path, into_waypoints,
};
use crate::net::NetRole;
use crate::npc::{GameplayInput, HoveredNpc, NpcSystems, dialogue::no_dialogue};
use crate::player::{Player, player_move_intent};
use crate::rng::GameRng;
use crate::sprite3d::{
    BlobShadowAssets, RestAnimation, SpriteAnimation, SpriteQuad, billboard_axes, blob_shadow, quad_mesh,
    sprite_material,
};
use crate::targeting::{Hovered, TargetingSystems, point_in_quad};
use crate::world_curve::WorldCurve;

pub struct LootPlugin;

impl Plugin for LootPlugin {
    fn build(&self, app: &mut App) {
        app.init_asset::<ItemDef>()
            .init_asset_loader::<item::ItemDefLoader>()
            .init_resource::<AutoLoot>()
            .init_resource::<HoveredItem>()
            .init_resource::<ItemMaterials>()
            .add_message::<PickupRequest>()
            .add_observer(drop_loot)
            .add_systems(
                Update,
                (
                    (
                        update_item_hover.in_set(ItemHoverSystems),
                        (click_items, loot_button, toggle_auto_loot).run_if(no_dialogue),
                    )
                        .chain()
                        .in_set(GameplayInput)
                        .after(TargetingSystems)
                        .after(NpcSystems),
                    (animate_ground_items, expire_ground_items, draw_item_icons)
                        .chain()
                        .after(update_camera_rig),
                    drop_simulator,
                ),
            )
            .add_systems(
                FixedUpdate,
                walk_to_pickup.in_set(SimSystems::Intent).after(player_move_intent),
            )
            .add_plugins(ui::LootUiPlugin);
    }
}

/// Finds the ground item under the cursor (other click handlers run after it).
#[derive(SystemSet, Debug, Clone, PartialEq, Eq, Hash)]
pub struct ItemHoverSystems;

/// One line of a monster's drop table.
#[derive(Debug, Clone)]
pub struct DropEntry {
    pub item: Handle<ItemDef>,
    /// Out of 10000, as in RO (7000 = 70%).
    pub chance: u32,
}

/// Rolls every line of a drop table once.
pub fn roll_drops(table: &[DropEntry], rng: &mut GameRng) -> Vec<Handle<ItemDef>> {
    table
        .iter()
        .filter(|entry| rng.next_u64() % 10_000 < entry.chance as u64)
        .map(|entry| entry.item.clone())
        .collect()
}

/// Seconds an item stays on the ground, and how long it blinks before vanishing.
const GROUND_SECS: f32 = 60.0;
const BLINK_SECS: f32 = 5.0;
/// The pop out of the corpse: flight time and peak height (cells).
const POP_SECS: f32 = 0.45;
const POP_HEIGHT: f32 = 1.1;
/// Items this close (cells) are picked up on the spot; the Loot button looks this far.
const PICKUP_REACH: f32 = 1.5;
const LOOT_SEARCH: f32 = 8.0;
/// Ground icons use the same pixel scale as the character sprites.
const ICON_PIXELS_PER_UNIT: f32 = 32.0;
/// How many kills the F8 drop test simulates.
const SIMULATED_KILLS: u32 = 1000;

/// Monster drops go straight into the inventory (toggled with L).
#[derive(Resource, Default)]
pub struct AutoLoot(pub bool);

/// An item lying on the ground.
#[derive(Component, Debug)]
pub struct GroundItem {
    pub item: Handle<ItemDef>,
    pub qty: u32,
    pub expires_in: f32,
}

/// Flying out of a corpse onto its landing spot.
#[derive(Component)]
pub struct PopArc {
    pub from: Vec3,
    pub to: Vec3,
    t: f32,
}

/// The camera-facing icon of a ground item (child of the [`GroundItem`]).
#[derive(Component)]
struct ItemIcon {
    image: Handle<Image>,
    /// Camera axes the mesh was last built for.
    drawn: Option<(Vec3, Vec3)>,
}

/// The player is walking over to pick up an item.
#[derive(Component, Debug)]
pub struct PickupOrder {
    item: Entity,
    path: Vec<IVec2>,
    planned: bool,
}

/// The ground item under the mouse cursor.
#[derive(Resource, Default)]
pub struct HoveredItem(pub Option<Entity>);

/// A co-op guest reached an item: it asks the host for it (see `net`).
#[derive(Message, Clone, Copy, Debug)]
pub struct PickupRequest {
    pub item: Entity,
}

/// One material per icon image.
#[derive(Resource, Default)]
pub struct ItemMaterials(HashMap<AssetId<Image>, Handle<StandardMaterial>>);

/// What putting an item on the ground takes.
#[derive(SystemParam)]
pub struct GroundItemSpawner<'w> {
    pub meshes: ResMut<'w, Assets<Mesh>>,
    materials: ResMut<'w, Assets<StandardMaterial>>,
    item_materials: ResMut<'w, ItemMaterials>,
    pub shadow: Res<'w, BlobShadowAssets>,
}

impl GroundItemSpawner<'_> {
    /// An item popping out of `from` (a corpse) onto `to`, vanishing after `expires_in` seconds.
    #[allow(clippy::too_many_arguments)]
    pub fn spawn(
        &mut self,
        commands: &mut Commands,
        item: Handle<ItemDef>,
        def: &ItemDef,
        qty: u32,
        from: Vec3,
        to: Vec3,
        expires_in: f32,
    ) -> Entity {
        let materials = &mut self.materials;
        let material = self
            .item_materials
            .0
            .entry(def.icon.id())
            .or_insert_with(|| materials.add(sprite_material(def.icon.clone())))
            .clone();
        let icon = self.meshes.add(quad_mesh([Vec3::ZERO; 4], [[0.0, 0.0]; 4]));
        commands
            .spawn((
                Name::new(format!("Ground Item: {}", def.name)),
                GroundItem { item, qty, expires_in },
                PopArc { from, to, t: 0.0 },
                Transform::from_translation(from),
                Visibility::default(),
            ))
            .with_children(|ground| {
                ground.spawn((
                    ItemIcon {
                        image: def.icon.clone(),
                        drawn: None,
                    },
                    SpriteQuad::default(),
                    Mesh3d(icon),
                    MeshMaterial3d(material),
                    Transform::default(),
                    NotShadowCaster,
                    NoFrustumCulling,
                ));
                ground.spawn(blob_shadow(&self.shadow, 0.22));
            })
            .id()
    }
}

/// A monster started dying: roll its drops and throw them onto the ground (or, with auto-loot,
/// into the player's bag while there's room). Only the game that runs the world rolls; in co-op
/// the drops always land on the ground, for whoever gets there first.
#[allow(clippy::too_many_arguments)]
fn drop_loot(
    dying: On<Add, Dying>,
    mut commands: Commands,
    mobs: Query<(&Mob, &SimPosition)>,
    mob_defs: Res<Assets<MobDef>>,
    items: Res<Assets<ItemDef>>,
    grid: Option<Res<WalkGrid>>,
    (auto_loot, role): (Res<AutoLoot>, Res<NetRole>),
    mut rng: ResMut<GameRng>,
    mut spawner: GroundItemSpawner,
    mut player: Query<(&mut Inventory, &Stats), With<Player>>,
    mut log: MessageWriter<LogMessage>,
) {
    if !role.has_authority() {
        return;
    }
    let Ok((mob, pos)) = mobs.get(dying.entity) else {
        return;
    };
    let Some(def) = mob_defs.get(&mob.def) else {
        return;
    };
    let floor = |p: Vec2| grid.as_deref().map_or(0.0, |g| g.height_at(p));
    let corpse = Vec3::new(pos.current.x, floor(pos.current), pos.current.y);
    for item in roll_drops(&def.drops, &mut rng) {
        let Some(item_def) = items.get(&item) else {
            continue;
        };
        if auto_loot.0
            && *role == NetRole::Offline
            && let Ok((mut inventory, stats)) = player.single_mut()
        {
            let capacity = inventory.capacity(stats);
            if inventory.try_add(&item, 1, capacity, &items).is_ok() {
                log.write(LogMessage::loot(format!("You got {} x 1 (auto-loot)", item_def.name)));
                continue;
            }
            log.write(LogMessage::warn(
                "You cannot carry more items because you are overweight.",
            ));
        }
        let landing = landing_spot(corpse, grid.as_deref(), &mut rng);
        let ground = spawner.spawn(&mut commands, item.clone(), item_def, 1, corpse, landing, GROUND_SECS);
        commands.entity(ground).insert(LevelScoped);
    }
}

/// A random spot on a walkable cell next to (or on) the corpse's cell.
fn landing_spot(corpse: Vec3, grid: Option<&WalkGrid>, rng: &mut GameRng) -> Vec3 {
    let here = WalkGrid::cell_at(corpse.xz());
    let cell = (0..12)
        .map(|_| here + IVec2::new(rng.range_i32(-1, 1), rng.range_i32(-1, 1)))
        .find(|&cell| grid.is_none_or(|g| g.passable(here, cell)))
        .unwrap_or(here);
    let spot = cell_center_2d(cell) + Vec2::new(rng.range_f32(-0.2, 0.2), rng.range_f32(-0.2, 0.2));
    Vec3::new(spot.x, grid.map_or(0.0, |g| g.height_at(spot)), spot.y)
}

/// The pop: across the ground in a line, up and down in a parabola (the icon rises, the shadow
/// stays on the ground).
fn animate_ground_items(
    mut commands: Commands,
    time: Res<Time>,
    mut items: Query<(Entity, &mut PopArc, &mut Transform, &Children)>,
    mut icons: Query<&mut Transform, (With<ItemIcon>, Without<PopArc>)>,
) {
    for (entity, mut arc, mut transform, children) in &mut items {
        arc.t = (arc.t + time.delta_secs() / POP_SECS).min(1.0);
        let t = arc.t;
        transform.translation = arc.from.lerp(arc.to, t);
        for child in children.iter() {
            if let Ok(mut icon) = icons.get_mut(child) {
                icon.translation.y = 4.0 * POP_HEIGHT * t * (1.0 - t);
            }
        }
        if t >= 1.0 {
            commands.entity(entity).remove::<PopArc>();
        }
    }
}

/// Items vanish after a minute, blinking during the last seconds.
fn expire_ground_items(
    mut commands: Commands,
    time: Res<Time>,
    mut items: Query<(Entity, &mut GroundItem, &mut Visibility)>,
) {
    for (entity, mut item, mut visibility) in &mut items {
        item.expires_in -= time.delta_secs();
        if item.expires_in <= 0.0 {
            commands.entity(entity).despawn();
            continue;
        }
        let shown = item.expires_in > BLINK_SECS || (item.expires_in * 4.0).fract() > 0.35;
        visibility.set_if_neq(if shown {
            Visibility::Inherited
        } else {
            Visibility::Hidden
        });
    }
}

/// Icons face the camera like the sprites: an upright quad rebuilt from the camera's axes (with
/// normals pointing up so it is lit like the ground), standing on its bottom edge.
fn draw_item_icons(
    camera: Single<&Transform, With<MainCamera>>,
    images: Res<Assets<Image>>,
    mut meshes: ResMut<Assets<Mesh>>,
    mut icons: Query<(&mut ItemIcon, &Mesh3d, &mut SpriteQuad)>,
) {
    let (right, up, _) = billboard_axes(&camera);
    for (mut icon, mesh, mut quad) in &mut icons {
        if icon.drawn == Some((right, up)) {
            continue;
        }
        let Some(image) = images.get(&icon.image) else {
            continue;
        };
        icon.drawn = Some((right, up));
        let size = image.size_f32() / ICON_PIXELS_PER_UNIT;
        let half = right * size.x / 2.0;
        let top = up * size.y;
        quad.corners = [-half, half, half + top, -half + top];
        let _ = meshes.insert(
            mesh.id(),
            quad_mesh(quad.corners, [[0.0, 1.0], [1.0, 1.0], [1.0, 0.0], [0.0, 0.0]]),
        );
    }
}

/// Finds the ground item under the cursor (monsters under it win).
#[allow(clippy::too_many_arguments)]
fn update_item_hover(
    mut hovered_item: ResMut<HoveredItem>,
    hovered_mob: Res<Hovered>,
    hovered_npc: Res<HoveredNpc>,
    input_override: Res<InputOverride>,
    window: Single<&Window, With<PrimaryWindow>>,
    egui_input: Option<Res<EguiWantsInput>>,
    panels: Query<&RelativeCursorPosition, With<BlocksWorldPointer>>,
    camera: Single<(&Camera, &GlobalTransform), With<MainCamera>>,
    curve: Res<WorldCurve>,
    icons: Query<(&ChildOf, &SpriteQuad, &GlobalTransform), With<ItemIcon>>,
) {
    hovered_item.0 = None;
    if hovered_mob.0.is_some()
        || hovered_npc.0.is_some()
        || egui_input.is_some_and(|e| e.wants_any_pointer_input())
        || pointer_over_panel(&input_override, &panels)
    {
        return;
    }
    let real_cursor = if input_override.scripted_mouse {
        None
    } else {
        window.cursor_position()
    };
    let Some(cursor) = input_override.cursor.or(real_cursor) else {
        return;
    };
    let (camera, camera_transform) = *camera;
    // A little slack around the small icons makes them easier to hit.
    let grow = |corners: [Vec2; 4]| {
        let center = corners.iter().sum::<Vec2>() / 4.0;
        corners.map(|c| center + (c - center) * 1.35)
    };
    let mut best: Option<(Entity, f32)> = None;
    for (parent, quad, transform) in &icons {
        let origin = transform.translation();
        let screen: Vec<Vec2> = quad
            .corners
            .iter()
            .filter_map(|&c| curve.to_viewport(camera, camera_transform, origin + c))
            .collect();
        let Ok(corners) = <[Vec2; 4]>::try_from(screen) else {
            continue;
        };
        if point_in_quad(cursor, grow(corners)) {
            let depth = camera_transform.translation().distance(origin);
            if best.is_none_or(|(_, d)| depth < d) {
                best = Some((parent.parent(), depth));
            }
        }
    }
    hovered_item.0 = best.map(|(entity, _)| entity);
}

/// Sends the player to pick up an item, dropping any attack in progress.
fn order_pickup(commands: &mut Commands, player: Entity, item: Entity) {
    commands
        .entity(player)
        .remove::<(AttackOrder, RestAnimation, Engaged, Swing, crate::click_move::MoveOrder)>()
        .insert(PickupOrder {
            item,
            path: Vec::new(),
            planned: false,
        });
}

/// Mouse: clicking an item walks over and picks it up.
fn click_items(
    mut commands: Commands,
    mouse: Res<ButtonInput<MouseButton>>,
    hovered: Res<HoveredItem>,
    player: Single<Entity, (With<Player>, Without<Dead>)>,
) {
    if mouse.just_pressed(MouseButton::Left)
        && let Some(item) = hovered.0
    {
        order_pickup(&mut commands, *player, item);
    }
}

/// Loot button: the nearest item within reach of a short walk.
fn loot_button(
    mut commands: Commands,
    player: Single<(Entity, &ActionState<Action>, &SimPosition), (With<Player>, Without<Dead>)>,
    items: Query<(Entity, &Transform), With<GroundItem>>,
    mut log: MessageWriter<LogMessage>,
) {
    let (entity, actions, pos) = *player;
    if !actions.just_pressed(&Action::Interact) {
        return;
    }
    let nearest = items
        .iter()
        .map(|(item, transform)| (item, transform.translation.xz().distance(pos.current)))
        .filter(|(_, distance)| *distance <= LOOT_SEARCH)
        .min_by(|a, b| a.1.total_cmp(&b.1));
    match nearest {
        Some((item, _)) => order_pickup(&mut commands, entity, item),
        None => {
            log.write(LogMessage::info("There is nothing to pick up nearby."));
        }
    }
}

fn toggle_auto_loot(
    player: Single<&ActionState<Action>, With<Player>>,
    mut auto_loot: ResMut<AutoLoot>,
    role: Res<NetRole>,
    mut log: MessageWriter<LogMessage>,
) {
    if player.just_pressed(&Action::ToggleAutoLoot) {
        auto_loot.0 = !auto_loot.0;
        log.write(LogMessage::info(match (auto_loot.0, *role) {
            (false, _) => "Auto-loot off",
            (true, NetRole::Offline) => "Auto-loot on",
            (true, _) => "Auto-loot on (paused in co-op: drops land on the ground for everyone)",
        }));
    }
}

/// Walks to the ordered item and picks it up within reach (a co-op guest asks the host for it).
/// The move stick or a new attack cancels it; a swing in progress finishes first.
#[allow(clippy::type_complexity, clippy::too_many_arguments)]
fn walk_to_pickup(
    mut commands: Commands,
    time: Res<Time>,
    grid: Option<Res<WalkGrid>>,
    role: Res<NetRole>,
    mut requests: MessageWriter<PickupRequest>,
    player: Single<
        (
            Entity,
            &Mover,
            &SimPosition,
            &mut MoveIntent,
            &mut Facing,
            &SpriteAnimation,
            &mut PickupOrder,
            &mut Inventory,
            &Stats,
            Has<AttackOrder>,
        ),
        (With<Player>, Without<Dead>),
    >,
    ground: Query<(&GroundItem, &Transform, Has<PopArc>)>,
    items: Res<Assets<ItemDef>>,
    mut log: MessageWriter<LogMessage>,
) {
    let (entity, mover, pos, mut intent, mut facing, anim, mut order, mut inventory, stats, attacking) =
        player.into_inner();
    // The stick already steered this step (see player_move_intent), or an attack was ordered.
    if attacking || intent.0 != Vec2::ZERO {
        commands.entity(entity).remove::<PickupOrder>();
        return;
    }
    if anim.is_attacking() {
        return;
    }
    let Ok((ground_item, transform, popping)) = ground.get(order.item) else {
        commands.entity(entity).remove::<PickupOrder>();
        return;
    };
    let here = pos.current;
    let to_item = transform.translation.xz() - here;
    if to_item.length() <= PICKUP_REACH {
        if popping {
            return; // let it land first
        }
        if let Some(dir) = Dir8::from_vec(to_item) {
            facing.set_if_neq(Facing(dir));
        }
        commands.entity(entity).remove::<PickupOrder>();
        let Some(def) = items.get(&ground_item.item) else {
            return;
        };
        if !role.has_authority() {
            if inventory.fits(&ground_item.item, ground_item.qty, inventory.capacity(stats), &items) {
                requests.write(PickupRequest { item: order.item });
            } else {
                log.write(LogMessage::warn(
                    "You cannot carry more items because you are overweight.",
                ));
            }
            return;
        }
        let capacity = inventory.capacity(stats);
        match inventory.try_add(&ground_item.item, ground_item.qty, capacity, &items) {
            Ok(()) => {
                commands.entity(order.item).despawn();
                log.write(LogMessage::loot(format!("You got {} x {}", def.name, ground_item.qty)));
            }
            Err(_) => {
                log.write(LogMessage::warn(
                    "You cannot carry more items because you are overweight.",
                ));
            }
        }
        return;
    }
    if !order.planned
        && let Some(grid) = &grid
    {
        order.planned = true;
        let path = grid.find_path(
            WalkGrid::cell_at(here),
            WalkGrid::cell_at(transform.translation.xz()),
            60,
        );
        order.path = path.map(into_waypoints).unwrap_or_default();
    }
    intent.0 = follow_path(&mut order.path, here, mover.speed * time.delta_secs());
    if intent.0 == Vec2::ZERO {
        // On the item's cell (or no path): close in directly.
        intent.0 = to_item.normalize_or_zero();
    }
}

/// F8: simulates many kills of every loaded monster type and compares the item counts with
/// the drop rates, to check the drop rolls.
fn drop_simulator(
    keys: Res<ButtonInput<KeyCode>>,
    mob_defs: Res<Assets<MobDef>>,
    items: Res<Assets<ItemDef>>,
    mut rng: ResMut<GameRng>,
    mut log: MessageWriter<LogMessage>,
) {
    if !keys.just_pressed(KeyCode::F8) {
        return;
    }
    for (_, def) in mob_defs.iter() {
        let mut counts: HashMap<AssetId<ItemDef>, u32> = HashMap::default();
        for _ in 0..SIMULATED_KILLS {
            for item in roll_drops(&def.drops, &mut rng) {
                *counts.entry(item.id()).or_default() += 1;
            }
        }
        let report: Vec<String> = def
            .drops
            .iter()
            .map(|entry| {
                let name = items.get(&entry.item).map_or("?", |i| i.name.as_str());
                let got = counts.get(&entry.item.id()).copied().unwrap_or(0);
                let expected = SIMULATED_KILLS as f32 * entry.chance as f32 / 10_000.0;
                format!("{name} {got} (expected {expected:.0})")
            })
            .collect();
        let report = if report.is_empty() {
            "no drops".to_string()
        } else {
            report.join(", ")
        };
        log.write(LogMessage::info(format!(
            "{} x {SIMULATED_KILLS} kills: {report}",
            def.name
        )));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn drop_rolls_match_their_chances() {
        let mut items = Assets::<ItemDef>::default();
        let mut item = || {
            items.add(ItemDef {
                name: String::new(),
                icon: Handle::default(),
                weight: 1,
                description: String::new(),
                weapon: None,
            })
        };
        let table = [
            DropEntry {
                item: item(),
                chance: 7000,
            },
            DropEntry {
                item: item(),
                chance: 100,
            },
            DropEntry {
                item: item(),
                chance: 0,
            },
            DropEntry {
                item: item(),
                chance: 10_000,
            },
        ];
        let mut rng = GameRng::seeded(7);
        let mut counts = [0u32; 4];
        let kills = 20_000;
        for _ in 0..kills {
            for dropped in roll_drops(&table, &mut rng) {
                let line = table.iter().position(|e| e.item == dropped).unwrap();
                counts[line] += 1;
            }
        }
        // 70% within ±1.5 points, 1% within ±0.3, never and always exactly.
        assert!((13_700..=14_300).contains(&counts[0]), "{counts:?}");
        assert!((140..=260).contains(&counts[1]), "{counts:?}");
        assert_eq!(counts[2], 0);
        assert_eq!(counts[3], kills);
    }

    // ---- Headless integration tests: a bare app (no window or renderer) running the real
    // systems on hand-made monsters, items and players.

    use bevy::ecs::system::RunSystemOnce;

    use crate::combat::Stats;
    use crate::mobs::{Aggro, kill};
    use crate::movement::Dir8;

    const STATS: Stats = Stats {
        level: 1,
        str: 1,
        agi: 1,
        vit: 1,
        int: 1,
        dex: 1,
        luk: 1,
    };

    fn headless_app() -> App {
        let mut app = App::new();
        app.add_plugins((MinimalPlugins, AssetPlugin::default()))
            .init_asset::<Image>()
            .init_asset::<Mesh>()
            .init_asset::<StandardMaterial>()
            .init_asset::<MobDef>()
            .init_asset::<ItemDef>()
            .init_resource::<BlobShadowAssets>()
            .init_resource::<ItemMaterials>()
            .init_resource::<AutoLoot>()
            .init_resource::<GameRng>()
            .init_resource::<NetRole>()
            .add_message::<LogMessage>()
            .add_message::<PickupRequest>()
            .add_observer(drop_loot);
        app
    }

    fn add_item(app: &mut App, name: &str, weight: u32) -> Handle<ItemDef> {
        app.world_mut().resource_mut::<Assets<ItemDef>>().add(ItemDef {
            name: name.into(),
            icon: Handle::default(),
            weight,
            description: String::new(),
            weapon: None,
        })
    }

    /// A monster at `at` that always drops `item`.
    fn spawn_monster(app: &mut App, item: &Handle<ItemDef>, at: Vec2) -> Entity {
        let def = app.world_mut().resource_mut::<Assets<MobDef>>().add(MobDef {
            name: "Test Monster".into(),
            sprite: Handle::default(),
            level: 1,
            hp: 10,
            atk: (1, 2),
            def: 0,
            stats: STATS,
            attack_delay: 1.0,
            speed: 2.0,
            radius: 0.4,
            aggro: Aggro::Passive,
            view_range: 8.0,
            shadow_radius: 0.5,
            drops: vec![DropEntry {
                item: item.clone(),
                chance: 10_000,
            }],
            base_exp: 0,
            job_exp: 0,
            size: Default::default(),
            element: Default::default(),
            back: 1.0,
            detects_hidden: false,
            pack: false,
            skirmish: false,
            flee_below: None,
            turn_secs: 0.15,
            special: None,
        });
        app.world_mut()
            .spawn((
                Mob { def, spawner: None },
                SimPosition::at(at),
                SpriteAnimation::new("idle"),
            ))
            .id()
    }

    fn kill_monster(app: &mut App, monster: Entity) {
        app.world_mut()
            .run_system_once(move |mut commands: Commands, mut anims: Query<&mut SpriteAnimation>| {
                let mut anim = anims.get_mut(monster).unwrap();
                kill(&mut commands, monster, &mut anim);
            })
            .unwrap();
    }

    fn spawn_player(app: &mut App, at: Vec2) -> Entity {
        app.world_mut()
            .spawn((
                Player,
                STATS,
                Inventory::default(),
                Mover {
                    speed: 6.0,
                    radius: 0.35,
                },
                SimPosition::at(at),
                MoveIntent::default(),
                Facing(Dir8::S),
                SpriteAnimation::new("idle"),
            ))
            .id()
    }

    fn ground_items(app: &mut App) -> Vec<(Handle<ItemDef>, Vec3, bool)> {
        let mut query = app.world_mut().query::<(&GroundItem, &Transform, Has<PopArc>)>();
        query
            .iter(app.world())
            .map(|(g, t, popping)| (g.item.clone(), t.translation, popping))
            .collect()
    }

    fn log_lines(app: &App) -> Vec<String> {
        let messages = app.world().resource::<Messages<LogMessage>>();
        messages
            .iter_current_update_messages()
            .map(|m| m.text.clone())
            .collect()
    }

    #[test]
    fn killing_a_monster_drops_its_loot_next_to_the_corpse() {
        let mut app = headless_app();
        let jellopy = add_item(&mut app, "Jellopy", 1);
        let corpse = Vec2::new(3.5, 4.5);
        let monster = spawn_monster(&mut app, &jellopy, corpse);
        assert!(ground_items(&mut app).is_empty());

        kill_monster(&mut app, monster);

        let items = ground_items(&mut app);
        assert_eq!(items.len(), 1, "one guaranteed drop");
        let (item, at, popping) = &items[0];
        assert_eq!(*item, jellopy);
        assert!(*popping, "it pops out of the corpse");
        assert_eq!(at.xz(), corpse, "the pop starts at the corpse");
        // It lands on the corpse's cell or a neighbour.
        let mut arcs = app.world_mut().query::<&PopArc>();
        let landing = arcs.single(app.world()).unwrap().to.xz();
        assert!(
            (landing - corpse).abs().max_element() <= 1.0 + 0.2 + f32::EPSILON,
            "{landing}"
        );
    }

    #[test]
    fn auto_loot_puts_drops_straight_into_the_bag() {
        let mut app = headless_app();
        app.world_mut().resource_mut::<AutoLoot>().0 = true;
        let jellopy = add_item(&mut app, "Jellopy", 1);
        let player = spawn_player(&mut app, Vec2::ZERO);
        let monster = spawn_monster(&mut app, &jellopy, Vec2::new(2.5, 0.5));

        kill_monster(&mut app, monster);

        assert!(ground_items(&mut app).is_empty());
        let inventory = app.world().get::<Inventory>(player).unwrap();
        assert_eq!(inventory.stacks.len(), 1);
        assert_eq!(
            (inventory.stacks[0].item.clone(), inventory.stacks[0].qty),
            (jellopy, 1)
        );
        assert!(
            log_lines(&app).iter().any(|l| l.contains("Jellopy")),
            "{:?}",
            log_lines(&app)
        );
    }

    #[test]
    fn auto_loot_drops_what_is_too_heavy() {
        let mut app = headless_app();
        app.world_mut().resource_mut::<AutoLoot>().0 = true;
        let anvil = add_item(&mut app, "Anvil", 5000);
        spawn_player(&mut app, Vec2::ZERO);
        let monster = spawn_monster(&mut app, &anvil, Vec2::new(2.5, 0.5));

        kill_monster(&mut app, monster);

        assert_eq!(ground_items(&mut app).len(), 1, "the anvil stays on the ground");
        assert!(log_lines(&app).iter().any(|l| l.contains("overweight")));
    }

    #[test]
    fn a_pickup_order_collects_an_item_in_reach() {
        let mut app = headless_app();
        let jellopy = add_item(&mut app, "Jellopy", 1);
        let player = spawn_player(&mut app, Vec2::new(0.5, 0.5));
        let item = app
            .world_mut()
            .spawn((
                GroundItem {
                    item: jellopy.clone(),
                    qty: 2,
                    expires_in: GROUND_SECS,
                },
                Transform::from_xyz(1.5, 0.0, 0.5),
            ))
            .id();
        app.world_mut().entity_mut(player).insert(PickupOrder {
            item,
            path: Vec::new(),
            planned: false,
        });

        app.world_mut().run_system_once(walk_to_pickup).unwrap();

        assert!(app.world().get_entity(item).is_err(), "picked up");
        assert!(app.world().get::<PickupOrder>(player).is_none(), "order done");
        let inventory = app.world().get::<Inventory>(player).unwrap();
        assert_eq!(inventory.stacks[0].qty, 2);
        assert_eq!(
            app.world().get::<Facing>(player).unwrap().0,
            Dir8::E,
            "turns to the item"
        );
    }

    #[test]
    fn a_co_op_guest_asks_the_host_for_the_item() {
        let mut app = headless_app();
        *app.world_mut().resource_mut::<NetRole>() = NetRole::Guest;
        let jellopy = add_item(&mut app, "Jellopy", 1);
        let player = spawn_player(&mut app, Vec2::new(0.5, 0.5));
        let item = app
            .world_mut()
            .spawn((
                GroundItem {
                    item: jellopy,
                    qty: 1,
                    expires_in: GROUND_SECS,
                },
                Transform::from_xyz(1.5, 0.0, 0.5),
            ))
            .id();
        app.world_mut().entity_mut(player).insert(PickupOrder {
            item,
            path: Vec::new(),
            planned: false,
        });

        app.world_mut().run_system_once(walk_to_pickup).unwrap();

        assert!(app.world().get_entity(item).is_ok(), "the host hands it over");
        assert!(app.world().get::<PickupOrder>(player).is_none(), "order done");
        assert!(app.world().get::<Inventory>(player).unwrap().stacks.is_empty());
        let requests = app.world().resource::<Messages<PickupRequest>>();
        let asked: Vec<Entity> = requests.iter_current_update_messages().map(|r| r.item).collect();
        assert_eq!(asked, vec![item]);
    }

    #[test]
    fn a_co_op_guest_rolls_no_drops() {
        let mut app = headless_app();
        *app.world_mut().resource_mut::<NetRole>() = NetRole::Guest;
        let jellopy = add_item(&mut app, "Jellopy", 1);
        let monster = spawn_monster(&mut app, &jellopy, Vec2::new(3.5, 4.5));

        kill_monster(&mut app, monster);

        assert!(
            ground_items(&mut app).is_empty(),
            "the host's drops arrive over the network"
        );
    }

    #[test]
    fn a_pickup_order_walks_to_a_distant_item() {
        let mut app = headless_app();
        let jellopy = add_item(&mut app, "Jellopy", 1);
        let player = spawn_player(&mut app, Vec2::new(0.5, 0.5));
        let item = app
            .world_mut()
            .spawn((
                GroundItem {
                    item: jellopy,
                    qty: 1,
                    expires_in: GROUND_SECS,
                },
                Transform::from_xyz(0.5, 0.0, -5.5),
            ))
            .id();
        app.world_mut().entity_mut(player).insert(PickupOrder {
            item,
            path: Vec::new(),
            planned: false,
        });

        app.world_mut().run_system_once(walk_to_pickup).unwrap();

        assert!(app.world().get_entity(item).is_ok(), "still on the ground");
        assert!(app.world().get::<PickupOrder>(player).is_some(), "still walking");
        let intent = app.world().get::<MoveIntent>(player).unwrap().0;
        assert!(intent.y < -0.9, "heads north to it: {intent}");
    }
}
