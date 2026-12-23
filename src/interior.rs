//! Building interiors, Octopath Traveler style. Walk through a door and the view settles on the
//! room at a fixed angle, the roof and the walls between the camera and the room fade away, the
//! world outside dims to a faint glimpse that fades into darkness, and the light becomes the
//! room's own lamps. Walk out and it all comes back.
//!
//! A room is declared in the level's `.level.ron` (`interiors`, see `level::def::InteriorDef`):
//! the cells its floor covers, the name prefixes of the glb objects to cut away, and the fixed
//! view. The view indoors never turns, so a room only needs modelling for that one side: the walls
//! facing the camera are cut away, and the backs of furniture are never seen.
//!
//! - Darkening the outside and straightening the curved world happen in every world material's
//!   shader ([`RoomShade`], `world_curve.rs`).
//! - Units in a different place from the player (outside while they're in, or in a room while
//!   they're outside) are [`Shrouded`]: no name, HP bar or role bubble, and NPCs can't be clicked.
//! - Lamps inside a room ([`RoomLamp`]) only shine while the view is in that room: the walls
//!   would block them outside anyway, and outdoors they'd only cost frame time.
//! - It's all presentation and local to each player: in co-op everyone has their own view.

use std::f32::consts::TAU;

use bevy::prelude::*;

use crate::camera::{CameraRig, FOCUS_HEIGHT, update_camera_rig};
use crate::level::{
    CurrentLevel, LevelEntered,
    def::{InteriorDef, LevelDef},
    walk_grid::WalkGrid,
};
use crate::look::{LookSettings, Sun, apply_look};
use crate::movement::SimPosition;
use crate::occlusion::Faded;
use crate::player::Player;
use crate::world_curve::{CurvedMaterial, RoomShade};

pub struct InteriorPlugin;

impl Plugin for InteriorPlugin {
    fn build(&self, app: &mut App) {
        app.init_resource::<Indoors>().add_systems(
            Update,
            (
                step_in_and_out,
                (
                    cut_away,
                    light_the_room.after(apply_look),
                    find_room_lamps,
                    room_lamps,
                    shroud_units,
                ),
            )
                .chain()
                .before(update_camera_rig),
        );
    }
}

/// Stepping in or out takes this long (the camera, the cut-away, the darkness and the light).
const BLEND_SECS: f32 = 0.45;
/// The lit box reaches this far past the room's floor cells, so the walls standing on the cells
/// around it stay lit.
const WALL_MARGIN: f32 = 0.6;

/// Where the player's view is.
#[derive(Resource, Default)]
pub struct Indoors {
    /// The room the player stands in (an index into the level's interiors).
    pub room: Option<usize>,
    /// 0 outdoors .. 1 indoors, eased over [`BLEND_SECS`].
    pub amount: f32,
    /// The room being shown: stays set while fading back out.
    shown: Option<usize>,
    /// The camera's turn, angle and zoom outdoors, given back on the way out.
    outdoor_view: Option<(f32, f32, f32)>,
    /// Meshes cut away for `cut_room`.
    cut: Vec<Entity>,
    cut_room: Option<usize>,
}

/// A mesh faded out because the view is inside its building: the material it had before.
#[derive(Component)]
pub struct CutAway {
    original: Handle<CurvedMaterial>,
    alpha: f32,
}

/// A lamp standing in a room: it shines (at `intensity`) only while the view is in that room.
#[derive(Component)]
pub struct RoomLamp {
    room: usize,
    intensity: f32,
}

/// A unit somewhere the player's view isn't (see the module docs).
#[derive(Component)]
pub struct Shrouded;

/// The rooms of the level being shown.
fn rooms<'a>(current: &CurrentLevel, levels: &'a Assets<LevelDef>) -> &'a [InteriorDef] {
    current
        .shown
        .as_ref()
        .and_then(|handle| levels.get(handle))
        .map_or(&[], |level| level.interiors.as_slice())
}

fn room_at(rooms: &[InteriorDef], pos: Vec2) -> Option<usize> {
    let cell = WalkGrid::cell_at(pos);
    rooms.iter().position(|room| room.contains(cell))
}

/// The ease used for everything that blends in and out.
fn ease(t: f32) -> f32 {
    t * t * (3.0 - 2.0 * t)
}

/// Notices the player stepping into or out of a room: sets the camera, blends `amount`, and
/// keeps the room shade and the camera's focus on the room.
#[allow(clippy::too_many_arguments)]
fn step_in_and_out(
    mut indoors: ResMut<Indoors>,
    mut entered: MessageReader<LevelEntered>,
    current: Res<CurrentLevel>,
    levels: Res<Assets<LevelDef>>,
    grid: Option<Res<WalkGrid>>,
    player: Option<Single<&SimPosition, With<Player>>>,
    mut rig: Single<&mut CameraRig>,
    mut shade: ResMut<RoomShade>,
    time: Res<Time>,
) {
    // A new level starts outdoors, at once: the old level's rooms are gone.
    if entered.read().count() > 0 {
        go_outdoors(&mut indoors, &mut rig);
        indoors.amount = 0.0;
        indoors.shown = None;
        indoors.cut.clear();
        indoors.cut_room = None;
    }
    let rooms = rooms(&current, &levels);
    let player = player.map(|p| p.current);
    let room = player.and_then(|p| room_at(rooms, p));
    if room != indoors.room {
        match room.and_then(|i| rooms.get(i)) {
            Some(def) => {
                // Keep the outdoor view from before the first room (rooms can open into rooms).
                if indoors.outdoor_view.is_none() {
                    indoors.outdoor_view = Some((rig.yaw_goal, rig.pitch_goal, rig.view_height));
                }
                // The same direction, by the shortest turn.
                rig.yaw_goal = def.yaw + ((rig.yaw_goal - def.yaw) / TAU).round() * TAU;
                rig.pitch_goal = def.pitch;
                rig.view_height = def.view_height;
                rig.locked = true;
                indoors.shown = room;
                info!("Inside {}", def.name);
            }
            None => go_outdoors(&mut indoors, &mut rig),
        }
        indoors.room = room;
    }

    let target = if indoors.room.is_some() { 1.0 } else { 0.0 };
    let step = time.delta_secs() / BLEND_SECS;
    indoors.amount = if target > indoors.amount {
        (indoors.amount + step).min(target)
    } else {
        (indoors.amount - step).max(target)
    };
    if indoors.amount == 0.0 && indoors.room.is_none() {
        indoors.shown = None;
    }

    let Some(def) = indoors.shown.and_then(|i| rooms.get(i)) else {
        shade.set_if_neq(RoomShade::default());
        return;
    };
    // The floor: the lowest cell of the room (they're normally all the same).
    let floor = grid.as_ref().map_or(0.0, |grid| {
        (0..def.size.y)
            .flat_map(|z| (0..def.size.x).map(move |x| def.min + IVec2::new(x, z)))
            .map(|cell| grid.cell_height(cell))
            .fold(f32::INFINITY, f32::min)
    });
    let corner = def.min.as_vec2();
    let far = (def.min + def.size).as_vec2();
    shade.set_if_neq(RoomShade {
        min: Vec3::new(corner.x - WALL_MARGIN, floor - 1.0, corner.y - WALL_MARGIN),
        max: Vec3::new(far.x + WALL_MARGIN, floor + def.height, far.y + WALL_MARGIN),
        amount: ease(indoors.amount),
    });
    if indoors.room.is_some() {
        let center = (corner + far) / 2.0;
        let toward = player.map_or(center, |p| center.lerp(p, def.follow));
        rig.focus_override = Some(Vec3::new(toward.x, floor + FOCUS_HEIGHT, toward.y));
    }
}

/// Gives the camera back its outdoor view and control.
fn go_outdoors(indoors: &mut Indoors, rig: &mut CameraRig) {
    if let Some((yaw, pitch, view_height)) = indoors.outdoor_view.take() {
        rig.yaw_goal = yaw;
        rig.pitch_goal = pitch;
        rig.view_height = view_height;
    }
    rig.locked = false;
    rig.focus_override = None;
}

/// Fades the shown room's cut-away objects out (and back in), each with its own see-through copy
/// of its material, so other meshes sharing the material stay solid.
#[allow(clippy::too_many_arguments)]
fn cut_away(
    mut commands: Commands,
    mut indoors: ResMut<Indoors>,
    current: Res<CurrentLevel>,
    levels: Res<Assets<LevelDef>>,
    names: Query<(Entity, &Name)>,
    children: Query<&Children>,
    mut meshes: Query<(
        &mut MeshMaterial3d<CurvedMaterial>,
        &mut Visibility,
        Option<&mut CutAway>,
        Option<&Faded>,
    )>,
    mut materials: ResMut<Assets<CurvedMaterial>>,
) {
    let rooms = rooms(&current, &levels);
    // Another room (or none): put back what was cut away for the last one.
    if indoors.cut_room != indoors.shown {
        for entity in std::mem::take(&mut indoors.cut) {
            if let Ok((mut material, mut visibility, Some(cut), _)) = meshes.get_mut(entity) {
                material.0 = cut.original.clone();
                *visibility = Visibility::Inherited;
                commands.entity(entity).try_remove::<CutAway>();
            }
        }
        indoors.cut_room = indoors.shown;
    }
    let Some(def) = indoors.shown.and_then(|i| rooms.get(i)) else {
        return;
    };

    // Find the room's cut-away meshes every frame while it's shown: a mesh only gets its curved
    // material a frame after the scene spawns, and the level may have just loaded.
    for (node, name) in &names {
        if !def
            .cutaway
            .iter()
            .any(|prefix| name.as_str().starts_with(prefix.as_str()))
        {
            continue;
        }
        for entity in std::iter::once(node).chain(children.iter_descendants(node)) {
            let Ok((mut material, _, None, faded)) = meshes.get_mut(entity) else {
                continue;
            };
            // Already fading because it hid the player: start from its own material.
            let original = faded.map_or_else(|| material.0.clone(), |faded| faded.original.clone());
            let Some(mut see_through) = materials.get(&original).cloned() else {
                continue;
            };
            see_through.base.alpha_mode = AlphaMode::Blend;
            material.0 = materials.add(see_through);
            let mut entity_commands = commands.entity(entity);
            entity_commands.insert(CutAway { original, alpha: 1.0 });
            if faded.is_some() {
                entity_commands.remove::<Faded>();
            }
            indoors.cut.push(entity);
        }
    }

    let alpha = 1.0 - ease(indoors.amount);
    for &entity in &indoors.cut {
        let Ok((material, mut visibility, Some(mut cut), _)) = meshes.get_mut(entity) else {
            continue;
        };
        if cut.alpha == alpha {
            continue;
        }
        cut.alpha = alpha;
        if let Some(mut see_through) = materials.get_mut(&material.0) {
            see_through.base.base_color.set_alpha(alpha);
        }
        // Fully gone: don't draw it at all (or let it shade the room).
        visibility.set_if_neq(if alpha <= 0.0 {
            Visibility::Hidden
        } else {
            Visibility::Inherited
        });
    }
}

/// Dims the sun and the ambient light to the room's share while indoors (lamps light the room).
fn light_the_room(
    indoors: Res<Indoors>,
    current: Res<CurrentLevel>,
    levels: Res<Assets<LevelDef>>,
    look: Res<LookSettings>,
    mut sun: Query<&mut DirectionalLight, With<Sun>>,
    mut ambient: ResMut<GlobalAmbientLight>,
) {
    let (sun_share, ambient_share) = indoors
        .shown
        .and_then(|i| rooms(&current, &levels).get(i))
        .map_or((1.0, 1.0), |room| (room.sun, room.ambient));
    let t = ease(indoors.amount);
    let sun_wanted = look.sun_illuminance * (1.0 + (sun_share - 1.0) * t);
    let ambient_wanted = look.ambient_brightness * (1.0 + (ambient_share - 1.0) * t);
    for mut light in &mut sun {
        if (light.illuminance - sun_wanted).abs() > 0.5 {
            light.illuminance = sun_wanted;
        }
    }
    if (ambient.brightness - ambient_wanted).abs() > 0.05 {
        ambient.brightness = ambient_wanted;
    }
}

/// Lamps the level places inside a room's walls become that room's lamps.
fn find_room_lamps(
    mut commands: Commands,
    current: Res<CurrentLevel>,
    levels: Res<Assets<LevelDef>>,
    lamps: Query<(Entity, &PointLight, &Transform), Added<PointLight>>,
) {
    let rooms = rooms(&current, &levels);
    for (entity, light, transform) in &lamps {
        let at = transform.translation.xz();
        let inside = rooms.iter().position(|room| {
            let (min, max) = (
                room.min.as_vec2() - WALL_MARGIN,
                (room.min + room.size).as_vec2() + WALL_MARGIN,
            );
            at.cmpge(min).all() && at.cmple(max).all()
        });
        if let Some(room) = inside {
            commands.entity(entity).try_insert(RoomLamp {
                room,
                intensity: light.intensity,
            });
        }
    }
}

/// Room lamps fade in with the view going indoors and are off (not drawn at all) outdoors.
fn room_lamps(indoors: Res<Indoors>, mut lamps: Query<(&RoomLamp, &mut PointLight, &mut Visibility)>) {
    for (lamp, mut light, mut visibility) in &mut lamps {
        let share = if indoors.shown == Some(lamp.room) {
            ease(indoors.amount)
        } else {
            0.0
        };
        let wanted = lamp.intensity * share;
        if light.intensity != wanted {
            light.intensity = wanted;
        }
        visibility.set_if_neq(if share > 0.0 {
            Visibility::Inherited
        } else {
            Visibility::Hidden
        });
    }
}

/// Marks units that are somewhere the player isn't (another room, or indoors while the player is
/// out), and clears the mark when they're together again.
fn shroud_units(
    mut commands: Commands,
    indoors: Res<Indoors>,
    current: Res<CurrentLevel>,
    levels: Res<Assets<LevelDef>>,
    units: Query<(Entity, &SimPosition, Has<Shrouded>), Without<Player>>,
) {
    let rooms = rooms(&current, &levels);
    for (entity, pos, shrouded) in &units {
        let elsewhere = !rooms.is_empty() && room_at(rooms, pos.current) != indoors.room;
        if elsewhere && !shrouded {
            commands.entity(entity).try_insert(Shrouded);
        } else if !elsewhere && shrouded {
            commands.entity(entity).try_remove::<Shrouded>();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn room() -> InteriorDef {
        InteriorDef {
            name: "Inn".into(),
            min: IVec2::new(-11, 24),
            size: IVec2::new(7, 5),
            cutaway: vec!["inn_roof".into()],
            yaw: 0.0,
            pitch: 0.66,
            view_height: 9.0,
            follow: 0.25,
            height: 3.2,
            sun: 0.15,
            ambient: 0.5,
        }
    }

    #[test]
    fn a_room_covers_its_floor_cells_only() {
        let rooms = [room()];
        assert_eq!(room_at(&rooms, Vec2::new(-10.5, 24.5)), Some(0));
        assert_eq!(room_at(&rooms, Vec2::new(-4.5, 28.9)), Some(0));
        // The wall ring and the doorway outside it are outdoors.
        assert_eq!(room_at(&rooms, Vec2::new(-3.5, 26.0)), None);
        assert_eq!(room_at(&rooms, Vec2::new(-7.5, 29.5)), None);
    }

    #[test]
    fn the_ease_starts_and_ends_gently() {
        assert_eq!(ease(0.0), 0.0);
        assert_eq!(ease(1.0), 1.0);
        assert!((ease(0.5) - 0.5).abs() < 1e-6);
        assert!(ease(0.1) < 0.1);
    }
}
