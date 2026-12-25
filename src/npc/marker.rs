//! Key NPCs show what they do in a speech bubble over their heads, Octopath style: someone to talk
//! to, a shop, a healer, an inn, a warp, a smith or a quest. A level gives an NPC its `role`; the
//! bubble shows while the player is near and in the same place (both indoors in the same room, or
//! both outdoors), bobbing gently. Icons are `assets/ui/npc_roles/<role>.png`
//! (`tools/make_npc_role_icons.py`).

use bevy::prelude::*;
use serde::Deserialize;

use crate::camera::MainCamera;
use crate::interior::Shrouded;
use crate::movement::SimPosition;
use crate::player::Player;
use crate::sprite3d::SPRITE_SCALE;
use crate::world_curve::WorldCurve;

/// What an NPC does for the player.
#[derive(Component, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub enum NpcRole {
    Talk,
    Shop,
    Heal,
    Inn,
    Warp,
    Smith,
    Quest,
    /// A guard keeping monsters away.
    Guard,
    /// Weapons to try.
    Weapons,
    /// Changes a Novice's class (and lends classes for a trial).
    Job,
}

impl NpcRole {
    pub fn icon(self) -> &'static str {
        match self {
            NpcRole::Talk => "ui/npc_roles/talk.png",
            NpcRole::Shop => "ui/npc_roles/shop.png",
            NpcRole::Heal => "ui/npc_roles/heal.png",
            NpcRole::Inn => "ui/npc_roles/inn.png",
            NpcRole::Warp => "ui/npc_roles/warp.png",
            NpcRole::Smith => "ui/npc_roles/smith.png",
            NpcRole::Quest => "ui/npc_roles/quest.png",
            NpcRole::Guard => "ui/npc_roles/guard.png",
            NpcRole::Weapons => "ui/npc_roles/weapons.png",
            NpcRole::Job => "ui/npc_roles/job.png",
        }
    }
}

/// Bubble images are this many pixels, drawn at `SCALE` screen pixels each.
const BUBBLE_PX: Vec2 = Vec2::new(22.0, 20.0);
const SCALE: f32 = 2.0;
/// Shown within this many cells of the player.
const SHOW_RANGE: f32 = 9.0;
/// The bubble's tail points at this height above the NPC's feet (just over the head).
const HEAD_HEIGHT: f32 = 3.1 * SPRITE_SCALE;

#[derive(Component)]
pub struct RoleBubble {
    owner: Entity,
}

/// The NPC has its bubble.
#[derive(Component)]
pub struct HasRoleBubble;

/// Spawns, places and shows or hides every role bubble.
#[allow(clippy::type_complexity)]
pub fn sync_role_bubbles(
    mut commands: Commands,
    asset_server: Res<AssetServer>,
    time: Res<Time>,
    camera: Single<(&Camera, &GlobalTransform), With<MainCamera>>,
    curve: Res<WorldCurve>,
    player: Option<Single<&SimPosition, With<Player>>>,
    npcs: Query<(
        Entity,
        &NpcRole,
        &Transform,
        &SimPosition,
        Has<HasRoleBubble>,
        Has<Shrouded>,
    )>,
    mut bubbles: Query<(Entity, &RoleBubble, &mut Node, &mut Visibility)>,
) {
    let size = BUBBLE_PX * SCALE;
    for (entity, role, _, _, has_bubble, _) in &npcs {
        if !has_bubble {
            commands.spawn((
                Name::new("Role Bubble"),
                RoleBubble { owner: entity },
                ImageNode::new(asset_server.load(role.icon())),
                Node {
                    position_type: PositionType::Absolute,
                    width: Val::Px(size.x),
                    height: Val::Px(size.y),
                    ..default()
                },
                Visibility::Hidden,
            ));
            commands.entity(entity).insert(HasRoleBubble);
        }
    }

    let (camera, camera_transform) = *camera;
    let player = player.map(|p| p.current);
    for (bubble_entity, bubble, mut node, mut visibility) in &mut bubbles {
        let Ok((_, _, transform, pos, _, shrouded)) = npcs.get(bubble.owner) else {
            commands.entity(bubble_entity).despawn();
            continue;
        };
        let near = player.is_some_and(|p| p.distance(pos.current) <= SHOW_RANGE);
        let screen = curve.to_viewport(camera, camera_transform, transform.translation + Vec3::Y * HEAD_HEIGHT);
        let shown = near && !shrouded && screen.is_some();
        visibility.set_if_neq(if shown {
            Visibility::Inherited
        } else {
            Visibility::Hidden
        });
        if let Some(screen) = screen {
            // A slow bob, out of step between NPCs.
            let bob = (time.elapsed_secs() * 2.4 + (bubble.owner.to_bits() % 97) as f32 * 1.7).sin() * 2.0;
            node.left = Val::Px((screen.x - size.x / 2.0).round());
            node.top = Val::Px((screen.y - size.y + bob).round());
        }
    }
}
