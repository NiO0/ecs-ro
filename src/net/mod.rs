//! Co-op multiplayer (PLAN.md §5.10, M11). One player hosts their world and up to seven friends
//! join it. Guests connect straight to the host's game; there is no server in between.
//!
//! - **The host's game runs the world:** monsters and their AI, hit rolls, drops and level
//!   changes. It sends the results to everyone.
//! - **Each guest's game moves its own character** and reports where it is; the host passes that
//!   on to the others. A guest's swing that reaches its hit frame asks the host to roll the hit.
//!   A guest next to an item asks the host for it.
//!
//! Press P for the co-op window (host, join, party list), or start with `--host [port]` or
//! `--join <address[:port]>`, plus `--name <name>`.
//!
//! - [`NetRole`] says which part this game plays. Offline and Host have *authority*: they run
//!   monsters and roll hits and drops.
//! - Monsters and ground items carry a [`NetId`], the same number in every game in the session.
//!   A guest shows the host's monsters as [`Puppet`]s that follow the host's reports.
//! - Other players' characters are [`RemotePlayer`] puppets.
//!
//! `host.rs` and `guest.rs` hold each side. `protocol.rs` lists the messages, `transport.rs`
//! moves them over TCP, `vet.rs` checks what guests send, and `panel.rs` is the co-op window.

mod guest;
mod host;
mod panel;
pub mod protocol;
mod transport;
mod vet;

use bevy::{platform::collections::HashMap, prelude::*};

use crate::combat::formulas::max_hp;
use crate::combat::{Combatant, Dead, DisplayName, Health, Stats, Swing};
use crate::equipment::Equipment;
use crate::level::{CurrentLevel, HostChoosesLevel};
use crate::loot::GroundItem;
use crate::message_log::LogMessage;
use crate::mobs::{Dying, Mob};
use crate::movement::{Dir8, Facing, Mover, SimPosition, SimSystems, apply_movement};
use crate::player::{Player, spawn_character};
use crate::progression::{LeveledUp, Progress};
use crate::save::RestoreCharacter;
use crate::skills::PlayingDead;
use crate::sprite3d::{BlobShadowAssets, LayerRole, RestAnimation, SpriteAnimation, SpriteLayer};
use crate::stealth::{Hiding, ShadowGrace};
pub use panel::CoopPanel;
use protocol::{AnimSync, DEFAULT_PORT, MemberInfo, PeerId, PlayerState};
pub use vet::game_file;

pub struct NetPlugin;

impl Plugin for NetPlugin {
    fn build(&self, app: &mut App) {
        app.init_resource::<NetRole>()
            .init_resource::<NetIds>()
            .init_resource::<Party>()
            .add_message::<NetCommand>()
            .add_message::<SessionEnded>()
            .add_observer(number_new::<Mob>)
            .add_observer(number_new::<GroundItem>)
            .add_observer(register_net_id)
            .add_observer(forget_net_id)
            .add_observer(count_swings)
            .add_systems(Startup, commands_from_args)
            .add_systems(PostStartup, name_from_args.after(RestoreCharacter))
            // The network goes first in each frame, so whatever it spawns or despawns is settled
            // before the game's own systems look at the world.
            .add_systems(PreUpdate, (run_net_commands, end_sessions).chain())
            .add_systems(
                FixedUpdate,
                move_puppets.in_set(SimSystems::Movement).after(apply_movement),
            )
            .add_plugins((host::HostPlugin, guest::GuestPlugin, panel::PanelPlugin));
    }
}

/// The part this game plays in a co-op session.
#[derive(Resource, Default, Clone, Copy, Debug, PartialEq, Eq)]
pub enum NetRole {
    /// Playing alone.
    #[default]
    Offline,
    /// Running the world for guests.
    Host,
    /// Playing in someone else's world.
    Guest,
}

impl NetRole {
    /// Whether this game runs the world (monsters, hit rolls, drops): offline or hosting.
    pub fn has_authority(self) -> bool {
        self != NetRole::Guest
    }
}

/// Run condition: this game runs the world.
pub fn has_authority(role: Res<NetRole>) -> bool {
    role.has_authority()
}

/// The host's number for a monster or ground item, the same in every game in the session.
#[derive(Component, Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct NetId(pub u32);

/// Which entity has which [`NetId`].
#[derive(Resource, Default)]
pub struct NetIds {
    next: u32,
    entities: HashMap<u32, Entity>,
    /// Numbers whose entity went away since the host last told the guests.
    gone: Vec<u32>,
}

impl NetIds {
    pub fn entity(&self, id: u32) -> Option<Entity> {
        self.entities.get(&id).copied()
    }
}

/// Another player's character.
#[derive(Component, Debug)]
pub struct RemotePlayer {
    pub peer: PeerId,
    /// Their base and job level at the last report (none before the first).
    pub levels: Option<(u8, u8)>,
    /// Hiding, or just out of the shadows, at the last report (see `stealth`).
    pub hidden: bool,
}

/// A unit this game shows but doesn't simulate: it follows the reports of the game that does
/// (the host's monsters on a guest, another player's character everywhere else).
#[derive(Component, Debug, Default)]
pub struct Puppet {
    /// Where the unit was at the last report, and how it was moving.
    target: Vec2,
    velocity: Vec2,
    /// Seconds since that report.
    age: f32,
    /// Whether a report has arrived yet.
    seen: bool,
    /// The last reported swing count and animation.
    swings: u8,
    anim: u8,
}

/// Puppets this far from where they should be jump there instead of walking (respawns, warps).
const SNAP_DISTANCE: f32 = 3.0;
/// How long a puppet keeps moving on its last reported velocity without news.
const MAX_EXTRAPOLATION: f32 = 0.25;
/// Puppets catch up a little faster than they walk.
const CATCH_UP: f32 = 1.3;

impl Puppet {
    /// Takes in a report: where the unit is, how it's moving and what it's doing. Returns the
    /// reported animation when it changed (for its rest pose).
    pub fn report(
        &mut self,
        pos: [f32; 2],
        vel: [f32; 2],
        sync: AnimSync,
        anim: &mut SpriteAnimation,
    ) -> Option<&'static str> {
        self.target = Vec2::from(pos);
        self.velocity = Vec2::from(vel);
        self.age = 0.0;
        let first = !self.seen;
        self.seen = true;
        if sync.swings != self.swings {
            self.swings = sync.swings;
            if !first {
                // The weapon's own attack, as reported (the report catches the swing's start).
                let attack = ANIMS
                    .get(sync.name as usize)
                    .copied()
                    .filter(|name| name.starts_with("attack"))
                    .unwrap_or("attack");
                anim.restart(attack);
                anim.speed = sync.speed.max(0.1);
            }
        }
        if sync.name == self.anim && !first {
            return None;
        }
        self.anim = sync.name;
        let name = ANIMS.get(sync.name as usize).copied().unwrap_or("idle");
        match name {
            "hurt" | "dead" | "sit" => anim.play(name),
            // Getting up again.
            _ if matches!(anim.name.as_str(), "dead" | "sit") => anim.restart(name),
            _ => {}
        }
        Some(name)
    }
}

/// How many swings a unit has started (see [`AnimSync::swings`]).
#[derive(Component, Debug, Default)]
pub struct SwingCount(pub u8);

/// Animations that travel over the network, by index.
pub const ANIMS: [&str; 11] = [
    "idle",
    "walk",
    "stance",
    "attack",
    "hurt",
    "dead",
    "sit",
    "attack_sword",
    "attack_rod",
    "attack_bow",
    "cast",
];

pub fn anim_sync(anim: &SpriteAnimation, swings: Option<&SwingCount>) -> AnimSync {
    AnimSync {
        name: ANIMS.iter().position(|a| *a == anim.name).unwrap_or(0) as u8,
        speed: anim.speed,
        swings: swings.map_or(0, |s| s.0),
    }
}

pub fn facing_code(dir: Dir8) -> u8 {
    Dir8::ALL.iter().position(|d| *d == dir).unwrap_or(0) as u8
}

pub fn facing_from(code: u8) -> Dir8 {
    Dir8::ALL.get(code as usize).copied().unwrap_or_default()
}

/// Everyone else in the session.
#[derive(Resource, Default)]
pub struct Party {
    /// This game's own member number (0 when hosting).
    pub me: PeerId,
    pub others: Vec<PartyMember>,
}

pub struct PartyMember {
    pub info: MemberInfo,
    /// Their character in this game.
    pub entity: Entity,
}

impl Party {
    pub fn entity(&self, peer: PeerId) -> Option<Entity> {
        self.others.iter().find(|m| m.info.peer == peer).map(|m| m.entity)
    }

    fn remove(&mut self, peer: PeerId) -> Option<PartyMember> {
        let index = self.others.iter().position(|m| m.info.peer == peer)?;
        Some(self.others.remove(index))
    }
}

/// Start or stop a session (from the co-op window or the command line).
#[derive(Message, Clone, Debug)]
pub enum NetCommand {
    Host { port: u16 },
    Join { address: String },
    Leave,
}

/// The session is over (left, closed or lost), with the reason for the message log.
#[derive(Message, Clone, Debug)]
pub struct SessionEnded(pub String);

/// Another player's character: the same look as the local player, moved by their reports.
pub fn spawn_remote_player(
    commands: &mut Commands,
    asset_server: &AssetServer,
    meshes: &mut Assets<Mesh>,
    shadow: &BlobShadowAssets,
    info: &MemberInfo,
) -> Entity {
    let entity = spawn_character(commands, asset_server, meshes, shadow, &info.name, info.hair);
    commands.entity(entity).insert((
        Name::new(format!("Party Member: {}", info.name)),
        RemotePlayer {
            peer: info.peer,
            levels: None,
            hidden: false,
        },
        Puppet::default(),
        // Their game reports the real maximum (it knows their class).
        Health::full(max_hp(&info.stats, info.job)),
        // The host rolls their hits and the monsters' hits on them with it, and works out the
        // real numbers once their game says what they fight with (see `host::host_fighters`).
        Combatant::for_player(&info.stats, None),
        weapon_equipment(asset_server, &info.weapon),
        crate::player::class_look(asset_server, info.job),
    ));
    entity
}

/// Equipment holding the weapon item at `path` (none: bare hands).
pub fn weapon_equipment(asset_server: &AssetServer, path: &Option<String>) -> Equipment {
    Equipment {
        weapon: path.as_ref().map(|p| asset_server.load(p.clone())),
    }
}

/// The asset path of the weapon item in hand, to tell the others.
pub fn weapon_path(equipment: &Equipment) -> Option<String> {
    equipment.weapon.as_ref()?.path().map(|p| p.to_string())
}

/// A unit's velocity over the last simulation step (`step` seconds long), in cells per second.
pub fn velocity(pos: &SimPosition, step: f32) -> [f32; 2] {
    ((pos.current - pos.previous) / step.max(1e-4)).to_array()
}

/// What a game reads from its own character for its report (the query)...
pub type ReportQuery = (
    &'static SimPosition,
    &'static Facing,
    &'static SpriteAnimation,
    Option<&'static SwingCount>,
    &'static Health,
    &'static Stats,
    &'static Progress,
    (Has<Dead>, Has<PlayingDead>),
    (Has<Hiding>, Has<ShadowGrace>),
);

/// ...and what that query hands back.
pub type Report<'a> = (
    &'a SimPosition,
    &'a Facing,
    &'a SpriteAnimation,
    Option<&'a SwingCount>,
    &'a Health,
    &'a Stats,
    &'a Progress,
    (bool, bool),
    (bool, bool),
);

/// A player character's report, from the game that moves it. `step` is the simulation step.
pub fn player_state(
    (pos, facing, anim, swings, health, stats, progress, (dead, playing_dead), (hiding, in_shadow)): Report,
    step: f32,
) -> PlayerState {
    PlayerState {
        pos: pos.current.to_array(),
        vel: velocity(pos, step),
        facing: facing_code(facing.0),
        anim: anim_sync(anim, swings),
        hp: health.current,
        max_hp: health.max,
        dead: dead || playing_dead,
        hidden: hiding || in_shadow,
        level: stats.level.clamp(0, 255) as u8,
        job_level: progress.job_level.min(255) as u8,
    }
}

/// Shows a member's report on their character in this game. A fallen member (or one playing
/// dead) is [`Dead`] here too, so monsters lose interest; only their own game stands them up
/// again. A rise in level comes back as a [`LeveledUp`] for the effect.
fn show_player_state(
    commands: &mut Commands,
    entity: Entity,
    state: &PlayerState,
    (puppet, anim, facing, health, dead): (&mut Puppet, &mut SpriteAnimation, &mut Facing, &mut Health, bool),
    remote: &mut RemotePlayer,
) -> Option<LeveledUp> {
    let levels = (state.level, state.job_level);
    let leveled = remote.levels.and_then(|(base, job)| {
        let up = LeveledUp {
            entity,
            base: levels.0 > base,
            job: levels.1 > job,
        };
        (up.base || up.job).then_some(up)
    });
    remote.levels = Some(levels);
    remote.hidden = state.hidden;
    let reported = puppet.report(state.pos, state.vel, state.anim, anim);
    set_rest_pose(commands, entity, reported);
    if facing.0 != facing_from(state.facing) {
        facing.0 = facing_from(state.facing);
    }
    health.current = state.hp;
    health.max = state.max_hp;
    if state.dead && !dead {
        commands.entity(entity).try_insert(Dead {
            respawn_in: f32::INFINITY,
        });
    } else if !state.dead && dead {
        commands.entity(entity).try_remove::<Dead>();
    }
    leveled
}

/// The hairstyle of a character (its head layer's row block).
pub fn hair_of(children: &Children, layers: &Query<&SpriteLayer>) -> u32 {
    children
        .iter()
        .filter_map(|child| layers.get(child).ok())
        .find(|layer| layer.role == LayerRole::Head)
        .map_or(0, |layer| layer.row_offset)
}

/// The rest pose a puppet shows when standing still.
fn set_rest_pose(commands: &mut Commands, entity: Entity, reported: Option<&'static str>) {
    match reported {
        Some(pose @ ("stance" | "cast")) => {
            commands.entity(entity).try_insert(RestAnimation(pose));
        }
        Some("idle") => {
            commands.entity(entity).try_remove::<RestAnimation>();
        }
        _ => {}
    }
}

/// Offline and hosting, every new monster and ground item gets a number.
fn number_new<T: Component>(
    add: On<Add, T>,
    mut commands: Commands,
    role: Res<NetRole>,
    mut ids: ResMut<NetIds>,
    numbered: Query<(), With<NetId>>,
) {
    if role.has_authority() && !numbered.contains(add.entity) {
        ids.next += 1;
        commands.entity(add.entity).try_insert(NetId(ids.next));
    }
}

fn register_net_id(add: On<Add, NetId>, numbers: Query<&NetId>, mut ids: ResMut<NetIds>) {
    if let Ok(id) = numbers.get(add.entity) {
        ids.entities.insert(id.0, add.entity);
    }
}

fn forget_net_id(remove: On<Remove, NetId>, numbers: Query<&NetId>, role: Res<NetRole>, mut ids: ResMut<NetIds>) {
    let Ok(id) = numbers.get(remove.entity) else {
        return;
    };
    if ids.entities.get(&id.0) == Some(&remove.entity) {
        ids.entities.remove(&id.0);
    }
    if *role == NetRole::Host {
        ids.gone.push(id.0);
    }
}

fn count_swings(add: On<Add, Swing>, mut commands: Commands, mut counts: Query<&mut SwingCount>) {
    match counts.get_mut(add.entity) {
        Ok(mut count) => count.0 = count.0.wrapping_add(1),
        Err(_) => {
            commands.entity(add.entity).try_insert(SwingCount(1));
        }
    }
}

/// Puppets head for where their unit should be by now: the last reported spot, carried on
/// along the reported velocity for a moment so they don't stop between reports.
fn move_puppets(time: Res<Time>, mut puppets: Query<(&mut Puppet, &mut SimPosition, &Mover), Without<Dying>>) {
    let dt = time.delta_secs();
    for (mut puppet, mut pos, mover) in &mut puppets {
        if !puppet.seen {
            continue;
        }
        puppet.age += dt;
        let goal = puppet.target + puppet.velocity * puppet.age.min(MAX_EXTRAPOLATION);
        pos.previous = pos.current;
        let to = goal - pos.current;
        let distance = to.length();
        if distance > SNAP_DISTANCE {
            *pos = SimPosition::at(goal);
            continue;
        }
        let step = (mover.speed * CATCH_UP * dt).max(distance * 8.0 * dt).min(distance);
        pos.current += to.normalize_or_zero() * step;
    }
}

/// The value after `flag` on the command line.
fn arg_after(flag: &str) -> Option<Option<String>> {
    let mut args = std::env::args().skip_while(|a| a != flag);
    args.next()?;
    Some(args.next())
}

/// `--host [port]` and `--join <address>`.
fn commands_from_args(mut requests: MessageWriter<NetCommand>) {
    if let Some(next) = arg_after("--host") {
        let port = next.and_then(|p| p.parse().ok()).unwrap_or(DEFAULT_PORT);
        requests.write(NetCommand::Host { port });
    }
    if let Some(Some(address)) = arg_after("--join") {
        requests.write(NetCommand::Join { address });
    }
}

/// `--name <name>`: the name the others see.
fn name_from_args(mut player: Query<&mut DisplayName, With<Player>>) {
    if let (Some(Some(name)), Ok(mut shown)) = (arg_after("--name"), player.single_mut()) {
        shown.0 = name;
    }
}

#[allow(clippy::too_many_arguments)]
fn run_net_commands(
    mut commands: Commands,
    mut requests: MessageReader<NetCommand>,
    mut role: ResMut<NetRole>,
    mut party: ResMut<Party>,
    connecting: Option<Res<guest::Connecting>>,
    guest: Option<Res<guest::GuestSession>>,
    mut ended: MessageWriter<SessionEnded>,
    mut log: MessageWriter<LogMessage>,
) {
    let mut busy = *role != NetRole::Offline || connecting.is_some() || guest.is_some();
    for request in requests.read() {
        match request {
            NetCommand::Leave => {
                if busy {
                    ended.write(SessionEnded(if *role == NetRole::Host {
                        "You closed your world to visitors.".into()
                    } else {
                        "You left the session.".into()
                    }));
                }
            }
            _ if busy => {
                log.write(LogMessage::warn("Leave the current session first (P)."));
            }
            NetCommand::Host { port } => match host::HostSession::start(*port) {
                Ok(session) => {
                    info!("Hosting a co-op session on port {port}");
                    log.write(LogMessage::party(format!(
                        "Your world is open on port {port}: friends can join now (up to {} players).",
                        protocol::MAX_PARTY
                    )));
                    commands.insert_resource(session);
                    *role = NetRole::Host;
                    party.me = 0;
                    busy = true;
                }
                Err(e) => {
                    log.write(LogMessage::warn(format!("Cannot host on port {port}: {e}")));
                }
            },
            NetCommand::Join { address } => {
                let connecting = guest::Connecting::start(address);
                log.write(LogMessage::party(format!("Connecting to {}...", connecting.address)));
                commands.insert_resource(connecting);
                busy = true;
            }
        }
    }
}

/// Leaving a session: a guest goes back to its own world (the level is rebuilt with its own
/// monsters); a host just carries on alone.
#[allow(clippy::too_many_arguments)]
fn end_sessions(
    mut commands: Commands,
    mut ended: MessageReader<SessionEnded>,
    mut role: ResMut<NetRole>,
    mut party: ResMut<Party>,
    mut host_chooses: ResMut<HostChoosesLevel>,
    mut current: ResMut<CurrentLevel>,
    asset_server: Res<AssetServer>,
    remote: Query<Entity, With<RemotePlayer>>,
    hosted: Query<Entity, (With<NetId>, Or<(With<Mob>, With<GroundItem>)>)>,
    mut log: MessageWriter<LogMessage>,
) {
    let Some(SessionEnded(reason)) = ended.read().last() else {
        return;
    };
    info!("Session ended: {reason}");
    commands.remove_resource::<host::HostSession>();
    commands.remove_resource::<guest::GuestSession>();
    commands.remove_resource::<guest::Connecting>();
    for entity in &remote {
        commands.entity(entity).try_despawn();
    }
    if *role == NetRole::Guest {
        for entity in &hosted {
            commands.entity(entity).try_despawn();
        }
        host_chooses.0 = false;
        if let Some(path) = current.path() {
            current.request(&asset_server, &path, None);
        }
    }
    *role = NetRole::Offline;
    *party = Party::default();
    log.write(LogMessage::party(reason.clone()));
}

#[cfg(test)]
mod tests {
    use super::*;

    fn report(puppet: &mut Puppet, anim: &mut SpriteAnimation, name: &str, swings: u8) -> Option<&'static str> {
        let sync = AnimSync {
            name: ANIMS.iter().position(|a| *a == name).unwrap() as u8,
            speed: 2.0,
            swings,
        };
        puppet.report([0.0, 0.0], [0.0, 0.0], sync, anim)
    }

    #[test]
    fn puppets_replay_one_off_animations_once() {
        let mut puppet = Puppet::default();
        let mut anim = SpriteAnimation::new("idle");
        // The first report sets the baseline: no attack just because the count isn't zero.
        assert_eq!(report(&mut puppet, &mut anim, "stance", 5), Some("stance"));
        assert_eq!(anim.name, "idle");
        // A new swing restarts the attack at the reported speed.
        report(&mut puppet, &mut anim, "attack", 6);
        assert_eq!((anim.name.as_str(), anim.speed), ("attack", 2.0));
        // The same report again changes nothing.
        anim.frame = 3;
        assert_eq!(report(&mut puppet, &mut anim, "attack", 6), None);
        assert_eq!(anim.frame, 3);
        // Back-to-back swings restart it even though the name never changed.
        report(&mut puppet, &mut anim, "attack", 7);
        assert_eq!(anim.frame, 0);
        // Hurt plays once when it starts.
        report(&mut puppet, &mut anim, "hurt", 7);
        assert_eq!(anim.name, "hurt");
        anim.restart("idle");
        report(&mut puppet, &mut anim, "hurt", 7);
        assert_eq!(anim.name, "idle", "not again while the report still says hurt");
        // Falling, then getting up.
        report(&mut puppet, &mut anim, "dead", 7);
        assert_eq!(anim.name, "dead");
        report(&mut puppet, &mut anim, "idle", 7);
        assert_eq!(anim.name, "idle");
    }

    #[test]
    fn puppets_walk_to_their_reports_and_jump_when_far() {
        let mut app = App::new();
        app.add_plugins(MinimalPlugins)
            .insert_resource(bevy::time::TimeUpdateStrategy::ManualDuration(
                std::time::Duration::from_millis(16),
            ))
            .add_systems(Update, move_puppets);
        let mut puppet = Puppet::default();
        let mut anim = SpriteAnimation::new("idle");
        puppet.report([1.0, 0.0], [0.0, 0.0], AnimSync::default(), &mut anim);
        let unit = app
            .world_mut()
            .spawn((
                puppet,
                SimPosition::at(Vec2::ZERO),
                Mover {
                    speed: 5.0,
                    radius: 0.4,
                },
            ))
            .id();
        let pos = |app: &App| app.world().get::<SimPosition>(unit).unwrap().current;
        for _ in 0..60 {
            app.update();
        }
        assert!(pos(&app).distance(Vec2::new(1.0, 0.0)) < 1e-3, "{}", pos(&app));

        let mut entity = app.world_mut().entity_mut(unit);
        let mut puppet = entity.get_mut::<Puppet>().unwrap();
        puppet.report([20.0, 5.0], [0.0, 0.0], AnimSync::default(), &mut anim);
        app.update();
        assert_eq!(pos(&app), Vec2::new(20.0, 5.0));
    }
}
