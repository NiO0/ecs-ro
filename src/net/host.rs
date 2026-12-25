//! Hosting: this game runs the world, and guests connect straight to it (see `net`). At the
//! start of each frame the host takes new connections, reads what guests sent, and tells
//! everyone what changed in the last frame. Positions go out about 20 times a second.
//!
//! What guests send is checked before it counts (see `vet`), and their combat numbers are worked
//! out here ([`host_fighters`]).

use std::io;
use std::net::TcpListener;

use bevy::{platform::collections::HashSet, prelude::*};

use super::protocol::{
    ItemDrop, Loadout, MAX_PARTY, MemberInfo, MobSpawn, MobState, MobTell, PeerId, PlayerState, ToGuest, ToHost, Unit,
    VERSION,
};
use super::transport::Link;
use super::{
    NetId, NetIds, Party, PartyMember, Puppet, RemotePlayer, ReportQuery, SwingCount, anim_sync, facing_code,
    player_state, show_player_state, spawn_remote_player, velocity, vet, weapon_equipment, weapon_path,
};
use crate::combat::{Combatant, DamageDealt, Dead, DisplayName, Health, Stats, Swing};
use crate::equipment::Equipment;
use crate::level::{CurrentLevel, GoToLevel, level_paths, walk_grid::WalkGrid};
use crate::looks::{Hairstyle, Wardrobe, Wears};
use crate::loot::{GroundItem, ItemDef, PopArc};
use crate::message_log::LogMessage;
use crate::mobs::ai::{Exposed, Telegraph};
use crate::mobs::{Dying, Mob, SpecialKind};
use crate::movement::{Facing, SimPosition};
use crate::player::{Player, fighter};
use crate::progression::tables::Job;
use crate::progression::{ExpEarned, LeveledUp, Progress};
use crate::skills::buffs::Buffs;
use crate::skills::{PendingHits, SkillHit, SkillUsed, Skills, StealFailed, Stole};
use crate::sprite3d::{BlobShadowAssets, SpriteAnimation};

pub struct HostPlugin;

impl Plugin for HostPlugin {
    fn build(&self, app: &mut App) {
        app.add_message::<GuestSaid>().add_systems(
            PreUpdate,
            (host_accept, host_poll, host_handle, host_fighters, host_send)
                .chain()
                .run_if(resource_exists::<HostSession>),
        );
    }
}

/// Position updates per second.
const SEND_RATE: f32 = 20.0;
/// A new connection that doesn't say hello within this many seconds is dropped.
const HELLO_TIMEOUT: f32 = 5.0;
/// How near (cells) a guest must be to the item it asks for.
const PICKUP_SLACK: f32 = 3.0;
/// Longest name shown for a member.
const MAX_NAME: usize = 24;

/// An open world: the listening socket and everyone connected to it.
#[derive(Resource)]
pub struct HostSession {
    listener: TcpListener,
    pub port: u16,
    /// New connections that haven't said hello yet, with how long they've waited.
    lobby: Vec<(Link, f32)>,
    guests: Vec<Guest>,
    /// Countdown to the next position update.
    send_in: f32,
}

struct Guest {
    info: MemberInfo,
    link: Link,
    /// Their character in this world.
    entity: Entity,
    /// Their last report, passed on to everyone.
    state: Option<PlayerState>,
    skills: Skills,
    buffs: Buffs,
}

impl HostSession {
    /// Opens this world on `port`, on every network this PC is on.
    pub fn start(port: u16) -> io::Result<Self> {
        let listener = TcpListener::bind(("0.0.0.0", port))?;
        listener.set_nonblocking(true)?;
        Ok(Self {
            listener,
            port,
            lobby: Vec::new(),
            guests: Vec::new(),
            send_in: 0.0,
        })
    }

    fn broadcast(&mut self, message: &ToGuest) {
        for guest in &mut self.guests {
            guest.link.send(message);
        }
    }
}

/// A message from a guest.
#[derive(Message, Clone, Debug)]
struct GuestSaid {
    peer: PeerId,
    message: ToHost,
}

/// A monster as the host reports it.
type MobView<'a> = (
    &'a NetId,
    &'a Mob,
    &'a SimPosition,
    &'a Facing,
    &'a Health,
    &'a SpriteAnimation,
    Option<&'a SwingCount>,
    (Option<&'a Telegraph>, Option<&'a Exposed>),
);

fn mob_state((id, _, pos, facing, health, anim, swings, (tell, exposed)): MobView, step: f32) -> MobState {
    let tell = match tell {
        Some(t) => MobTell::Windup {
            leap: t.kind == SpecialKind::Leap,
            to: t.to.to_array(),
            total: t.total,
            remaining: t.remaining,
        },
        None if exposed.is_some() => MobTell::Exposed,
        None => MobTell::None,
    };
    MobState {
        id: id.0,
        pos: pos.current.to_array(),
        vel: velocity(pos, step),
        facing: facing_code(facing.0),
        anim: anim_sync(anim, swings),
        hp: health.current,
        tell,
    }
}

fn mob_spawn(mob: MobView, step: f32) -> Option<MobSpawn> {
    Some(MobSpawn {
        def: mob.1.def.path()?.to_string(),
        max_hp: mob.4.max,
        state: mob_state(mob, step),
    })
}

fn item_drop(id: NetId, item: &GroundItem, transform: &Transform, arc: Option<&PopArc>) -> Option<ItemDrop> {
    let here = transform.translation;
    Some(ItemDrop {
        id: id.0,
        item: item.item.path()?.to_string(),
        qty: item.qty,
        from: arc.map_or(here, |a| a.from).to_array(),
        to: arc.map_or(here, |a| a.to).to_array(),
        expires_in: item.expires_in,
    })
}

/// A member's name as shown to everyone: trimmed and not too long.
fn clean_name(name: &str, peer: PeerId) -> String {
    let name: String = name.trim().chars().filter(|c| !c.is_control()).take(MAX_NAME).collect();
    if name.is_empty() { format!("Guest {peer}") } else { name }
}

/// Takes new connections. Someone saying hello gets a member number, a character in this world
/// and everything they need to see it: who's here, the level, every monster and item.
#[allow(clippy::too_many_arguments, clippy::type_complexity)]
fn host_accept(
    mut commands: Commands,
    (time, fixed): (Res<Time>, Res<Time<Fixed>>),
    mut session: ResMut<HostSession>,
    mut party: ResMut<Party>,
    current: Res<CurrentLevel>,
    me: Single<(&DisplayName, &Stats, &Hairstyle, &Equipment, &Progress), With<Player>>,
    mobs: Query<MobView, Without<Dying>>,
    items: Query<(&NetId, &GroundItem, &Transform, Option<&PopArc>)>,
    (asset_server, wardrobe): (Res<AssetServer>, Res<Wardrobe>),
    (mut meshes, shadow): (ResMut<Assets<Mesh>>, Res<BlobShadowAssets>),
    mut log: MessageWriter<LogMessage>,
) {
    let session = &mut *session;
    loop {
        match session.listener.accept() {
            Ok((stream, address)) => match Link::new(stream) {
                Ok(link) => {
                    info!("{address} is connecting");
                    session.lobby.push((link, 0.0));
                }
                Err(e) => warn!("Cannot use the connection from {address}: {e}"),
            },
            Err(e) if e.kind() == io::ErrorKind::WouldBlock => break,
            Err(e) => {
                warn!("Taking connections failed: {e}");
                break;
            }
        }
    }

    let step = fixed.timestep().as_secs_f32();
    for (mut link, mut waited) in std::mem::take(&mut session.lobby) {
        waited += time.delta_secs();
        let hello = link.receive::<ToHost>().into_iter().find_map(|message| match message {
            ToHost::Hello {
                version,
                name,
                hair,
                stats,
                weapon,
                job,
            } => Some((version, name, hair, stats, weapon, job)),
            _ => None,
        });
        let Some((version, name, hair, stats, weapon, job)) = hello else {
            if !link.is_closed() && waited < HELLO_TIMEOUT {
                session.lobby.push((link, waited));
            }
            continue;
        };
        let refusal = if version != VERSION {
            Some(format!(
                "the host has a different version of the game (protocol {VERSION}, yours is {version})"
            ))
        } else if session.guests.len() + 1 >= MAX_PARTY {
            Some(format!("the party is full ({MAX_PARTY} players)"))
        } else {
            None
        };
        if let Some(reason) = refusal {
            info!("Refused {name} ({}): {reason}", link.peer_address());
            link.send(&ToGuest::Refused { reason });
            link.flush();
            continue;
        }

        let peer = (1..MAX_PARTY as PeerId)
            .find(|p| !session.guests.iter().any(|g| g.info.peer == *p))
            .expect("a free member number");
        let info = MemberInfo {
            peer,
            name: clean_name(&name, peer),
            hair: vet::hair(hair),
            stats: stats.within_limits(),
            weapon: vet::weapon(weapon),
            job,
        };
        let clothes = (&*asset_server, &*wardrobe);
        let entity = spawn_remote_player(&mut commands, clothes, &mut meshes, &shadow, &info);

        // Tell the others, then welcome the newcomer with everyone and everything in the world.
        session.broadcast(&ToGuest::Joined(info.clone()));
        let (my_name, my_stats, my_hair, my_gear, my_progress) = *me;
        let host = MemberInfo {
            peer: 0,
            name: my_name.0.clone(),
            hair: my_hair.0,
            stats: *my_stats,
            weapon: weapon_path(my_gear),
            job: my_progress.job,
        };
        let members = std::iter::once(host)
            .chain(session.guests.iter().map(|g| g.info.clone()))
            .collect();
        link.send(&ToGuest::Welcome {
            you: peer,
            level: current.path().unwrap_or_default(),
            members,
        });
        for mob in &mobs {
            if let Some(spawn) = mob_spawn(mob, step) {
                link.send(&ToGuest::MobSpawned(spawn));
            }
        }
        for (id, item, transform, arc) in &items {
            if let Some(drop) = item_drop(*id, item, transform, arc) {
                link.send(&ToGuest::ItemDropped(drop));
            }
        }

        info!("{} joined from {} as member {peer}", info.name, link.peer_address());
        log.write(LogMessage::party(format!("{} joined your world.", info.name)));
        party.others.push(PartyMember {
            info: info.clone(),
            entity,
        });
        session.guests.push(Guest {
            info,
            link,
            entity,
            state: None,
            skills: Skills::default(),
            buffs: Buffs::default(),
        });
    }
}

/// Reads what the guests sent; a guest whose connection closed leaves the party.
fn host_poll(
    mut commands: Commands,
    mut session: ResMut<HostSession>,
    mut party: ResMut<Party>,
    mut said: MessageWriter<GuestSaid>,
    mut log: MessageWriter<LogMessage>,
) {
    let session = &mut *session;
    for guest in &mut session.guests {
        for message in guest.link.receive::<ToHost>() {
            said.write(GuestSaid {
                peer: guest.info.peer,
                message,
            });
        }
    }
    let (gone, staying): (Vec<Guest>, Vec<Guest>) = std::mem::take(&mut session.guests)
        .into_iter()
        .partition(|g| g.link.is_closed());
    session.guests = staying;
    for guest in gone {
        info!("{} left", guest.info.name);
        log.write(LogMessage::party(format!("{} left your world.", guest.info.name)));
        commands.entity(guest.entity).try_despawn();
        party.remove(guest.info.peer);
        session.broadcast(&ToGuest::Left(guest.info.peer));
    }
}

/// Acts on the guests' messages: their reports move their characters here, their hits land
/// here, and their pickups and warps happen here. Whatever breaks the rules is left out (see
/// `vet`).
#[allow(clippy::too_many_arguments, clippy::type_complexity)]
fn host_handle(
    mut commands: Commands,
    mut said: MessageReader<GuestSaid>,
    mut session: ResMut<HostSession>,
    ids: Res<NetIds>,
    (current, grid): (Res<CurrentLevel>, Option<Res<WalkGrid>>),
    (mut go, mut leveled): (MessageWriter<GoToLevel>, MessageWriter<LeveledUp>),
    (mut pending, mut casts): (ResMut<PendingHits>, MessageWriter<SkillUsed>),
    mut members: Query<(
        &SimPosition,
        &mut Puppet,
        &mut SpriteAnimation,
        &mut Facing,
        &mut Health,
        &mut RemotePlayer,
        &Combatant,
        &mut Equipment,
        Has<Dead>,
    )>,
    asset_server: Res<AssetServer>,
    mut classes: Query<&mut Wears, With<RemotePlayer>>,
    targets: Query<&SimPosition, (With<Mob>, Without<Dying>)>,
    items: Query<(&GroundItem, &Transform), Without<PopArc>>,
) {
    let mut taken: HashSet<Entity> = HashSet::default();
    let mut gear_news = Vec::new();
    for GuestSaid { peer, message } in said.read() {
        let Some(guest) = session.guests.iter_mut().find(|g| g.info.peer == *peer) else {
            continue;
        };
        // Where they stand, their reach, and whether they're down.
        let Ok((from, reach, down)) = members
            .get(guest.entity)
            .map(|(pos, .., fighter, _, dead)| (pos.current, fighter.range, dead))
        else {
            continue;
        };
        let from = guest.state.map_or(from, |s| Vec2::from(s.pos));
        match message {
            ToHost::State(report) => {
                let Some(state) = vet::state(report, guest.state.as_ref(), grid.as_deref()) else {
                    continue;
                };
                guest.state = Some(state);
                if let Ok((_, mut puppet, mut anim, mut facing, mut health, mut remote, _, _, dead)) =
                    members.get_mut(guest.entity)
                    && let Some(up) = show_player_state(
                        &mut commands,
                        guest.entity,
                        &state,
                        (&mut *puppet, &mut *anim, &mut *facing, &mut *health, dead),
                        &mut remote,
                    )
                {
                    leveled.write(up);
                }
            }
            ToHost::Gear(Loadout {
                stats,
                skills,
                buffs,
                weapon,
                job,
            }) => {
                // Their hits are rolled here, with their latest numbers (see `host_fighters`);
                // everyone sees the weapon in their hand, and their class.
                guest.info.stats = stats.within_limits();
                guest.skills = Skills::of_class(skills.iter().copied(), *job);
                guest.buffs = vet::buffs(buffs, &guest.skills);
                let weapon = vet::weapon(weapon.clone());
                let class_changed = guest.info.job != *job;
                if !class_changed && guest.info.weapon == weapon {
                    continue;
                }
                guest.info.job = *job;
                guest.info.weapon = weapon.clone();
                if let Ok((.., mut gear, _)) = members.get_mut(guest.entity) {
                    gear.set_if_neq(weapon_equipment(&asset_server, &weapon));
                }
                if let Ok(mut wears) = classes.get_mut(guest.entity) {
                    wears.set_if_neq(Wears(*job));
                }
                gear_news.push(ToGuest::Gear {
                    peer: guest.info.peer,
                    weapon,
                    job: *job,
                });
            }
            ToHost::Hit { mob } => {
                // The swing lands here as if their character had swung in this world, so the
                // usual rules apply: the roll, the monster fighting back, the kill and drops.
                if !down
                    && let Some(target) = ids.entity(*mob)
                    && let Ok(there) = targets.get(target)
                    && vet::in_reach(from, there.current, reach)
                {
                    commands
                        .entity(guest.entity)
                        .try_insert(Swing { target, until_hit: 0.0 });
                }
            }
            ToHost::Cast { skill, level, mob, at } => {
                let (skill, at) = (*skill, Vec2::from(*at));
                // A target that's already falling still gets the effect; its strikes do nothing.
                let target = mob.and_then(|id| ids.entity(id));
                let aim = target.and_then(|t| targets.get(t).ok()).map_or(at, |p| p.current);
                let range = skill.range(reach);
                let level = vet::skill_level(&guest.skills, skill, *level)
                    .filter(|_| !down && vet::in_reach(from, at, range) && vet::in_reach(from, aim, range));
                let Some(level) = level else {
                    warn!(
                        "Left out {}'s {}: it breaks the rules",
                        guest.info.name,
                        skill.def().name
                    );
                    continue;
                };
                casts.write(SkillUsed {
                    caster: guest.entity,
                    skill,
                    level,
                    target,
                    at,
                });
                // Its strikes are timed and rolled here, like the host's own (see `skills::cast`).
                let hit = SkillHit {
                    caster: guest.entity,
                    skill,
                    level,
                    target,
                    at,
                };
                pending.send(hit, at.distance(from));
            }
            ToHost::Pickup { item } => {
                if let Some(entity) = ids.entity(*item)
                    && let Ok((ground, transform)) = items.get(entity)
                    && from.distance(transform.translation.xz()) <= PICKUP_SLACK
                    && let Some(path) = ground.item.path()
                    && taken.insert(entity)
                {
                    guest.link.send(&ToGuest::ItemGranted {
                        item: path.to_string(),
                        qty: ground.qty,
                    });
                    commands.entity(entity).try_despawn();
                }
            }
            ToHost::Travel { level, spawn } => {
                if !current.switching() && vet::level(level, &level_paths()) {
                    info!("{} leads the party to {level}", guest.info.name);
                    go.write(GoToLevel {
                        path: level.clone(),
                        spawn: spawn.map(IVec2::from),
                    });
                }
            }
            ToHost::Hello { .. } => {}
        }
    }
    for news in gear_news {
        session.broadcast(&news);
    }
}

/// Works out the guests' combat numbers from what they fight with, the same way their own games do
/// (a weapon counts once its item has loaded here, and if their class can use it).
fn host_fighters(
    session: Res<HostSession>,
    items: Res<Assets<ItemDef>>,
    mut members: Query<(&Equipment, &mut Combatant), With<RemotePlayer>>,
) {
    for guest in &session.guests {
        if let Ok((gear, mut numbers)) = members.get_mut(guest.entity) {
            let weapon = gear.weapon(&items).filter(|w| guest.info.job.can_use(w.kind));
            numbers.set_if_neq(fighter(&guest.info.stats, &guest.skills, &guest.buffs, weapon));
        }
    }
}

/// Tells the guests what changed this frame, and where everyone is about 20 times a second.
#[allow(clippy::too_many_arguments, clippy::type_complexity)]
fn host_send(
    (time, fixed): (Res<Time>, Res<Time<Fixed>>),
    mut session: ResMut<HostSession>,
    mut ids: ResMut<NetIds>,
    (mut travel, mut damage, mut earned): (
        MessageReader<GoToLevel>,
        MessageReader<DamageDealt>,
        MessageReader<ExpEarned>,
    ),
    (mut casts, mut stolen, mut missed): (
        MessageReader<SkillUsed>,
        MessageReader<Stole>,
        MessageReader<StealFailed>,
    ),
    new_mobs: Query<MobView, (Added<NetId>, Without<Dying>)>,
    new_items: Query<(&NetId, &GroundItem, &Transform, Option<&PopArc>), Added<NetId>>,
    died: Query<&NetId, (With<Mob>, Added<Dying>)>,
    mobs: Query<MobView, Without<Dying>>,
    me: Single<ReportQuery, With<Player>>,
    units: Query<(Option<&NetId>, Option<&RemotePlayer>, Has<Player>)>,
    my_gear: Query<(Ref<Equipment>, &Progress), With<Player>>,
    mut sent_job: Local<Option<Job>>,
) {
    let session = &mut *session;
    // The host took another weapon in hand, or changed class.
    for (gear, progress) in &my_gear {
        if gear.is_changed() || *sent_job != Some(progress.job) {
            *sent_job = Some(progress.job);
            session.broadcast(&ToGuest::Gear {
                peer: 0,
                weapon: weapon_path(&gear),
                job: progress.job,
            });
        }
    }
    // Guests' shares of the kills go to their games.
    for exp in earned.read() {
        if let Some(guest) = session.guests.iter_mut().find(|g| g.entity == exp.player) {
            guest.link.send(&ToGuest::Exp {
                base: exp.base,
                job: exp.job,
            });
        }
    }
    for request in travel.read() {
        session.broadcast(&ToGuest::Level {
            path: request.path.clone(),
            spawn: request.spawn.map(|c| c.to_array()),
        });
    }
    let step = fixed.timestep().as_secs_f32();
    for mob in &new_mobs {
        if let Some(spawn) = mob_spawn(mob, step) {
            session.broadcast(&ToGuest::MobSpawned(spawn));
        }
    }
    for (id, item, transform, arc) in &new_items {
        if let Some(drop) = item_drop(*id, item, transform, arc) {
            session.broadcast(&ToGuest::ItemDropped(drop));
        }
    }
    for id in &died {
        session.broadcast(&ToGuest::MobDied(id.0));
    }
    for id in std::mem::take(&mut ids.gone) {
        session.broadcast(&ToGuest::Gone(id));
    }
    let unit = |entity: Entity| match units.get(entity) {
        Ok((Some(id), ..)) => Some(Unit::Mob(id.0)),
        Ok((_, Some(remote), _)) => Some(Unit::Player(remote.peer)),
        Ok((_, _, true)) => Some(Unit::Player(0)),
        _ => None,
    };
    for hit in damage.read() {
        if let (Some(attacker), Some(target)) = (unit(hit.attacker), unit(hit.target)) {
            session.broadcast(&ToGuest::Damage {
                attacker,
                target,
                outcome: hit.outcome,
                skill: hit.skill,
                edge: hit.edge,
            });
        }
    }
    // Skills show on every screen but the caster's own (it showed them already).
    for cast in casts.read() {
        let Some(caster) = unit(cast.caster) else {
            continue;
        };
        let message = ToGuest::Cast {
            caster,
            skill: cast.skill,
            level: cast.level,
            mob: cast
                .target
                .and_then(|t| units.get(t).ok())
                .and_then(|(id, ..)| id)
                .map(|id| id.0),
            at: cast.at.to_array(),
        };
        for guest in &mut session.guests {
            if caster != Unit::Player(guest.info.peer) {
                guest.link.send(&message);
            }
        }
    }
    // What a guest stole goes into their bag; if it came to nothing, they hear why.
    for miss in missed.read() {
        if let Some(guest) = session.guests.iter_mut().find(|g| g.entity == miss.thief) {
            guest.link.send(&ToGuest::Notice {
                text: miss.text.clone(),
            });
        }
    }
    for theft in stolen.read() {
        if let Some(guest) = session.guests.iter_mut().find(|g| g.entity == theft.thief)
            && let Some(path) = theft.item.path()
        {
            guest.link.send(&ToGuest::ItemGranted {
                item: path.to_string(),
                qty: 1,
            });
        }
    }

    session.send_in -= time.delta_secs();
    if session.send_in <= 0.0 {
        session.send_in = 1.0 / SEND_RATE;
        let mut players = vec![(0, player_state(*me, step))];
        players.extend(session.guests.iter().filter_map(|g| Some((g.info.peer, g.state?))));
        session.broadcast(&ToGuest::Players(players));
        session.broadcast(&ToGuest::Mobs(mobs.iter().map(|m| mob_state(m, step)).collect()));
    }
    for guest in &mut session.guests {
        guest.link.flush();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_are_tidied() {
        assert_eq!(clean_name("  Poring Slayer \n", 2), "Poring Slayer");
        assert_eq!(clean_name("", 3), "Guest 3");
        assert_eq!(clean_name("a\u{7}b", 1), "ab");
        assert_eq!(clean_name(&"x".repeat(40), 1).len(), MAX_NAME);
    }
}
