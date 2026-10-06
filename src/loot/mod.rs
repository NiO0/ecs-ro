//! Looting (PLAN.md §5.7, M7). A dying monster rolls its drop table and the items pop out onto
//! the cells around the corpse. The player picks them up by clicking them (mouse) or with the
//! Loot button (the nearest item, walking over if needed), or gets them straight away with
//! auto-loot. Items go into a weight-limited inventory and every pickup is written to the
//! message log. Ground items vanish after a minute, blinking at the end.

mod inventory;
mod item;
mod ui;

pub use inventory::{max_weight, Inventory};
pub use item::{item_path, ItemDef};

use bevy::{
    camera::visibility::NoFrustumCulling, light::NotShadowCaster, platform::collections::HashMap, prelude::*,
    ui::RelativeCursorPosition, window::PrimaryWindow,
};
use bevy_egui::input::EguiWantsInput;
use leafwing_input_manager::prelude::*;

use crate::camera::{update_camera_rig, MainCamera};
use crate::combat::{AttackOrder, Dead, Engaged, Stats, Swing};
use crate::input::{pointer_over_panel, Action, BlocksWorldPointer, InputOverride};
use crate::level::walk_grid::WalkGrid;
use crate::message_log::LogMessage;
use crate::mobs::{Dying, Mob, MobDef};
use crate::movement::{cell_center_2d, follow_path, into_waypoints, Dir8, Facing, MoveIntent, Mover, SimPosition, SimSystems};
use crate::player::{player_move_intent, Player};
use crate::rng::GameRng;
use crate::sprite3d::{blob_shadow, quad_mesh, sprite_material, BlobShadowAssets, RestAnimation, SpriteAnimation, SpriteQuad};
use crate::targeting::{point_in_quad, Hovered, TargetingSystems};

pub struct LootPlugin;

impl Plugin for LootPlugin {
    fn build(&self, app: &mut App) {
        app.init_asset::<ItemDef>()
            .init_asset_loader::<item::ItemDefLoader>()
            .init_resource::<AutoLoot>()
            .init_resource::<HoveredItem>()
            .init_resource::<ItemMaterials>()
            .add_observer(drop_loot)
            .add_systems(
                Update,
                (
                    (update_item_hover, click_items, loot_button, toggle_auto_loot)
                        .chain()
                        .after(TargetingSystems),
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
struct PopArc {
    from: Vec3,
    to: Vec3,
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

/// One material per icon image.
#[derive(Resource, Default)]
struct ItemMaterials(HashMap<AssetId<Image>, Handle<StandardMaterial>>);

/// A monster started dying: roll its drops and throw them onto the ground (or, with auto-loot,
/// into the player's bag while there's room).
#[allow(clippy::too_many_arguments)]
fn drop_loot(
    dying: On<Add, Dying>,
    mut commands: Commands,
    mobs: Query<(&Mob, &SimPosition)>,
    mob_defs: Res<Assets<MobDef>>,
    items: Res<Assets<ItemDef>>,
    grid: Option<Res<WalkGrid>>,
    auto_loot: Res<AutoLoot>,
    mut rng: ResMut<GameRng>,
    mut meshes: ResMut<Assets<Mesh>>,
    mut materials: ResMut<Assets<StandardMaterial>>,
    mut item_materials: ResMut<ItemMaterials>,
    shadow: Res<BlobShadowAssets>,
    mut player: Query<(&mut Inventory, &Stats), With<Player>>,
    mut log: MessageWriter<LogMessage>,
) {
    let Ok((mob, pos)) = mobs.get(dying.entity) else {
        return;
    };
    let Some(def) = mob_defs.get(&mob.def) else {
        return;
    };
    let corpse = Vec3::new(pos.current.x, 0.0, pos.current.y);
    for item in roll_drops(&def.drops, &mut rng) {
        let Some(item_def) = items.get(&item) else {
            continue;
        };
        if auto_loot.0
            && let Ok((mut inventory, stats)) = player.single_mut()
        {
            if inventory.try_add(&item, 1, max_weight(stats), &items).is_ok() {
                log.write(LogMessage::loot(format!("You got {} x 1 (auto-loot)", item_def.name)));
                continue;
            }
            log.write(LogMessage::warn("You cannot carry more items because you are overweight."));
        }
        let landing = landing_spot(corpse, grid.as_deref(), &mut rng);
        let material = item_materials
            .0
            .entry(item_def.icon.id())
            .or_insert_with(|| materials.add(sprite_material(item_def.icon.clone())))
            .clone();
        commands
            .spawn((
                Name::new(format!("Ground Item: {}", item_def.name)),
                GroundItem {
                    item: item.clone(),
                    qty: 1,
                    expires_in: GROUND_SECS,
                },
                PopArc {
                    from: corpse,
                    to: landing,
                    t: 0.0,
                },
                Transform::from_translation(corpse),
                Visibility::default(),
            ))
            .with_children(|ground| {
                ground.spawn((
                    ItemIcon {
                        image: item_def.icon.clone(),
                        drawn: None,
                    },
                    SpriteQuad::default(),
                    Mesh3d(meshes.add(quad_mesh([Vec3::ZERO; 4], [[0.0, 0.0]; 4]))),
                    MeshMaterial3d(material),
                    Transform::default(),
                    NotShadowCaster,
                    NoFrustumCulling,
                ));
                ground.spawn(blob_shadow(&shadow, 0.22));
            });
    }
}

/// A random spot on a walkable cell next to (or on) the corpse's cell.
fn landing_spot(corpse: Vec3, grid: Option<&WalkGrid>, rng: &mut GameRng) -> Vec3 {
    let here = WalkGrid::cell_at(corpse.xz());
    let cell = (0..12)
        .map(|_| here + IVec2::new(rng.range_i32(-1, 1), rng.range_i32(-1, 1)))
        .find(|&cell| grid.is_none_or(|g| g.is_walkable(cell)))
        .unwrap_or(here);
    let spot = cell_center_2d(cell) + Vec2::new(rng.range_f32(-0.2, 0.2), rng.range_f32(-0.2, 0.2));
    Vec3::new(spot.x, 0.0, spot.y)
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
        visibility.set_if_neq(if shown { Visibility::Inherited } else { Visibility::Hidden });
    }
}

/// Icons face the camera like the sprites: the quad is rebuilt from the camera's axes (with
/// normals pointing up so it is lit like the ground), standing on its bottom edge.
fn draw_item_icons(
    camera: Single<&Transform, With<MainCamera>>,
    images: Res<Assets<Image>>,
    mut meshes: ResMut<Assets<Mesh>>,
    mut icons: Query<(&mut ItemIcon, &Mesh3d, &mut SpriteQuad)>,
) {
    let (right, up) = (*camera.right(), *camera.up());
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
        let _ = meshes.insert(mesh.id(), quad_mesh(quad.corners, [[0.0, 1.0], [1.0, 1.0], [1.0, 0.0], [0.0, 0.0]]));
    }
}

/// Finds the ground item under the cursor (monsters under it win).
#[allow(clippy::too_many_arguments)]
fn update_item_hover(
    mut hovered_item: ResMut<HoveredItem>,
    hovered_mob: Res<Hovered>,
    input_override: Res<InputOverride>,
    window: Single<&Window, With<PrimaryWindow>>,
    egui_input: Option<Res<EguiWantsInput>>,
    panels: Query<&RelativeCursorPosition, With<BlocksWorldPointer>>,
    camera: Single<(&Camera, &GlobalTransform), With<MainCamera>>,
    icons: Query<(&ChildOf, &SpriteQuad, &GlobalTransform), With<ItemIcon>>,
) {
    hovered_item.0 = None;
    if hovered_mob.0.is_some()
        || egui_input.is_some_and(|e| e.wants_any_pointer_input())
        || pointer_over_panel(&input_override, &panels)
    {
        return;
    }
    let real_cursor = if input_override.scripted_mouse { None } else { window.cursor_position() };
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
            .filter_map(|&c| camera.world_to_viewport(camera_transform, origin + c).ok())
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
        .remove::<(AttackOrder, RestAnimation, Engaged, Swing)>()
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
    if !actions.just_pressed(&Action::Loot) {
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
    mut log: MessageWriter<LogMessage>,
) {
    if player.just_pressed(&Action::ToggleAutoLoot) {
        auto_loot.0 = !auto_loot.0;
        log.write(LogMessage::info(if auto_loot.0 { "Auto-loot on" } else { "Auto-loot off" }));
    }
}

/// Walks to the ordered item and picks it up within reach. The move stick or a new attack
/// cancels it; a swing in progress finishes first.
#[allow(clippy::type_complexity)]
fn walk_to_pickup(
    mut commands: Commands,
    time: Res<Time>,
    grid: Option<Res<WalkGrid>>,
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
    if anim.name == "attack" && !anim.finished {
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
        match inventory.try_add(&ground_item.item, ground_item.qty, max_weight(stats), &items) {
            Ok(()) => {
                commands.entity(order.item).despawn();
                log.write(LogMessage::loot(format!("You got {} x {}", def.name, ground_item.qty)));
            }
            Err(_) => {
                log.write(LogMessage::warn("You cannot carry more items because you are overweight."));
            }
        }
        return;
    }
    if !order.planned
        && let Some(grid) = &grid
    {
        order.planned = true;
        let path = grid.find_path(WalkGrid::cell_at(here), WalkGrid::cell_at(transform.translation.xz()), 60);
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
        let report = if report.is_empty() { "no drops".to_string() } else { report.join(", ") };
        log.write(LogMessage::info(format!("{} x {SIMULATED_KILLS} kills: {report}", def.name)));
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
            })
        };
        let table = [
            DropEntry { item: item(), chance: 7000 },
            DropEntry { item: item(), chance: 100 },
            DropEntry { item: item(), chance: 0 },
            DropEntry { item: item(), chance: 10_000 },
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
}
