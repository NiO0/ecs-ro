//! NPCs (PLAN.md M9): characters placed by a level's `npcs` list, built from the same layered
//! sprites as the player. Click one (or press Interact — F / pad X — next to one) to talk: the
//! player walks over if needed, both turn to face each other, and the dialogue box opens. While it
//! is open, movement, attacks and looting wait.

pub mod dialogue;
pub mod guard;
pub mod marker;

use bevy::{prelude::*, ui::RelativeCursorPosition, window::PrimaryWindow};
use bevy_egui::input::EguiWantsInput;
use leafwing_input_manager::prelude::*;

use crate::combat::{Dead, DisplayName};
use crate::input::{Action, BlocksWorldPointer, InputOverride, pointer_over_panel};
use crate::level::{CurrentLevel, cell_center, walk_grid::WalkGrid};
use crate::movement::{Dir8, Facing, MoveIntent, Mover, SimPosition, SimSystems, follow_path, into_waypoints};
use crate::orders::{PlayerOrder, cancel_order, give_order};
use crate::player::{Player, player_move_intent};
use crate::sprite3d::{
    BlobShadowAssets, BodySheet, LayerRole, SpriteAnimation, SpriteLayer, SpriteQuad, SpriteSheet, blob_shadow,
};
use crate::story::{StorySetUp, StorySystems};
use crate::targeting::{Hovered, TargetingSystems, point_in_quad};
use crate::world_curve::WorldCurve;
use dialogue::{ActiveDialogue, Dialogue, Talk, dialogue_input, no_dialogue, show_dialogue};

pub struct NpcPlugin;

impl Plugin for NpcPlugin {
    fn build(&self, app: &mut App) {
        app.init_asset::<Dialogue>()
            .init_asset_loader::<dialogue::DialogueLoader>()
            .init_resource::<ActiveDialogue>()
            .init_resource::<HoveredNpc>()
            .add_systems(
                Update,
                (update_npc_hover, (click_npcs, interact_button).run_if(no_dialogue))
                    .chain()
                    .in_set(NpcSystems)
                    .after(TargetingSystems),
            )
            .configure_sets(Update, (TargetingSystems, NpcSystems).in_set(GameplayInput))
            .add_systems(
                Update,
                (dialogue_input, show_dialogue, rest_npcs).chain().after(GameplayInput),
            )
            .add_systems(
                Update,
                talk_at_start
                    .run_if(|| crate::args::has("--talk"))
                    .after(StorySystems)
                    .before(dialogue_input),
            )
            .add_systems(
                Update,
                marker::sync_role_bubbles.after(crate::camera::update_camera_rig),
            )
            .add_systems(
                FixedUpdate,
                (
                    walk_to_npc.in_set(SimSystems::Intent).after(player_move_intent),
                    // Like monsters, guards only think on the host (or offline).
                    guard::keep_watch
                        .in_set(SimSystems::Intent)
                        .run_if(crate::net::has_authority),
                ),
            );
    }
}

/// NPC hover and talking; looting runs after it, so Interact talks first.
#[derive(SystemSet, Debug, Clone, PartialEq, Eq, Hash)]
pub struct NpcSystems;

/// Everything that reads gameplay buttons (targeting, NPCs, looting). The dialogue reads its
/// buttons after them, so the press that closes a conversation can't also attack.
#[derive(SystemSet, Debug, Clone, PartialEq, Eq, Hash)]
pub struct GameplayInput;

/// Talk from this close (cells); the Interact button looks this far for someone to talk to.
const TALK_RANGE: f32 = 2.5;

/// An NPC, placed by a level.
#[derive(Debug, Clone)]
pub struct NpcDef {
    pub name: String,
    pub body: Handle<SpriteSheet>,
    pub head: Option<Handle<SpriteSheet>>,
    /// Hairstyle row on the head sheet.
    pub hair: u32,
    pub cell: IVec2,
    pub facing: Dir8,
    pub dialogue: Handle<Dialogue>,
    pub role: Option<marker::NpcRole>,
    /// Posted here to keep monsters away (see `guard.rs`).
    pub guard: Option<guard::GuardDef>,
}

#[derive(Component, Debug)]
pub struct Npc {
    pub dialogue: Handle<Dialogue>,
    /// The way it faces when nobody is talking to it.
    pub rest_facing: Dir8,
}

/// The NPC under the mouse cursor.
#[derive(Resource, Default)]
pub struct HoveredNpc(pub Option<Entity>);

/// An order to walk over and talk to an NPC (see `orders`).
#[derive(Debug)]
pub struct TalkOrder {
    npc: Entity,
    path: Vec<IVec2>,
    planned: bool,
}

/// Spawns an NPC standing on its cell (as a child of the level root, so it goes with the level).
pub fn spawn_npc(
    commands: &mut Commands,
    root: Entity,
    def: &NpcDef,
    meshes: &mut Assets<Mesh>,
    shadow: &BlobShadowAssets,
) {
    let pos = cell_center(def.cell);
    let mut npc = commands.spawn((
        Name::new(format!("NPC: {}", def.name)),
        DisplayName(def.name.clone()),
        Npc {
            dialogue: def.dialogue.clone(),
            rest_facing: def.facing,
        },
        SimPosition::at(Vec2::new(pos.x, pos.z)),
        Facing(def.facing),
        SpriteAnimation::new("idle"),
        BodySheet(def.body.clone()),
        Transform::from_translation(pos),
        Visibility::default(),
        ChildOf(root),
    ));
    if let Some(role) = def.role {
        npc.insert(role);
    }
    if let Some(guard) = &def.guard {
        npc.insert(guard::guard_bundle(guard, guard::post_of(def.cell)));
    }
    npc.with_children(|npc| {
        npc.spawn((
            Name::new("Body"),
            SpriteLayer {
                sheet: def.body.clone(),
                role: LayerRole::Body,
                row_offset: 0,
            }
            .bundle(meshes),
        ));
        if let Some(head) = &def.head {
            npc.spawn((
                Name::new("Head"),
                SpriteLayer {
                    sheet: head.clone(),
                    role: LayerRole::Head,
                    row_offset: def.hair,
                }
                .bundle(meshes),
            ));
        }
        npc.spawn(blob_shadow(shadow, 0.45));
    });
}

/// Finds the NPC under the cursor (monsters under it win).
#[allow(clippy::too_many_arguments)]
fn update_npc_hover(
    mut hovered_npc: ResMut<HoveredNpc>,
    hovered_mob: Res<Hovered>,
    active: Res<ActiveDialogue>,
    input_override: Res<InputOverride>,
    window: Single<&Window, With<PrimaryWindow>>,
    egui_input: Option<Res<EguiWantsInput>>,
    panels: Query<&RelativeCursorPosition, With<BlocksWorldPointer>>,
    camera: Single<(&Camera, &GlobalTransform), With<crate::camera::MainCamera>>,
    curve: Res<WorldCurve>,
    // NPCs in another room (or indoors while you're outside) can't be clicked through walls.
    npcs: Query<(Entity, &Children), (With<Npc>, Without<crate::interior::Shrouded>)>,
    quads: Query<(&SpriteQuad, &GlobalTransform)>,
) {
    hovered_npc.0 = None;
    if hovered_mob.0.is_some()
        || active.is_open()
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
    let mut best: Option<(Entity, f32)> = None;
    for (entity, children) in &npcs {
        for child in children.iter() {
            let Ok((quad, transform)) = quads.get(child) else {
                continue;
            };
            let origin = transform.translation();
            let screen: Vec<Vec2> = quad
                .corners
                .iter()
                .filter_map(|&c| curve.to_viewport(camera, camera_transform, origin + c))
                .collect();
            let Ok(corners) = <[Vec2; 4]>::try_from(screen) else {
                continue;
            };
            if point_in_quad(cursor, corners) {
                let depth = camera_transform.translation().distance(origin);
                if best.is_none_or(|(_, d)| depth < d) {
                    best = Some((entity, depth));
                }
            }
        }
    }
    hovered_npc.0 = best.map(|(entity, _)| entity);
}

/// Mouse: clicking an NPC walks over and talks.
fn click_npcs(
    mut commands: Commands,
    mouse: Res<ButtonInput<MouseButton>>,
    hovered: Res<HoveredNpc>,
    player: Single<Entity, (With<Player>, Without<Dead>)>,
) {
    if mouse.just_pressed(MouseButton::Left)
        && let Some(npc) = hovered.0
    {
        let talk = TalkOrder {
            npc,
            path: Vec::new(),
            planned: false,
        };
        give_order(&mut commands.entity(*player), PlayerOrder::Talk(talk));
    }
}

/// Interact (F / pad X): talk to the nearest NPC in reach. With nobody near, looting gets the
/// press instead (it runs after this and skips once a conversation is open).
#[allow(clippy::type_complexity)]
fn interact_button(
    mut commands: Commands,
    mut active: ResMut<ActiveDialogue>,
    dialogues: Res<Assets<Dialogue>>,
    player: Single<
        (Entity, &ActionState<Action>, &SimPosition, &mut Facing, &mut MoveIntent),
        (With<Player>, Without<Dead>, Without<Npc>),
    >,
    mut npcs: Query<(Entity, &Npc, &DisplayName, &SimPosition, &mut Facing), Without<Player>>,
) {
    let (entity, actions, pos, mut facing, mut intent) = player.into_inner();
    if !actions.just_pressed(&Action::Interact) {
        return;
    }
    let nearest = npcs
        .iter_mut()
        .map(|(npc_entity, npc, name, npc_pos, npc_facing)| {
            (
                npc_pos.current.distance(pos.current),
                npc_entity,
                npc,
                name,
                npc_pos.current,
                npc_facing,
            )
        })
        .filter(|(distance, ..)| *distance <= TALK_RANGE)
        .min_by(|a, b| a.0.total_cmp(&b.0));
    if let Some((_, npc_entity, npc, name, npc_pos, mut npc_facing)) = nearest {
        begin_talk(
            &mut commands,
            &mut active,
            &dialogues,
            entity,
            (pos.current, &mut facing, &mut intent),
            (npc_entity, npc, name, npc_pos, &mut npc_facing),
        );
    }
}

/// NPCs nobody is talking to go back to facing their own way.
fn rest_npcs(active: Res<ActiveDialogue>, mut npcs: Query<(Entity, &Npc, &mut Facing, Option<&guard::Guard>)>) {
    let talking = active.0.as_ref().map(|t| t.npc);
    for (entity, npc, mut facing, guard) in &mut npcs {
        // A guard away from its post faces where it's going (or fighting).
        if Some(entity) != talking && guard.is_none_or(|g| g.posted()) {
            facing.set_if_neq(Facing(npc.rest_facing));
        }
    }
}

/// Opens the NPC's conversation and turns the two to face each other.
fn begin_talk(
    commands: &mut Commands,
    active: &mut ActiveDialogue,
    dialogues: &Assets<Dialogue>,
    player: Entity,
    (player_pos, player_facing, intent): (Vec2, &mut Facing, &mut MoveIntent),
    (npc_entity, npc, name, npc_pos, npc_facing): (Entity, &Npc, &DisplayName, Vec2, &mut Facing),
) {
    if !dialogues.contains(&npc.dialogue) {
        return;
    }
    if let Some(dir) = Dir8::from_vec(npc_pos - player_pos) {
        player_facing.0 = dir;
    }
    if let Some(dir) = Dir8::from_vec(player_pos - npc_pos) {
        npc_facing.0 = dir;
    }
    intent.0 = Vec2::ZERO;
    cancel_order(&mut commands.entity(player));
    active.0 = Some(Talk::new(npc_entity, &name.0, npc.dialogue.clone()));
}

/// `--talk <name>`: opens an NPC's conversation as soon as the level is there and the story is
/// set up (see `story`).
#[allow(clippy::type_complexity)]
fn talk_at_start(
    mut commands: Commands,
    mut done: Local<bool>,
    set_up: Res<StorySetUp>,
    level: Res<CurrentLevel>,
    mut active: ResMut<ActiveDialogue>,
    dialogues: Res<Assets<Dialogue>>,
    player: Single<(Entity, &SimPosition, &mut Facing, &mut MoveIntent), (With<Player>, Without<Npc>)>,
    mut npcs: Query<(Entity, &Npc, &DisplayName, &SimPosition, &mut Facing), Without<Player>>,
) {
    if *done || !set_up.0 || level.shown.is_none() || level.switching() || npcs.is_empty() {
        return;
    }
    let wanted = crate::args::value("--talk").unwrap_or_default();
    let named = |name: &DisplayName| name.0.eq_ignore_ascii_case(wanted.trim());
    let Some((npc_entity, npc, name, npc_pos, mut npc_facing)) = npcs.iter_mut().find(|(_, _, name, ..)| named(name))
    else {
        let mut here: Vec<&str> = npcs.iter().map(|(_, _, name, ..)| name.0.as_str()).collect();
        here.sort_unstable();
        warn!(
            "--talk {wanted}: nobody here is called that (there's {})",
            here.join(", ")
        );
        *done = true;
        return;
    };
    if !dialogues.contains(&npc.dialogue) {
        return;
    }
    *done = true;
    let (player, pos, mut facing, mut intent) = player.into_inner();
    begin_talk(
        &mut commands,
        &mut active,
        &dialogues,
        player,
        (pos.current, &mut facing, &mut intent),
        (npc_entity, npc, name, npc_pos.current, &mut npc_facing),
    );
}

/// Walks to the NPC that was clicked and talks on arrival.
#[allow(clippy::type_complexity, clippy::too_many_arguments)]
fn walk_to_npc(
    mut commands: Commands,
    time: Res<Time>,
    grid: Option<Res<WalkGrid>>,
    mut active: ResMut<ActiveDialogue>,
    dialogues: Res<Assets<Dialogue>>,
    player: Single<
        (
            Entity,
            &Mover,
            &SimPosition,
            &mut MoveIntent,
            &mut Facing,
            &mut PlayerOrder,
        ),
        (With<Player>, Without<Dead>, Without<Npc>),
    >,
    mut npcs: Query<(&Npc, &DisplayName, &SimPosition, &mut Facing), Without<Player>>,
) {
    let (entity, mover, pos, mut intent, mut facing, mut order) = player.into_inner();
    let PlayerOrder::Talk(order) = &mut *order else {
        return;
    };
    let npc_entity = order.npc;
    let Ok((npc, name, npc_pos, mut npc_facing)) = npcs.get_mut(npc_entity) else {
        cancel_order(&mut commands.entity(entity));
        return;
    };
    let here = pos.current;
    let to_npc = npc_pos.current - here;
    if to_npc.length() <= TALK_RANGE {
        begin_talk(
            &mut commands,
            &mut active,
            &dialogues,
            entity,
            (here, &mut facing, &mut intent),
            (npc_entity, npc, name, npc_pos.current, &mut npc_facing),
        );
        return;
    }
    if !order.planned
        && let Some(grid) = &grid
    {
        order.planned = true;
        let path = grid.find_path(WalkGrid::cell_at(here), WalkGrid::cell_at(npc_pos.current), 60);
        order.path = path.map(into_waypoints).unwrap_or_default();
    }
    intent.0 = follow_path(&mut order.path, here, mover.speed * time.delta_secs());
    if intent.0 == Vec2::ZERO {
        intent.0 = to_npc.normalize_or_zero();
    }
}
