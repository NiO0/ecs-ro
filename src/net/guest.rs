//! Joining someone's world (see `net`). This game connects to the host and shows the host's
//! monsters and items as puppets. It moves only its own character, which it reports to the host
//! about 20 times a second. Its swings and pickups are asked of the host.

use std::io;
use std::net::{SocketAddr, TcpStream, ToSocketAddrs};
use std::thread::JoinHandle;
use std::time::Duration;

use bevy::{asset::LoadState, prelude::*};

use super::protocol::{DEFAULT_PORT, ItemDrop, MobSpawn, MobTell, ToGuest, ToHost, Unit, VERSION};
use super::transport::Link;
use super::{
    NetId, NetIds, NetRole, Party, PartyMember, Puppet, RemotePlayer, ReportQuery, SessionEnded, facing_from, hair_of,
    player_state, show_player_state, spawn_remote_player, weapon_equipment, weapon_path,
};
use crate::combat::{Combatant, DamageDealt, Dead, DisplayName, Health, HitOutcome, Stats, Swing, SwingLanded, fall};
use crate::equipment::{BaseLook, Equipment};
use crate::level::{CurrentLevel, GoToLevel, HostChoosesLevel, LevelScoped, walk_grid::WalkGrid};
use crate::loot::{GroundItem, GroundItemSpawner, Inventory, ItemDef, PickupRequest};
use crate::message_log::LogMessage;
use crate::mobs::ai::{Brain, Exposed, Telegraph};
use crate::mobs::{Dying, Mob, MobDef, SpecialKind, kill, spawn_mob};
use crate::movement::{Facing, SimPosition};
use crate::player::{Player, class_body, class_look};
use crate::progression::tables::Job;
use crate::progression::{ExpEarned, LeveledUp, Progress};
use crate::rng::GameRng;
use crate::skills::{SkillHit, SkillUsed};
use crate::sprite3d::{BlobShadowAssets, SpriteAnimation, SpriteLayer};

pub struct GuestPlugin;

impl Plugin for GuestPlugin {
    fn build(&self, app: &mut App) {
        app.add_message::<HostSaid>().add_systems(
            PreUpdate,
            (
                finish_connecting.run_if(resource_exists::<Connecting>),
                (guest_poll, guest_session, guest_world, guest_send)
                    .chain()
                    .run_if(resource_exists::<GuestSession>),
            )
                .chain(),
        );
    }
}

/// How long to wait for the host to answer.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
/// Reports per second.
const SEND_RATE: f32 = 20.0;
/// Seconds between requests to take the party through a warp (while standing on one).
const TRAVEL_WAIT: f32 = 1.0;

/// Reaching the host, in the background: looking up a name and waiting for an answer can take
/// seconds, and the game keeps running meanwhile.
#[derive(Resource)]
pub struct Connecting {
    pub address: String,
    task: Option<JoinHandle<io::Result<TcpStream>>>,
}

impl Connecting {
    pub fn start(address: &str) -> Self {
        let address = with_port(address.trim());
        let target = address.clone();
        let task = std::thread::spawn(move || {
            let mut last = io::Error::new(io::ErrorKind::NotFound, "no such address");
            for addr in target.to_socket_addrs()? {
                match TcpStream::connect_timeout(&addr, CONNECT_TIMEOUT) {
                    Ok(stream) => return Ok(stream),
                    Err(e) => last = e,
                }
            }
            Err(last)
        });
        Self {
            address,
            task: Some(task),
        }
    }
}

/// `address` with the default port added if it has none.
fn with_port(address: &str) -> String {
    let has_port = address.parse::<SocketAddr>().is_ok()
        || address
            .rsplit_once(':')
            .is_some_and(|(_, port)| port.parse::<u16>().is_ok());
    if has_port {
        address.to_string()
    } else {
        format!("{address}:{DEFAULT_PORT}")
    }
}

/// The connection to the host.
#[derive(Resource)]
pub struct GuestSession {
    link: Link,
    pub address: String,
    /// The host has let us in (until then this game still runs its own world).
    pub welcomed: bool,
    /// The welcome came this frame: requests made before it (like the start-up level) are dropped.
    just_welcomed: bool,
    /// The end has been reported (so it's only reported once).
    ended: bool,
    /// Countdown to the next report.
    send_in: f32,
    /// Countdown before another travel request may go out.
    travel_wait: f32,
    /// Monsters and items whose definitions are still loading.
    waiting_mobs: Vec<(Handle<MobDef>, MobSpawn)>,
    waiting_items: Vec<(Handle<ItemDef>, ItemDrop)>,
}

/// A message from the host.
#[derive(Message, Clone, Debug)]
struct HostSaid(ToGuest);

/// The connection is up (or failed): say hello to the host.
fn finish_connecting(
    mut commands: Commands,
    mut connecting: ResMut<Connecting>,
    me: Single<(&DisplayName, &Stats, &Children, &Equipment, &Progress), With<Player>>,
    layers: Query<&SpriteLayer>,
    mut ended: MessageWriter<SessionEnded>,
) {
    if !connecting.task.as_ref().is_some_and(|task| task.is_finished()) {
        return;
    }
    let Some(task) = connecting.task.take() else {
        return;
    };
    commands.remove_resource::<Connecting>();
    let result = task
        .join()
        .unwrap_or_else(|_| Err(io::Error::other("the connection attempt crashed")));
    match result.and_then(Link::new) {
        Ok(mut link) => {
            info!("Connected to {}", connecting.address);
            let (name, stats, children, gear, progress) = *me;
            link.send(&ToHost::Hello {
                version: VERSION,
                name: name.0.clone(),
                hair: hair_of(children, &layers),
                stats: *stats,
                weapon: weapon_path(gear),
                job: progress.job,
            });
            link.flush();
            commands.insert_resource(GuestSession {
                link,
                address: connecting.address.clone(),
                welcomed: false,
                just_welcomed: false,
                ended: false,
                send_in: 0.0,
                travel_wait: 0.0,
                waiting_mobs: Vec::new(),
                waiting_items: Vec::new(),
            });
        }
        Err(e) => {
            ended.write(SessionEnded(format!("Cannot reach {}: {e}", connecting.address)));
        }
    }
}

/// Reads what the host sent. A closed connection ends the session.
fn guest_poll(
    mut session: ResMut<GuestSession>,
    mut said: MessageWriter<HostSaid>,
    mut ended: MessageWriter<SessionEnded>,
) {
    for message in session.link.receive::<ToGuest>() {
        said.write(HostSaid(message));
    }
    if session.link.is_closed() && !session.ended {
        session.ended = true;
        ended.write(SessionEnded(
            if session.welcomed {
                "The host closed their world."
            } else {
                "The host didn't answer."
            }
            .into(),
        ));
    }
}

/// The session itself: getting in, members coming and going and moving, and level changes.
#[allow(clippy::too_many_arguments, clippy::type_complexity)]
fn guest_session(
    mut commands: Commands,
    mut said: MessageReader<HostSaid>,
    mut session: ResMut<GuestSession>,
    mut role: ResMut<NetRole>,
    mut party: ResMut<Party>,
    (mut current, mut host_chooses): (ResMut<CurrentLevel>, ResMut<HostChoosesLevel>),
    world_things: Query<Entity, Or<(With<Mob>, With<GroundItem>)>>,
    mut members: Query<(
        &mut Puppet,
        &mut SpriteAnimation,
        &mut Facing,
        &mut Health,
        &mut RemotePlayer,
        Has<Dead>,
    )>,
    mut equipment: Query<(&mut Equipment, &mut BaseLook), (With<RemotePlayer>, Without<Player>)>,
    (asset_server, mut meshes, shadow): (Res<AssetServer>, ResMut<Assets<Mesh>>, Res<BlobShadowAssets>),
    (mut ended, mut leveled): (MessageWriter<SessionEnded>, MessageWriter<LeveledUp>),
    mut log: MessageWriter<LogMessage>,
) {
    for HostSaid(message) in said.read() {
        match message {
            ToGuest::Welcome {
                you,
                level,
                members: list,
            } => {
                info!("Welcomed as member {you}: loading {level}");
                // This game's own monsters and items make way for the host's.
                for entity in &world_things {
                    commands.entity(entity).try_despawn();
                }
                session.welcomed = true;
                session.just_welcomed = true;
                *role = NetRole::Guest;
                party.me = *you;
                host_chooses.0 = true;
                if !level.is_empty() {
                    current.request(&asset_server, level, None);
                }
                for info in list.iter().filter(|m| m.peer != *you) {
                    let entity = spawn_remote_player(&mut commands, &asset_server, &mut meshes, &shadow, info);
                    party.others.push(PartyMember {
                        info: info.clone(),
                        entity,
                    });
                }
                let host = list
                    .iter()
                    .find(|m| m.peer == 0)
                    .map_or("the host", |m| m.name.as_str());
                log.write(LogMessage::party(format!("You joined {host}'s world.")));
            }
            ToGuest::Refused { reason } => {
                session.ended = true;
                ended.write(SessionEnded(format!("Could not join: {reason}.")));
            }
            ToGuest::Joined(info) => {
                let entity = spawn_remote_player(&mut commands, &asset_server, &mut meshes, &shadow, info);
                party.others.push(PartyMember {
                    info: info.clone(),
                    entity,
                });
                log.write(LogMessage::party(format!("{} joined.", info.name)));
            }
            ToGuest::Gear { peer, weapon, job } => {
                if let Some(entity) = party.entity(*peer)
                    && let Ok((mut gear, mut look)) = equipment.get_mut(entity)
                {
                    gear.set_if_neq(weapon_equipment(&asset_server, weapon));
                    if look
                        .0
                        .body
                        .path()
                        .and_then(|p| p.path().to_str().map(String::from))
                        .as_deref()
                        != Some(class_body(*job))
                    {
                        *look = class_look(&asset_server, *job);
                    }
                }
            }
            ToGuest::Left(peer) => {
                if let Some(member) = party.remove(*peer) {
                    commands.entity(member.entity).try_despawn();
                    log.write(LogMessage::party(format!("{} left.", member.info.name)));
                }
            }
            ToGuest::Players(states) => {
                for (peer, state) in states {
                    if let Some(entity) = party.entity(*peer)
                        && let Ok((mut puppet, mut anim, mut facing, mut health, mut remote, dead)) =
                            members.get_mut(entity)
                        && let Some(up) = show_player_state(
                            &mut commands,
                            entity,
                            state,
                            (&mut *puppet, &mut *anim, &mut *facing, &mut *health, dead),
                            &mut remote,
                        )
                    {
                        leveled.write(up);
                    }
                }
            }
            ToGuest::Level { path, spawn } => {
                info!("The party moves to {path}");
                // The old level's monsters and items go now; the new ones arrive as the host
                // builds its level.
                for entity in &world_things {
                    commands.entity(entity).try_despawn();
                }
                session.waiting_mobs.clear();
                session.waiting_items.clear();
                current.request(&asset_server, path, spawn.map(IVec2::from));
            }
            _ => {}
        }
    }
}

/// The host's world: its monsters and ground items as puppets, the hits it rolled, and the
/// items it handed over.
#[allow(clippy::too_many_arguments, clippy::type_complexity)]
fn guest_world(
    mut commands: Commands,
    mut said: MessageReader<HostSaid>,
    mut session: ResMut<GuestSession>,
    (ids, party): (Res<NetIds>, Res<Party>),
    (asset_server, mob_defs, item_defs): (Res<AssetServer>, Res<Assets<MobDef>>, Res<Assets<ItemDef>>),
    (mut spawner, mut rng): (GroundItemSpawner, ResMut<GameRng>),
    mut puppets: Query<
        (&mut Puppet, &mut SpriteAnimation, &mut Facing, &mut Health, Has<Dying>),
        (With<Mob>, Without<Player>),
    >,
    me: Single<
        (
            Entity,
            &mut Health,
            &mut SpriteAnimation,
            &mut Inventory,
            &Stats,
            Has<Swing>,
            Has<Dead>,
        ),
        (With<Player>, Without<Mob>),
    >,
    (mut damage, mut earned, mut casts): (
        MessageWriter<DamageDealt>,
        MessageWriter<ExpEarned>,
        MessageWriter<SkillUsed>,
    ),
    mut log: MessageWriter<LogMessage>,
) {
    let session = &mut *session;
    let (me_entity, mut my_health, mut my_anim, mut inventory, stats, swinging, dead) = me.into_inner();
    let unit = |which: Unit| match which {
        Unit::Mob(id) => ids.entity(id),
        Unit::Player(peer) if peer == party.me => Some(me_entity),
        Unit::Player(peer) => party.entity(peer),
    };

    for HostSaid(message) in said.read() {
        match message {
            ToGuest::MobSpawned(spawn) => {
                if ids.entity(spawn.state.id).is_none() {
                    session
                        .waiting_mobs
                        .push((asset_server.load(&spawn.def), spawn.clone()));
                }
            }
            ToGuest::Mobs(states) => {
                for state in states {
                    if let Some(entity) = ids.entity(state.id)
                        && let Ok((mut puppet, mut anim, mut facing, mut health, dying)) = puppets.get_mut(entity)
                        && !dying
                    {
                        puppet.report(state.pos, state.vel, state.anim, &mut anim);
                        facing.0 = facing_from(state.facing);
                        health.current = state.hp;
                        show_tell(&mut commands, entity, state.tell);
                    } else if let Some((_, waiting)) =
                        session.waiting_mobs.iter_mut().find(|(_, w)| w.state.id == state.id)
                    {
                        waiting.state = *state;
                    }
                }
            }
            ToGuest::MobDied(id) => {
                session.waiting_mobs.retain(|(_, w)| w.state.id != *id);
                if let Some(entity) = ids.entity(*id)
                    && let Ok((_, mut anim, _, mut health, dying)) = puppets.get_mut(entity)
                    && !dying
                {
                    health.current = health.current.min(0);
                    kill(&mut commands, entity, &mut anim);
                }
            }
            ToGuest::Gone(id) => {
                session.waiting_mobs.retain(|(_, w)| w.state.id != *id);
                session.waiting_items.retain(|(_, w)| w.id != *id);
                // A dying monster finishes its fall first.
                let dying = ids.entity(*id).and_then(|e| puppets.get(e).ok()).is_some_and(|p| p.4);
                if let Some(entity) = ids.entity(*id)
                    && !dying
                {
                    commands.entity(entity).try_despawn();
                }
            }
            ToGuest::ItemDropped(drop) => {
                if ids.entity(drop.id).is_none() {
                    session
                        .waiting_items
                        .push((asset_server.load(&drop.item), drop.clone()));
                }
            }
            ToGuest::Cast {
                caster,
                skill,
                level,
                mob,
                at,
            } => {
                if let Some(caster) = unit(*caster)
                    && caster != me_entity
                {
                    casts.write(SkillUsed {
                        caster,
                        skill: *skill,
                        level: *level,
                        target: mob.and_then(|id| ids.entity(id)),
                        at: Vec2::from(*at),
                    });
                }
            }
            ToGuest::Damage {
                attacker,
                target,
                outcome,
                skill,
                edge,
            } => {
                let (Some(attacker_entity), Some(target_entity)) = (unit(*attacker), unit(*target)) else {
                    continue;
                };
                damage.write(DamageDealt {
                    attacker: attacker_entity,
                    target: target_entity,
                    outcome: *outcome,
                    skill: *skill,
                    edge: *edge,
                });
                // A hit on this game's character: its HP is kept here.
                if target_entity == me_entity && !dead {
                    my_health.current -= outcome.damage();
                    if my_health.current <= 0 {
                        info!("Fell to a hit from {attacker:?}");
                        fall(&mut commands, me_entity, &mut my_anim);
                    } else if *outcome != HitOutcome::Miss && !swinging {
                        my_anim.play("hurt");
                    }
                }
            }
            ToGuest::ItemGranted { item, qty } => {
                let handle: Handle<ItemDef> = asset_server.load(item);
                let name = item_defs.get(&handle).map_or("?", |def| def.name.as_str());
                let capacity = inventory.capacity(stats);
                match inventory.try_add(&handle, *qty, capacity, &item_defs) {
                    Ok(()) => log.write(LogMessage::loot(format!("You got {name} x {qty}"))),
                    Err(_) => log.write(LogMessage::warn(
                        "You cannot carry more items because you are overweight.",
                    )),
                };
            }
            ToGuest::Exp { base, job } => {
                earned.write(ExpEarned {
                    player: me_entity,
                    base: *base,
                    job: *job,
                });
            }
            _ => {}
        }
    }

    // Whatever finished loading appears now.
    for (handle, spawn) in std::mem::take(&mut session.waiting_mobs) {
        match mob_defs.get(&handle) {
            Some(def) => {
                let pos = Vec2::from(spawn.state.pos);
                let entity = spawn_mob(
                    &mut commands,
                    &mut spawner.meshes,
                    &spawner.shadow,
                    &mut rng,
                    handle.clone(),
                    def,
                    WalkGrid::cell_at(pos),
                    None,
                );
                let mut puppet = Puppet::default();
                let mut anim = SpriteAnimation::new("idle");
                puppet.report(spawn.state.pos, spawn.state.vel, spawn.state.anim, &mut anim);
                // The host's monster: no brain here, and it stays when this game rebuilds a level
                // (the host says when it goes).
                commands.entity(entity).remove::<(Brain, LevelScoped)>().insert((
                    NetId(spawn.state.id),
                    puppet,
                    anim,
                    SimPosition::at(pos),
                    Facing(facing_from(spawn.state.facing)),
                    Health {
                        current: spawn.state.hp,
                        max: spawn.max_hp,
                    },
                ));
            }
            None if matches!(asset_server.load_state(&handle), LoadState::Failed(_)) => {
                warn!("Cannot show the host's monster {}: it doesn't load here", spawn.def);
            }
            None => session.waiting_mobs.push((handle, spawn)),
        }
    }
    for (handle, drop) in std::mem::take(&mut session.waiting_items) {
        match item_defs.get(&handle) {
            Some(def) => {
                let entity = spawner.spawn(
                    &mut commands,
                    handle.clone(),
                    def,
                    drop.qty,
                    Vec3::from(drop.from),
                    Vec3::from(drop.to),
                    drop.expires_in,
                );
                commands.entity(entity).insert(NetId(drop.id));
            }
            None if matches!(asset_server.load_state(&handle), LoadState::Failed(_)) => {
                warn!("Cannot show the host's item {}: it doesn't load here", drop.item);
            }
            None => session.waiting_items.push((handle, drop)),
        }
    }
}

/// Reports this game's character to the host, and asks it for hits, pickups and warps.
#[allow(clippy::type_complexity)]
fn guest_send(
    (time, fixed): (Res<Time>, Res<Time<Fixed>>),
    mut session: ResMut<GuestSession>,
    (mut landed, mut pickups, mut travel): (
        MessageReader<SwingLanded>,
        MessageReader<PickupRequest>,
        MessageReader<GoToLevel>,
    ),
    (mut strikes, mut casts): (MessageReader<SkillHit>, MessageReader<SkillUsed>),
    numbers: Query<&NetId>,
    me: Single<ReportQuery, With<Player>>,
    my_entity: Single<Entity, With<Player>>,
    gear: Query<
        (
            &Stats,
            &Combatant,
            &Equipment,
            &Progress,
            Ref<Combatant>,
            Ref<Equipment>,
        ),
        With<Player>,
    >,
    mut sent_job: Local<Option<Job>>,
) {
    let session = &mut *session;
    let just_welcomed = std::mem::take(&mut session.just_welcomed);
    // The host rolls this character's hits with its numbers, and shows its weapon and class:
    // sent once in, and whenever they change.
    if let Ok((stats, fighter, equipment, progress, fighter_changed, equipment_changed)) = gear.single()
        && session.welcomed
        && (just_welcomed
            || fighter_changed.is_changed()
            || equipment_changed.is_changed()
            || *sent_job != Some(progress.job))
    {
        *sent_job = Some(progress.job);
        session.link.send(&ToHost::Gear {
            stats: *stats,
            fighter: *fighter,
            weapon: weapon_path(equipment),
            job: progress.job,
        });
    }
    if !session.welcomed || just_welcomed {
        // Nothing from before the welcome goes out later.
        landed.clear();
        pickups.clear();
        travel.clear();
        strikes.clear();
        casts.clear();
        session.link.flush();
        return;
    }
    // This character's skills: the host rolls their strikes and shows them to the others.
    let mob = |target: Option<Entity>| target.and_then(|t| numbers.get(t).ok()).map(|id| id.0);
    for hit in strikes.read().filter(|h| h.caster == *my_entity) {
        session.link.send(&ToHost::Strike {
            skill: hit.skill,
            level: hit.level,
            mob: mob(hit.target),
            at: hit.at.to_array(),
        });
    }
    for cast in casts.read().filter(|c| c.caster == *my_entity) {
        session.link.send(&ToHost::Cast {
            skill: cast.skill,
            level: cast.level,
            mob: mob(cast.target),
            at: cast.at.to_array(),
        });
    }
    for hit in landed.read() {
        if let Ok(id) = numbers.get(hit.target) {
            session.link.send(&ToHost::Hit { mob: id.0 });
        }
    }
    for request in pickups.read() {
        if let Ok(id) = numbers.get(request.item) {
            session.link.send(&ToHost::Pickup { item: id.0 });
        }
    }
    session.travel_wait -= time.delta_secs();
    for request in travel.read() {
        if session.travel_wait <= 0.0 {
            session.travel_wait = TRAVEL_WAIT;
            session.link.send(&ToHost::Travel {
                level: request.path.clone(),
                spawn: request.spawn.map(|c| c.to_array()),
            });
        }
    }
    session.send_in -= time.delta_secs();
    if session.send_in <= 0.0 {
        session.send_in = 1.0 / SEND_RATE;
        let step = fixed.timestep().as_secs_f32();
        session.link.send(&ToHost::State(player_state(*me, step)));
    }
    session.link.flush();
}

/// Shows a monster's special attack as the host reports it: the warning on the ground while it
/// winds up, the stars while it's exposed (see `mobs::tells`).
fn show_tell(commands: &mut Commands, entity: Entity, tell: MobTell) {
    let mut puppet = commands.entity(entity);
    match tell {
        MobTell::None => {
            puppet.remove::<(Telegraph, Exposed)>();
        }
        MobTell::Windup {
            leap,
            to,
            total,
            remaining,
        } => {
            let kind = if leap { SpecialKind::Leap } else { SpecialKind::Lunge };
            puppet.remove::<Exposed>().try_insert(Telegraph {
                kind,
                to: Vec2::from(to),
                total,
                remaining,
            });
        }
        MobTell::Exposed => {
            puppet.remove::<Telegraph>().try_insert(Exposed { bonus: 1.0 });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn addresses_get_the_default_port() {
        assert_eq!(with_port("192.168.1.20"), "192.168.1.20:7777");
        assert_eq!(with_port("192.168.1.20:9000"), "192.168.1.20:9000");
        assert_eq!(with_port("friend-pc"), "friend-pc:7777");
        assert_eq!(with_port("friend-pc:7000"), "friend-pc:7000");
        assert_eq!(with_port("[::1]:7777"), "[::1]:7777");
    }
}
