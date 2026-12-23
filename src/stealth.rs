//! Stealth: hiding from monsters, and striking from hiding.
//!
//! - **Tall grass:** a character in thick tall grass (see `level::ground`) is *concealed*:
//!   monsters only notice them up close ([`COVER_SIGHT`] cells) and lose a chase when they slip
//!   off into it (see `mobs::ai`). Attacking gives them away for a moment ([`REVEAL_SECS`]).
//! - **Hiding** (a Thief skill): concealed anywhere and unseen even up close, except by monsters
//!   that detect hiding (demons, insects). It drains SP and the character can't walk; attacking
//!   ends it, while Shadow Step keeps it (see `skills`).
//! - **Shadow Step** (a Thief skill) leaves its user unseen, as if hidden, for a moment
//!   ([`SHADOW_GRACE_SECS`]) right behind the monster it stepped to: time for a Back Stab.
//! - **Ambush:** a blow struck while concealed is an ambush: +50% and sure to land (see
//!   `combat::tactics`).
//!
//! In co-op each player's game tells the others when they're hiding or stepping out of the
//! shadows, so the host's monsters can't see them either; tall grass each game sees for itself.
//!
//! A concealed character is drawn dimmed (darker still when hidden), and the buff bar shows it.

use bevy::{platform::collections::HashMap, prelude::*};

use crate::combat::juice::FlashedFrom;
use crate::combat::{DamageDealt, Dead, Sp};
use crate::interior::Indoors;
use crate::level::ground::GroundMap;
use crate::message_log::LogMessage;
use crate::movement::{SimPosition, SimSystems};
use crate::net::RemotePlayer;
use crate::player::Player;
use crate::sprite3d::SpriteLayer;
use crate::world_curve::CurvedMaterial;

pub struct StealthPlugin;

impl Plugin for StealthPlugin {
    fn build(&self, app: &mut App) {
        app.init_resource::<ShadeMaterials>()
            .add_systems(
                FixedUpdate,
                (drain_hiding, update_concealment).chain().in_set(SimSystems::Intent),
            )
            .add_systems(Update, (reveal_attackers, shade_concealed));
    }
}

/// How thick the tall grass must be to hide in (`GroundMap::grass_at`).
pub const COVER_GRASS: f32 = 0.3;
/// Monsters notice a concealed character only this close (cells).
pub const COVER_SIGHT: f32 = 2.5;
/// Attacking gives a character away for this long.
pub const REVEAL_SECS: f32 = 1.5;
/// Shadow Step leaves its user unseen this long.
pub const SHADOW_GRACE_SECS: f32 = 1.5;

/// After another player's blow, how long their game may take to hear of it and report that they've
/// come out of hiding. Reports of them hiding are old news until then.
const REPORT_LAG_SECS: f32 = 0.5;

/// Hard to see: in tall grass, or `hidden` by the Hiding skill.
#[derive(Component, Clone, Copy, Debug, PartialEq, Eq)]
pub struct Concealed {
    pub hidden: bool,
}

/// The Hiding skill is on: SP drains every `drain_every` seconds.
#[derive(Component, Clone, Copy, Debug)]
pub struct Hiding {
    pub drain_every: f32,
    pub until_drain: f32,
}

/// Just attacked: seen, whatever the cover, for `0` more seconds.
#[derive(Component, Clone, Copy, Debug)]
pub struct Revealed(pub f32);

/// Just stepped out of the shadows (Shadow Step): unseen for `0` more seconds, unless they attack.
#[derive(Component, Clone, Copy, Debug)]
pub struct ShadowGrace(pub f32);

/// Attacking gives you away, and ends Hiding (and Shadow Step's grace).
#[allow(clippy::type_complexity)]
fn reveal_attackers(
    mut commands: Commands,
    time: Res<Time>,
    mut blows: MessageReader<DamageDealt>,
    characters: Query<(Has<Hiding>, Has<Player>), Or<(With<Player>, With<RemotePlayer>)>>,
    mut revealed: Query<(Entity, &mut Revealed)>,
    mut log: MessageWriter<LogMessage>,
) {
    for (entity, mut reveal) in &mut revealed {
        reveal.0 -= time.delta_secs();
        if reveal.0 <= 0.0 {
            commands.entity(entity).remove::<Revealed>();
        }
    }
    for blow in blows.read() {
        let Ok((hiding, mine)) = characters.get(blow.attacker) else {
            continue;
        };
        commands
            .entity(blow.attacker)
            .try_insert(Revealed(REVEAL_SECS))
            .remove::<ShadowGrace>();
        if hiding {
            commands.entity(blow.attacker).remove::<Hiding>();
            if mine {
                log.write(LogMessage::info("You strike from hiding and are seen."));
            }
        }
    }
}

/// Hiding costs SP over time; out of SP, it ends.
fn drain_hiding(
    mut commands: Commands,
    time: Res<Time>,
    mut hiders: Query<(Entity, &mut Hiding, &mut Sp, Has<Player>)>,
    mut log: MessageWriter<LogMessage>,
) {
    for (entity, mut hiding, mut sp, mine) in &mut hiders {
        hiding.until_drain -= time.delta_secs();
        if hiding.until_drain > 0.0 {
            continue;
        }
        hiding.until_drain = hiding.drain_every;
        if sp.current <= 0 {
            commands.entity(entity).remove::<Hiding>();
            if mine {
                log.write(LogMessage::warn("Out of SP: you come out of hiding."));
            }
        } else {
            sp.current -= 1;
        }
    }
}

/// Whether a character is concealed, and how: Hiding (or Shadow Step's grace) hides anywhere;
/// tall grass hides unless they just attacked (and never indoors).
pub fn concealment(hiding: bool, grass: f32, revealed: bool, indoors: bool) -> Option<Concealed> {
    if hiding {
        Some(Concealed { hidden: true })
    } else if grass >= COVER_GRASS && !revealed && !indoors {
        Some(Concealed { hidden: false })
    } else {
        None
    }
}

#[allow(clippy::type_complexity)]
fn update_concealment(
    mut commands: Commands,
    time: Res<Time>,
    ground: Option<Res<GroundMap>>,
    indoors: Res<Indoors>,
    mut characters: Query<
        (
            Entity,
            &SimPosition,
            Option<&Concealed>,
            Option<&mut ShadowGrace>,
            Has<Hiding>,
            Option<&Revealed>,
            Has<Dead>,
            Has<Player>,
            Option<&RemotePlayer>,
        ),
        Or<(With<Player>, With<RemotePlayer>)>,
    >,
) {
    for (entity, pos, current, grace, hiding, revealed, dead, mine, remote) in &mut characters {
        let old_news = revealed.is_some_and(|r| r.0 > REVEAL_SECS - REPORT_LAG_SECS);
        let hiding = hiding || (remote.is_some_and(|r| r.hidden) && !old_news);
        let grass = ground.as_ref().map_or(0.0, |g| g.grass_at(pos.current));
        // Only this game knows whether its own player is indoors.
        let inside = mine && indoors.room.is_some();
        let graced = match grace {
            Some(mut grace) => {
                grace.0 -= time.delta_secs();
                if grace.0 <= 0.0 {
                    commands.entity(entity).remove::<ShadowGrace>();
                }
                grace.0 > 0.0
            }
            None => false,
        };
        let wanted = if dead {
            None
        } else {
            concealment(hiding || graced, grass, revealed.is_some(), inside)
        };
        match (wanted, current) {
            (Some(w), Some(c)) if w == *c => {}
            (Some(w), _) => {
                commands.entity(entity).try_insert(w);
            }
            (None, Some(_)) => {
                commands.entity(entity).remove::<Concealed>();
            }
            (None, None) => {}
        }
    }
}

/// A layer showing its dimmed twin; this is the material to put back, and whether it's the
/// hidden (darker) one.
#[derive(Component)]
struct ShadedFrom(Handle<CurvedMaterial>, bool);

#[derive(Resource, Default)]
struct ShadeMaterials(HashMap<(AssetId<CurvedMaterial>, bool), Handle<CurvedMaterial>>);

/// Dims a concealed character's sprite (darker when hidden) and brightens it again after. A
/// layer in the middle of a hit flash waits for the flash to end.
#[allow(clippy::type_complexity)]
fn shade_concealed(
    mut commands: Commands,
    characters: Query<(Option<&Concealed>, &Children), Or<(With<Player>, With<RemotePlayer>)>>,
    layers: Query<(&MeshMaterial3d<CurvedMaterial>, Option<&ShadedFrom>), (With<SpriteLayer>, Without<FlashedFrom>)>,
    mut materials: ResMut<Assets<CurvedMaterial>>,
    mut twins: ResMut<ShadeMaterials>,
) {
    for (concealed, children) in &characters {
        let wanted = concealed.map(|c| c.hidden);
        for child in children.iter() {
            let Ok((material, shaded)) = layers.get(child) else {
                continue;
            };
            let original = match shaded {
                Some(from) if Some(from.1) == wanted => continue,
                Some(from) => from.0.clone(),
                None if wanted.is_none() => continue,
                None => material.0.clone(),
            };
            let Some(hidden) = wanted else {
                commands
                    .entity(child)
                    .try_insert(MeshMaterial3d(original))
                    .remove::<ShadedFrom>();
                continue;
            };
            let key = (original.id(), hidden);
            let twin = match twins.0.get(&key) {
                Some(twin) => twin.clone(),
                None => {
                    let Some(mut copy) = materials.get(&original).cloned() else {
                        continue;
                    };
                    copy.base.base_color = if hidden {
                        Color::srgb(0.32, 0.32, 0.45)
                    } else {
                        Color::srgb(0.55, 0.68, 0.55)
                    };
                    let twin = materials.add(copy);
                    twins.0.insert(key, twin.clone());
                    twin
                }
            };
            commands
                .entity(child)
                .try_insert((MeshMaterial3d(twin), ShadedFrom(original, hidden)));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn grass_hides_until_you_attack_and_hiding_hides_anywhere() {
        assert_eq!(concealment(false, 0.6, false, false), Some(Concealed { hidden: false }));
        assert_eq!(concealment(false, 0.6, true, false), None, "just attacked");
        assert_eq!(concealment(false, 0.1, false, false), None, "the grass is too thin");
        assert_eq!(concealment(false, 0.6, false, true), None, "no grass indoors");
        assert_eq!(concealment(true, 0.0, true, true), Some(Concealed { hidden: true }));
    }

    /// Another player who reports hiding is hidden here too, until they strike.
    #[test]
    fn a_party_member_who_hides_is_hidden_here() {
        let mut app = App::new();
        app.add_plugins(MinimalPlugins)
            .init_resource::<Indoors>()
            .add_systems(Update, update_concealment);
        let member = RemotePlayer {
            peer: 1,
            levels: None,
            hidden: true,
        };
        let member = app.world_mut().spawn((member, SimPosition::at(Vec2::ZERO))).id();
        let mut seen_as = |change: &dyn Fn(&mut EntityWorldMut)| {
            change(&mut app.world_mut().entity_mut(member));
            app.update();
            app.world().get::<Concealed>(member).copied()
        };
        let hidden = Some(Concealed { hidden: true });
        assert_eq!(seen_as(&|_| ()), hidden);
        // They strike: their last report still says hiding, but they're seen.
        assert_eq!(seen_as(&|m| _ = m.insert(Revealed(REVEAL_SECS))), None);
        // They hide again soon after, and it's news.
        let later = REVEAL_SECS - REPORT_LAG_SECS;
        assert_eq!(seen_as(&|m| _ = m.insert(Revealed(later))), hidden);
        assert_eq!(seen_as(&|m| m.get_mut::<RemotePlayer>().unwrap().hidden = false), None);
    }
}
