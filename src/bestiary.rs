//! Monster Notes (N): what the player has found out about each kind of monster, by fighting it.
//!
//! Nothing is known at first; a monster gets a page once it's targeted or fought. Fighting it
//! fills the page in, and each discovery is announced in the log the first time:
//!
//! - a blow that lands **WEAK!** or **RESISTED** notes that element, and gives away the monster's
//!   own (so does a third kill: by then you know it);
//! - landing a blow from behind notes whether its back is a weak point (**BACK!**) or not;
//! - seeing it wind up its special attack notes the attack and how to get out of it, and seeing
//!   it left **EXPOSED** afterwards notes the opening;
//! - being found while hidden notes that it sees through hiding.
//!
//! The target frame shows the notes on the current target in one line.

use bevy::{
    platform::collections::{HashMap, HashSet},
    prelude::*,
};
use leafwing_input_manager::prelude::*;
use serde::{Deserialize, Serialize};

use crate::combat::DamageDealt;
use crate::combat::element::Element;
use crate::combat::tactics::EdgeFlags;
use crate::input::Action;
use crate::message_log::LogMessage;
use crate::mobs::ai::{Brain, BrainState, Exposed, Telegraph};
use crate::mobs::{Dying, Mob, MobDef};
use crate::movement::SimPosition;
use crate::player::Player;
use crate::stealth::Concealed;
use crate::targeting::{TargetNotes, Targeting};
use crate::ui_style::{GOLD, TEXT, TEXT_DIM, panel, set_text, text, title_row, toggle};

pub struct BestiaryPlugin;

impl Plugin for BestiaryPlugin {
    fn build(&self, app: &mut App) {
        app.init_resource::<MonsterNotes>()
            .add_message::<Slain>()
            .add_systems(Startup, spawn_notes_window)
            .add_systems(
                Update,
                (
                    (note_targets, note_blows, note_specials, note_seen_through),
                    (toggle_notes_window, show_notes, show_target_notes),
                )
                    .chain(),
            )
            .add_observer(note_kills);
    }
}

/// Kills of a kind after which its element is known anyway.
const KILLS_TO_KNOW: u32 = 3;
/// A special attack wound up this close (cells) to the player is seen.
const SEEN_FROM: f32 = 15.0;

/// What the player knows about one kind of monster.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Notes {
    pub kills: u32,
    /// Its own element is known.
    pub element: bool,
    pub weak: Vec<Element>,
    pub resists: Vec<Element>,
    /// Whether its back is a weak point, once struck from behind.
    pub back: Option<bool>,
    pub special: bool,
    pub exposed: bool,
    pub sees_hidden: bool,
}

impl Notes {
    /// Notes what a blow of `element` with these `flags` showed; the discoveries, to announce.
    pub fn learn_from_blow(&mut self, element: Element, flags: EdgeFlags) -> Vec<Discovery> {
        let mut found = Vec::new();
        let weak = flags.has(EdgeFlags::WEAK);
        let resisted = flags.has(EdgeFlags::RESIST);
        if weak && !self.weak.contains(&element) {
            self.weak.push(element);
            found.push(Discovery::Weak(element));
        }
        if resisted && !self.resists.contains(&element) {
            self.resists.push(element);
            found.push(Discovery::Resists(element));
        }
        if (weak || resisted) && !self.element {
            self.element = true;
            found.push(Discovery::Element);
        }
        if flags.has(EdgeFlags::BEHIND) && self.back.is_none() {
            let weak_back = flags.has(EdgeFlags::BACK);
            self.back = Some(weak_back);
            found.push(Discovery::Back(weak_back));
        }
        found
    }

    /// Counts a kill; true when that's enough to know its element.
    pub fn learn_from_kill(&mut self) -> bool {
        self.kills += 1;
        if self.kills >= KILLS_TO_KNOW && !self.element {
            self.element = true;
            return true;
        }
        false
    }
}

/// Something newly found out.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Discovery {
    Weak(Element),
    Resists(Element),
    Element,
    Back(bool),
}

/// The notes, by monster name.
#[derive(Resource, Default)]
pub struct MonsterNotes {
    pub by_name: HashMap<String, Notes>,
    /// Monsters this game's player has struck (whose deaths count as their kills).
    fought: HashSet<Entity>,
    /// Monsters that just died without having been struck by the player, as far as was known: the
    /// blow that killed them is still to be read.
    fell: HashSet<Entity>,
}

impl MonsterNotes {
    fn page(&mut self, name: &str) -> &mut Notes {
        self.by_name.entry(name.to_string()).or_default()
    }
}

/// The player defeated a monster of this kind, alone or with others: a kill for its notes and for
/// quests (see `story`).
#[derive(Message, Clone, Debug)]
pub struct Slain(pub Handle<MobDef>);

fn announce(log: &mut MessageWriter<LogMessage>, def: &MobDef, found: Discovery) {
    let name = &def.name;
    let text = match found {
        Discovery::Weak(element) => format!("Weak point found: {name} takes extra damage from {}!", element.name()),
        Discovery::Resists(element) => format!("{name} resists {}: try something else.", element.name()),
        Discovery::Element => format!("{name} is a {} monster (Monster Notes: N).", def.element.name()),
        Discovery::Back(true) => format!("Weak point found: {name}'s back! x{:.1} damage from behind.", def.back),
        Discovery::Back(false) => format!("{name}'s back is no weaker than its front."),
    };
    log.write(LogMessage::party(text));
}

/// A targeted monster gets a page (empty until fought).
fn note_targets(
    players: Query<&Targeting, (With<Player>, Changed<Targeting>)>,
    mobs: Query<&Mob>,
    defs: Res<Assets<MobDef>>,
    mut notes: ResMut<MonsterNotes>,
) {
    for targeting in &players {
        if let Some(def) = targeting
            .target
            .and_then(|t| mobs.get(t).ok())
            .and_then(|m| defs.get(&m.def))
        {
            notes.page(&def.name);
        }
    }
}

/// The player's blows show weaknesses, resistances and weak backs. A monster that fell to the
/// first one counts as a kill here.
fn note_blows(
    mut blows: MessageReader<DamageDealt>,
    player: Single<Entity, With<Player>>,
    mobs: Query<(&Mob, Has<Dying>)>,
    defs: Res<Assets<MobDef>>,
    mut notes: ResMut<MonsterNotes>,
    mut slain: MessageWriter<Slain>,
    mut log: MessageWriter<LogMessage>,
) {
    for blow in blows.read().filter(|b| b.attacker == *player) {
        let Ok((mob, dying)) = mobs.get(blow.target) else {
            continue;
        };
        let Some(def) = defs.get(&mob.def) else {
            continue;
        };
        let element = blow.skill.map_or(Element::Neutral, |s| s.element());
        for found in notes.page(&def.name).learn_from_blow(element, blow.edge) {
            announce(&mut log, def, found);
        }
        if !dying {
            notes.fought.insert(blow.target);
        } else if notes.fell.remove(&blow.target) {
            slain.write(Slain(mob.def.clone()));
            if notes.page(&def.name).learn_from_kill() {
                announce(&mut log, def, Discovery::Element);
            }
        }
    }
    // Every blow so far has been read: the rest fell to someone else.
    if !notes.fell.is_empty() {
        notes.fell.clear();
    }
}

/// A monster the player struck died: one more kill of its kind.
fn note_kills(
    dying: On<Add, Dying>,
    mobs: Query<&Mob>,
    defs: Res<Assets<MobDef>>,
    mut notes: ResMut<MonsterNotes>,
    mut slain: MessageWriter<Slain>,
    mut log: MessageWriter<LogMessage>,
) {
    if !notes.fought.remove(&dying.entity) {
        notes.fell.insert(dying.entity);
        return;
    }
    let Ok(mob) = mobs.get(dying.entity) else {
        return;
    };
    let Some(def) = defs.get(&mob.def) else {
        return;
    };
    slain.write(Slain(mob.def.clone()));
    if notes.page(&def.name).learn_from_kill() {
        announce(&mut log, def, Discovery::Element);
    }
}

/// Seeing a special wound up (and the opening after it) notes them.
#[allow(clippy::type_complexity)]
fn note_specials(
    player: Single<&SimPosition, With<Player>>,
    winding: Query<(&Mob, &SimPosition), Added<Telegraph>>,
    exposed: Query<(&Mob, &SimPosition, &Exposed), Added<Exposed>>,
    defs: Res<Assets<MobDef>>,
    mut notes: ResMut<MonsterNotes>,
    mut log: MessageWriter<LogMessage>,
) {
    let near = |p: &SimPosition| p.current.distance(player.current) <= SEEN_FROM;
    for (mob, _) in winding.iter().filter(|(_, p)| near(p)) {
        let Some(def) = defs.get(&mob.def) else { continue };
        let Some(special) = def.special else { continue };
        let page = notes.page(&def.name);
        if !page.special {
            page.special = true;
            let dodge = match special.kind {
                crate::mobs::SpecialKind::Lunge => "step sideways out of the red stripe",
                crate::mobs::SpecialKind::Leap => "get out of the red ring before it lands",
            };
            log.write(LogMessage::warn(format!(
                "{} winds up a {}: {dodge}!",
                def.name,
                special.kind.name()
            )));
        }
    }
    for (mob, _, open) in exposed.iter().filter(|(_, p, _)| near(p)) {
        let Some(def) = defs.get(&mob.def) else { continue };
        let page = notes.page(&def.name);
        if !page.exposed {
            page.exposed = true;
            log.write(LogMessage::party(format!(
                "{} is left open after it! Hit it now: x{:.1} damage, every blow critical.",
                def.name, open.bonus
            )));
        }
    }
}

/// A monster that comes for the player while they're hidden sees through hiding.
fn note_seen_through(
    player: Single<(Entity, Option<&Concealed>), With<Player>>,
    mobs: Query<(&Mob, &Brain)>,
    defs: Res<Assets<MobDef>>,
    mut notes: ResMut<MonsterNotes>,
    mut log: MessageWriter<LogMessage>,
) {
    let (me, concealed) = *player;
    if !concealed.is_some_and(|c| c.hidden) {
        return;
    }
    for (mob, brain) in &mobs {
        let BrainState::Chase(target) = brain.state else {
            continue;
        };
        let Some(def) = defs.get(&mob.def).filter(|d| d.detects_hidden && target == me) else {
            continue;
        };
        let page = notes.page(&def.name);
        if !page.sees_hidden {
            page.sees_hidden = true;
            log.write(LogMessage::warn(format!("{} sees through your hiding!", def.name)));
        }
    }
}

/// The notes as lines of text: an element, weak points, the special and how to deal with it.
pub fn describe(notes: &Notes, def: &MobDef) -> Vec<String> {
    let names = |list: &[Element]| list.iter().map(|e| e.name()).collect::<Vec<_>>().join(", ");
    let element = if notes.element { def.element.name() } else { "?" };
    let mut lines = vec![format!("Element: {element}    Killed: {}", notes.kills)];
    let weak = if notes.weak.is_empty() {
        "?".to_string()
    } else {
        names(&notes.weak)
    };
    let mut row = format!("Weak to: {weak}");
    if !notes.resists.is_empty() {
        row += &format!("    Resists: {}", names(&notes.resists));
    }
    lines.push(row);
    lines.push(match notes.back {
        None => "Back: ?".to_string(),
        Some(true) => format!("Back: weak point, x{:.1} from behind", def.back),
        Some(false) => "Back: no weak point".to_string(),
    });
    if let Some(special) = def.special.filter(|_| notes.special) {
        let opening = if notes.exposed {
            format!("then it's open: x{:.1}", special.exposed_bonus)
        } else {
            "and after it?".to_string()
        };
        let tell = match special.kind {
            crate::mobs::SpecialKind::Lunge => "red stripe: sidestep",
            crate::mobs::SpecialKind::Leap => "red ring: get out",
        };
        lines.push(format!("{}: {tell}, {opening}", special.kind.name()));
    }
    if notes.sees_hidden {
        lines.push("Sees through hiding".to_string());
    }
    lines
}

/// The target frame's one line about the target.
pub fn summary(notes: &Notes, def: &MobDef) -> String {
    let mut parts = vec![if notes.element {
        def.element.name().to_string()
    } else {
        "?".to_string()
    }];
    if !notes.weak.is_empty() {
        parts.push(format!(
            "weak: {}",
            notes.weak.iter().map(|e| e.name()).collect::<Vec<_>>().join(", ")
        ));
    }
    if notes.back == Some(true) {
        parts.push(format!("back x{:.1}", def.back));
    }
    if notes.exposed
        && let Some(special) = def.special
    {
        parts.push(format!("open after its {}", special.kind.name()));
    }
    if notes.sees_hidden {
        parts.push("sees hiding".to_string());
    }
    parts.join("  ·  ")
}

#[derive(Component)]
struct NotesWindow;

#[derive(Component)]
struct NotesBody;

fn spawn_notes_window(mut commands: Commands) {
    commands
        .spawn((
            Name::new("Monster Notes"),
            NotesWindow,
            panel(352.0, 140.0, 330.0, false),
        ))
        .with_children(|window| {
            title_row(window, "Monster Notes", "N");
            window.spawn((
                NotesBody,
                Node {
                    flex_direction: FlexDirection::Column,
                    row_gap: Val::Px(8.0),
                    ..default()
                },
            ));
            window.spawn(text(
                "Fight monsters to fill these in: try other elements, strike from behind, watch their tells.",
                11.0,
                TEXT_DIM,
            ));
        });
}

fn toggle_notes_window(
    player: Single<&ActionState<Action>, With<Player>>,
    mut window: Single<&mut Node, With<NotesWindow>>,
) {
    if player.just_pressed(&Action::Notes) {
        toggle(&mut window);
    }
}

/// Rebuilds the window's pages when the notes change (while it's open).
fn show_notes(
    mut commands: Commands,
    notes: Res<MonsterNotes>,
    defs: Res<Assets<MobDef>>,
    window: Single<&Node, With<NotesWindow>>,
    body: Single<Entity, With<NotesBody>>,
    mut shown: Local<Option<Vec<(String, Notes)>>>,
) {
    if window.display == Display::None {
        return;
    }
    let mut pages: Vec<(String, Notes)> = notes.by_name.iter().map(|(n, p)| (n.clone(), p.clone())).collect();
    pages.sort_by(|a, b| a.0.cmp(&b.0));
    if shown.as_ref() == Some(&pages) {
        return;
    }
    *shown = Some(pages.clone());
    let by_name: HashMap<&str, &MobDef> = defs.iter().map(|(_, d)| (d.name.as_str(), d)).collect();
    let mut body = commands.entity(*body);
    body.despawn_children();
    body.with_children(|body| {
        if pages.is_empty() {
            body.spawn(text(
                "No monsters noted yet: target one to start its page.",
                12.0,
                TEXT_DIM,
            ));
        }
        for (name, page) in &pages {
            let Some(def) = by_name.get(name.as_str()) else {
                continue;
            };
            body.spawn(Node {
                flex_direction: FlexDirection::Column,
                row_gap: Val::Px(2.0),
                ..default()
            })
            .with_children(|entry| {
                entry.spawn(text(name.clone(), 14.0, GOLD));
                for line in describe(page, def) {
                    let color = if line.contains('?') { TEXT_DIM } else { TEXT };
                    entry.spawn(text(line, 12.0, color));
                }
            });
        }
    });
}

/// The target frame's notes line.
fn show_target_notes(
    player: Single<&Targeting, With<Player>>,
    mobs: Query<&Mob>,
    defs: Res<Assets<MobDef>>,
    notes: Res<MonsterNotes>,
    mut line: Single<&mut Text, With<TargetNotes>>,
) {
    let value = player
        .target
        .and_then(|t| mobs.get(t).ok())
        .and_then(|m| defs.get(&m.def))
        .map(|def| summary(notes.by_name.get(&def.name).unwrap_or(&Notes::default()), def))
        .unwrap_or_default();
    set_text(&mut line, value);
}

#[cfg(test)]
mod tests {
    use bevy::ecs::system::RunSystemOnce;

    use super::*;
    use crate::combat::HitOutcome;
    use crate::mobs::{Aggro, kill};
    use crate::sprite3d::SpriteAnimation;

    #[test]
    fn blows_and_kills_fill_the_notes_in_once() {
        let mut notes = Notes::default();
        let found = notes.learn_from_blow(Element::Water, EdgeFlags(EdgeFlags::WEAK));
        assert_eq!(found, vec![Discovery::Weak(Element::Water), Discovery::Element]);
        assert!(
            notes
                .learn_from_blow(Element::Water, EdgeFlags(EdgeFlags::WEAK))
                .is_empty(),
            "only once"
        );
        let behind = EdgeFlags(EdgeFlags::BEHIND);
        assert_eq!(
            notes.learn_from_blow(Element::Neutral, behind),
            vec![Discovery::Back(false)]
        );
        assert_eq!(notes.back, Some(false));

        let mut fresh = Notes::default();
        assert!(!fresh.learn_from_kill() && !fresh.learn_from_kill());
        assert!(fresh.learn_from_kill(), "the third kill gives its element away");
        assert!(!fresh.learn_from_kill());
    }

    /// How many kills quests were told of.
    #[derive(Resource, Default)]
    struct Told(u32);

    fn listen(mut slain: MessageReader<Slain>, mut told: ResMut<Told>) {
        told.0 += slain.read().count() as u32;
    }

    #[test]
    fn every_kill_counts_once_however_many_blows_it_took() {
        let mut app = App::new();
        app.add_plugins((MinimalPlugins, AssetPlugin::default()))
            .init_asset::<MobDef>()
            .init_resource::<MonsterNotes>()
            .add_message::<DamageDealt>()
            .add_message::<LogMessage>()
            .add_message::<Slain>()
            .init_resource::<Told>()
            .add_systems(Update, (note_blows, listen).chain())
            .add_observer(note_kills);
        let def = app.world_mut().resource_mut::<Assets<MobDef>>().add(MobDef {
            name: "Test Monster".into(),
            sprite: Handle::default(),
            level: 1,
            hp: 10,
            atk: (1, 2),
            def: 0,
            stats: default(),
            attack_delay: 1.0,
            speed: 2.0,
            radius: 0.4,
            aggro: Aggro::Passive,
            view_range: 8.0,
            shadow_radius: 0.5,
            drops: Vec::new(),
            base_exp: 0,
            job_exp: 0,
            size: default(),
            element: default(),
            back: 1.0,
            detects_hidden: false,
            pack: false,
            skirmish: false,
            flee_below: None,
            turn_secs: 0.15,
            special: None,
        });
        let me = app.world_mut().spawn(Player).id();
        let someone_else = app.world_mut().spawn_empty().id();
        // Blows are dealt, and kill, between two looks at them.
        let mut strike = |attacker: Entity, blows: &[bool]| {
            let mob = Mob {
                def: def.clone(),
                spawner: None,
            };
            let target = app.world_mut().spawn((mob, SpriteAnimation::new("idle"))).id();
            for &kills in blows {
                app.world_mut().write_message(DamageDealt {
                    attacker,
                    target,
                    outcome: HitOutcome::Hit(5),
                    skill: None,
                    edge: EdgeFlags::default(),
                });
                if kills {
                    app.world_mut()
                        .run_system_once(move |mut commands: Commands, mut anims: Query<&mut SpriteAnimation>| {
                            kill(&mut commands, target, &mut anims.get_mut(target).unwrap());
                        })
                        .unwrap();
                }
                app.update();
            }
            let notes = app.world().resource::<MonsterNotes>();
            assert!(notes.fell.is_empty());
            let kills = notes.by_name.get("Test Monster").map_or(0, |page| page.kills);
            assert_eq!(app.world().resource::<Told>().0, kills, "quests count the same");
            kills
        };
        assert_eq!(strike(someone_else, &[true]), 0, "not the player's");
        assert_eq!(strike(me, &[true]), 1, "in one blow");
        assert_eq!(strike(me, &[false, true]), 2, "in two");
        assert_eq!(strike(me, &[false]), 2, "still standing");
    }
}
