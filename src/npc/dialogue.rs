//! NPC conversations: `assets/npcs/<id>.dialogue.ron`, shown RO-style in a box with the NPC's
//! name, a few lines of text, then a Next / Close button or a menu of choices. Nodes can heal the
//! player, give items, teach skills, change their class or warp them to another level.

use bevy::{
    asset::{AssetLoader, LoadContext, io::Reader},
    ecs::error::BevyError,
    platform::collections::HashMap,
    prelude::*,
};
use leafwing_input_manager::prelude::*;
use serde::Deserialize;
use std::path::Path;

use crate::combat::{Health, Sp, Stats};
use crate::equipment::Equipment;
use crate::input::{Action, BlocksWorldPointer, LastInput, PadStyle};
use crate::level::GoToLevel;
use crate::loot::{Inventory, ItemDef, item_path};
use crate::message_log::LogMessage;
use crate::player::Player;
use crate::progression::tables::Job;
use crate::progression::{LeveledUp, Progress};
use crate::skills::{SkillId, Skills};

/// A menu choice leading here ends the conversation (when no node has this name).
pub const CLOSE: &str = "close";

#[derive(Asset, TypePath, Debug)]
pub struct Dialogue {
    pub start: String,
    pub nodes: HashMap<String, DialogueNode>,
}

#[derive(Debug, Clone)]
pub struct DialogueNode {
    /// Lines shown together in the box.
    pub say: Vec<String>,
    /// Applied when the node is shown.
    pub effects: Vec<Effect>,
    pub then: Then,
}

/// What follows a node.
#[derive(Deserialize, Debug, Clone)]
pub enum Then {
    /// A "Next" button leading to another node.
    Next(String),
    /// Choices: (label, node).
    Menu(Vec<(String, String)>),
    /// A "Close" button.
    End,
}

#[derive(Debug, Clone)]
pub enum Effect {
    /// Restore the player's HP and SP.
    Heal,
    /// Give the player items (if they can carry them).
    Give(Handle<ItemDef>, u32),
    /// Close the conversation and go to a level (asset path) at a cell.
    Warp(String, IVec2),
    /// Teach the player a skill (RO's quest skills).
    Learn(SkillId),
    /// Put a weapon in the player's hand, giving them one first if they have none.
    Equip(Handle<ItemDef>),
    /// Change a Novice's class (see `Progress::change_job`); if they aren't ready, the
    /// conversation goes to the named node instead.
    ChangeJob(Job, String),
    /// The class trial: become this class at once (see `Progress::try_job`).
    TryJob(Job),
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DialogueFile {
    start: String,
    nodes: std::collections::HashMap<String, NodeFile>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NodeFile {
    say: Vec<String>,
    #[serde(default)]
    effects: Vec<EffectFile>,
    then: Then,
}

#[derive(Deserialize)]
enum EffectFile {
    Heal,
    /// Item id (`assets/items/<id>.item.ron`) and how many.
    Give(String, u32),
    /// Level asset path and arrival cell.
    Warp(String, (i32, i32)),
    /// Skill id, e.g. "first_aid" (see `skills::SKILLS`).
    Learn(String),
    /// Weapon item id: put it in the player's hand, giving them one first if they have none.
    Equip(String),
    /// Class id (e.g. "swordman") and the node to go to if the player isn't ready.
    ChangeJob(String, String),
    /// Class id: the class trial.
    TryJob(String),
}

/// Asset path of a dialogue id, e.g. "guide" → "npcs/guide.dialogue.ron".
pub fn dialogue_path(id: &str) -> String {
    format!("npcs/{id}.dialogue.ron")
}

#[derive(Default, TypePath)]
pub struct DialogueLoader;

impl AssetLoader for DialogueLoader {
    type Asset = Dialogue;
    type Settings = ();
    type Error = BevyError;

    async fn load(
        &self,
        reader: &mut dyn Reader,
        _settings: &(),
        load_context: &mut LoadContext<'_>,
    ) -> Result<Dialogue, BevyError> {
        let mut bytes = Vec::new();
        reader.read_to_end(&mut bytes).await?;
        let file: DialogueFile = ron::de::from_bytes(&bytes)?;
        let nodes = file
            .nodes
            .into_iter()
            .map(|(name, node)| {
                let effects = node
                    .effects
                    .into_iter()
                    .filter_map(|effect| match effect {
                        EffectFile::Heal => Some(Effect::Heal),
                        EffectFile::Give(item, qty) => Some(Effect::Give(load_context.load(item_path(&item)), qty)),
                        EffectFile::Warp(level, cell) => Some(Effect::Warp(level, IVec2::from(cell))),
                        EffectFile::Equip(item) => Some(Effect::Equip(load_context.load(item_path(&item)))),
                        EffectFile::ChangeJob(key, not_ready) => {
                            let job = Job::from_key(&key);
                            if job.is_none() {
                                warn!("Dialogue node {name:?}: unknown class {key:?}");
                            }
                            job.map(|job| Effect::ChangeJob(job, not_ready))
                        }
                        EffectFile::TryJob(key) => {
                            let job = Job::from_key(&key);
                            if job.is_none() {
                                warn!("Dialogue node {name:?}: unknown class {key:?}");
                            }
                            job.map(Effect::TryJob)
                        }
                        EffectFile::Learn(key) => {
                            let skill = SkillId::from_key(&key);
                            if skill.is_none() {
                                warn!("Dialogue node {name:?}: unknown skill {key:?}");
                            }
                            skill.map(Effect::Learn)
                        }
                    })
                    .collect();
                (
                    name,
                    DialogueNode {
                        say: node.say,
                        effects,
                        then: node.then,
                    },
                )
            })
            .collect();
        Ok(Dialogue {
            start: file.start,
            nodes,
        })
    }

    fn extensions(&self) -> &[&str] {
        &["dialogue.ron"]
    }
}

/// Checks a `.dialogue.ron`: the start and every link lead to nodes, and items and levels exist
/// (see `crate::validate`).
pub fn validate(_path: &Path, text: &str, assets: &Path) -> Vec<String> {
    let file: DialogueFile = match ron::from_str(text) {
        Ok(file) => file,
        Err(e) => return vec![format!("does not parse: {e}")],
    };
    let mut problems = Vec::new();
    let exists = |node: &str| file.nodes.contains_key(node);
    if !exists(&file.start) {
        problems.push(format!("start node {:?} does not exist", file.start));
    }
    let mut names: Vec<&String> = file.nodes.keys().collect();
    names.sort();
    for name in names {
        let node = &file.nodes[name];
        match &node.then {
            Then::Next(next) if !exists(next) => problems.push(format!("node {name:?}: Next({next:?}) does not exist")),
            Then::Menu(choices) if choices.is_empty() => problems.push(format!("node {name:?}: empty menu")),
            Then::Menu(choices) => {
                for (label, target) in choices {
                    if !exists(target) && target != CLOSE {
                        problems.push(format!(
                            "node {name:?}: choice {label:?} leads to missing node {target:?}"
                        ));
                    }
                }
            }
            _ => {}
        }
        for effect in &node.effects {
            match effect {
                EffectFile::Give(item, _) if !assets.join(item_path(item)).is_file() => {
                    problems.push(format!("node {name:?}: item {item:?} not found"))
                }
                EffectFile::Warp(level, _) if !assets.join(level).is_file() => {
                    problems.push(format!("node {name:?}: warp level {level:?} not found"))
                }
                EffectFile::Learn(skill) if SkillId::from_key(skill).is_none() => {
                    problems.push(format!("node {name:?}: unknown skill {skill:?}"))
                }
                EffectFile::Equip(item) => match std::fs::read_to_string(assets.join(item_path(item))) {
                    Err(_) => problems.push(format!("node {name:?}: item {item:?} not found")),
                    Ok(text) if !text.contains("weapon:") => {
                        problems.push(format!("node {name:?}: Equip({item:?}) is not a weapon"))
                    }
                    Ok(_) => {}
                },
                EffectFile::ChangeJob(job, not_ready) => {
                    if Job::from_key(job).is_none() {
                        problems.push(format!("node {name:?}: unknown class {job:?}"));
                    }
                    if !exists(not_ready) {
                        problems.push(format!("node {name:?}: ChangeJob's node {not_ready:?} does not exist"));
                    }
                }
                EffectFile::TryJob(job) if Job::from_key(job).is_none() => {
                    problems.push(format!("node {name:?}: unknown class {job:?}"))
                }
                _ => {}
            }
        }
    }
    problems
}

/// The conversation on screen, if any. While it is open, the player can't move, attack or loot.
#[derive(Resource, Default)]
pub struct ActiveDialogue(pub Option<Talk>);

impl ActiveDialogue {
    pub fn is_open(&self) -> bool {
        self.0.is_some()
    }
}

/// Run condition: no conversation is open.
pub fn no_dialogue(active: Res<ActiveDialogue>) -> bool {
    !active.is_open()
}

#[derive(Debug, Clone, PartialEq)]
pub struct Talk {
    pub npc: Entity,
    pub npc_name: String,
    pub dialogue: Handle<Dialogue>,
    pub node: String,
    /// Highlighted menu choice.
    pub selected: usize,
    /// The node's effects have run.
    pub applied: bool,
}

impl Talk {
    pub fn new(npc: Entity, npc_name: &str, dialogue: Handle<Dialogue>, start: &str) -> Self {
        Self {
            npc,
            npc_name: npc_name.to_string(),
            dialogue,
            node: start.to_string(),
            selected: 0,
            applied: false,
        }
    }
}

/// Keys, buttons and clicks: confirm (Enter / Space / pad Cross or A / click), choose (up / down,
/// stick or D-pad), close (Esc / pad Circle or B). Runs after gameplay input, so a confirming
/// press never also attacks.
#[allow(clippy::too_many_arguments)]
pub fn dialogue_input(
    mut active: ResMut<ActiveDialogue>,
    dialogues: Res<Assets<Dialogue>>,
    items: Res<Assets<ItemDef>>,
    keys: Res<ButtonInput<KeyCode>>,
    buttons: Query<(&Interaction, &DialogueButton), Changed<Interaction>>,
    player: Single<
        (
            Entity,
            &ActionState<Action>,
            (&mut Health, &mut Sp, &mut Inventory, &Stats),
            (&mut Skills, &mut Equipment, &mut Progress),
        ),
        With<Player>,
    >,
    mut last_stick: Local<i32>,
    mut log: MessageWriter<LogMessage>,
    (mut go, mut leveled): (MessageWriter<GoToLevel>, MessageWriter<LeveledUp>),
) {
    // Work on a copy and write it back only when it changes, so the box is rebuilt only then.
    let Some(mut talk) = active.0.clone() else {
        *last_stick = 0;
        return;
    };
    let dialogue = dialogues.get(&talk.dialogue);
    let Some(node) = dialogue.and_then(|d| d.nodes.get(&talk.node)) else {
        active.0 = None;
        return;
    };
    let (entity, actions, (mut health, mut sp, mut inventory, stats), (mut skills, mut equipment, mut progress)) =
        player.into_inner();

    if !talk.applied {
        talk.applied = true;
        for effect in &node.effects {
            match effect {
                Effect::Heal => {
                    health.current = health.max;
                    sp.current = sp.max;
                    log.write(LogMessage::info("HP and SP fully restored."));
                }
                Effect::Learn(skill) => {
                    let name = skill.def().name;
                    if skills.learn(*skill) {
                        log.write(LogMessage::party(format!("You learned {name}! It is on your hotbar.")));
                    } else {
                        log.write(LogMessage::info(format!("You already know {name}.")));
                    }
                }
                Effect::Give(item, qty) => {
                    let Some(def) = items.get(item) else {
                        continue;
                    };
                    let capacity = inventory.capacity(stats);
                    match inventory.try_add(item, *qty, capacity, &items) {
                        Ok(()) => log.write(LogMessage::loot(format!("You got {} x {qty}", def.name))),
                        Err(_) => log.write(LogMessage::warn(
                            "You cannot carry more items because you are overweight.",
                        )),
                    };
                }
                Effect::Equip(item) => {
                    let Some(def) = items.get(item) else {
                        continue;
                    };
                    if let Some(weapon) = &def.weapon
                        && !progress.job.can_use(weapon.kind)
                    {
                        log.write(LogMessage::warn(format!(
                            "A {} can't fight with a {}.",
                            progress.job.name(),
                            weapon.kind.name().to_lowercase()
                        )));
                        continue;
                    }
                    let owned = inventory.stacks.iter().any(|stack| stack.item == *item);
                    let capacity = inventory.capacity(stats);
                    if !owned && inventory.try_add(item, 1, capacity, &items).is_err() {
                        log.write(LogMessage::warn(
                            "You cannot carry more items because you are overweight.",
                        ));
                        continue;
                    }
                    if equipment.weapon.as_ref() != Some(item) {
                        equipment.weapon = Some(item.clone());
                    }
                    log.write(LogMessage::loot(format!("You take the {} in hand.", def.name)));
                }
                Effect::ChangeJob(job, not_ready) => match progress.change_job(*job, &skills) {
                    Ok(()) => {
                        log.write(LogMessage::party(format!(
                            "You are now a {}! Learn its skills in the skill window (K).",
                            job.name()
                        )));
                        leveled.write(LeveledUp {
                            entity,
                            base: false,
                            job: true,
                        });
                        put_away_unusable(&mut equipment, *job, &items, &mut log);
                    }
                    Err(why) => {
                        log.write(LogMessage::warn(why));
                        talk.node = not_ready.clone();
                        talk.selected = 0;
                        talk.applied = false;
                        active.0 = Some(talk);
                        return;
                    }
                },
                Effect::TryJob(job) => {
                    progress.try_job(*job, &mut skills);
                    let points = progress.skill_points;
                    log.write(LogMessage::party(format!(
                        "Class trial: you are a {} (job level {}, {points} skill points to spend in the skill window, K).",
                        job.name(),
                        progress.job_level
                    )));
                    leveled.write(LeveledUp {
                        entity,
                        base: false,
                        job: true,
                    });
                    put_away_unusable(&mut equipment, *job, &items, &mut log);
                }
                Effect::Warp(level, cell) => {
                    go.write(GoToLevel {
                        path: level.clone(),
                        spawn: Some(*cell),
                    });
                    active.0 = None;
                    return;
                }
            }
        }
    }

    let choices = match &node.then {
        Then::Menu(choices) => choices.len(),
        _ => 1,
    };
    // Up / down on the move stick, D-pad or keys moves the highlight, once per push.
    let stick = actions.clamped_axis_pair(&Action::Move).y;
    let push = if stick > 0.5 || actions.pressed(&Action::ZoomIn) {
        1
    } else if stick < -0.5 || actions.pressed(&Action::ZoomOut) {
        -1
    } else {
        0
    };
    if push != *last_stick && push != 0 {
        talk.selected = (talk.selected as i32 - push).rem_euclid(choices as i32) as usize;
    }
    *last_stick = push;

    let mut confirm = keys.any_just_pressed([KeyCode::Enter, KeyCode::NumpadEnter, KeyCode::Space])
        || actions.just_pressed(&Action::Attack);
    for (interaction, button) in &buttons {
        if *interaction == Interaction::Pressed {
            talk.selected = button.0;
            confirm = true;
        }
    }
    if actions.just_pressed(&Action::ClearTarget) {
        active.0 = None;
        return;
    }
    if confirm {
        let has = |name: &str| dialogue.is_some_and(|d| d.nodes.contains_key(name));
        let next = match &node.then {
            Then::Next(next) => Some(next.clone()),
            Then::End => None,
            Then::Menu(choices) => choices
                .get(talk.selected)
                .map(|(_, target)| target.clone())
                .filter(|target| target != CLOSE || has(CLOSE)),
        };
        match next {
            Some(next) => {
                talk.node = next;
                talk.selected = 0;
                talk.applied = false;
            }
            None => {
                active.0 = None;
                return;
            }
        }
    }
    if active.0.as_ref() != Some(&talk) {
        active.0 = Some(talk);
    }
}

/// A new class puts away a weapon it can't use.
fn put_away_unusable(
    equipment: &mut Equipment,
    job: Job,
    items: &Assets<ItemDef>,
    log: &mut MessageWriter<LogMessage>,
) {
    if let Some(def) = equipment.weapon.as_ref().and_then(|w| items.get(w))
        && let Some(weapon) = &def.weapon
        && !job.can_use(weapon.kind)
    {
        log.write(LogMessage::info(format!(
            "A {} can't use the {}: you put it away.",
            job.name(),
            def.name
        )));
        equipment.weapon = None;
    }
}

/// A button in the dialogue box: the menu choice it picks (0 for Next / Close).
#[derive(Component)]
pub struct DialogueButton(pub usize);

#[derive(Component)]
pub struct DialogueBox;

const PANEL: Color = Color::srgba(0.06, 0.07, 0.1, 0.92);
const BUTTON: Color = Color::srgba(1.0, 1.0, 1.0, 0.07);
const BUTTON_SELECTED: Color = Color::srgba(0.45, 0.6, 1.0, 0.35);
const NAME_COLOR: Color = Color::srgb(0.55, 0.75, 1.0);

/// Rebuilds the box whenever the conversation moves on (or closes it).
pub fn show_dialogue(
    mut commands: Commands,
    active: Res<ActiveDialogue>,
    dialogues: Res<Assets<Dialogue>>,
    boxes: Query<Entity, With<DialogueBox>>,
    mut buttons: Query<(&DialogueButton, &Interaction, &mut BackgroundColor)>,
    (style, last): (Res<PadStyle>, Res<LastInput>),
) {
    if active.is_changed() || last.is_changed() {
        for entity in &boxes {
            commands.entity(entity).despawn();
        }
        if let Some(talk) = &active.0
            && let Some(node) = dialogues.get(&talk.dialogue).and_then(|d| d.nodes.get(&talk.node))
        {
            let pad = (*last == LastInput::Pad).then_some(*style);
            spawn_box(&mut commands, talk, node, pad);
        }
        return;
    }
    // Hover and keyboard highlight.
    let selected = active.0.as_ref().map_or(0, |t| t.selected);
    for (button, interaction, mut background) in &mut buttons {
        let lit = button.0 == selected || *interaction != Interaction::None;
        background.set_if_neq(BackgroundColor(if lit { BUTTON_SELECTED } else { BUTTON }));
    }
}

/// The line under the choices: the keys, or the pad's buttons if the pad is in use.
fn dialogue_hint(is_menu: bool, pad: Option<PadStyle>) -> String {
    let (confirm, close, choose) = match pad {
        Some(style) => {
            let [bottom, right, ..] = style.face();
            (bottom, right, "D-pad / left stick")
        }
        None => ("Enter", "Esc", "Up / Down"),
    };
    if is_menu {
        format!("{choose}: choose   {confirm}: confirm   {close}: close")
    } else {
        format!("{confirm}: continue   {close}: close")
    }
}

fn spawn_box(commands: &mut Commands, talk: &Talk, node: &DialogueNode, pad: Option<PadStyle>) {
    let choices: Vec<String> = match &node.then {
        Then::Menu(choices) => choices.iter().map(|(label, _)| label.clone()).collect(),
        Then::Next(_) => vec!["Next".into()],
        Then::End => vec!["Close".into()],
    };
    let is_menu = matches!(node.then, Then::Menu(_));
    let hint = dialogue_hint(is_menu, pad);
    commands
        .spawn((
            Name::new("Dialogue Box"),
            DialogueBox,
            // Over the windows and the labels that follow things in the world.
            GlobalZIndex(20),
            Node {
                position_type: PositionType::Absolute,
                width: Val::Percent(100.0),
                bottom: Val::Px(120.0),
                justify_content: JustifyContent::Center,
                ..default()
            },
        ))
        .with_children(|root| {
            root.spawn((
                BlocksWorldPointer,
                Node {
                    width: Val::Px(540.0),
                    flex_direction: FlexDirection::Column,
                    row_gap: Val::Px(8.0),
                    padding: UiRect::all(Val::Px(14.0)),
                    border: UiRect::all(Val::Px(1.0)),
                    border_radius: BorderRadius::all(Val::Px(6.0)),
                    ..default()
                },
                BackgroundColor(PANEL),
                BorderColor::all(Color::srgba(1.0, 1.0, 1.0, 0.2)),
            ))
            .with_children(|panel| {
                panel.spawn((
                    Text::new(format!("[{}]", talk.npc_name)),
                    TextFont::from_font_size(16.0),
                    TextColor(NAME_COLOR),
                ));
                panel.spawn((
                    Text::new(node.say.join("\n")),
                    TextFont::from_font_size(15.0),
                    TextColor(Color::srgb(0.95, 0.95, 0.92)),
                ));
                panel
                    .spawn(Node {
                        flex_direction: if is_menu {
                            FlexDirection::Column
                        } else {
                            FlexDirection::Row
                        },
                        justify_content: JustifyContent::FlexEnd,
                        row_gap: Val::Px(4.0),
                        margin: UiRect::top(Val::Px(4.0)),
                        ..default()
                    })
                    .with_children(|row| {
                        for (i, label) in choices.iter().enumerate() {
                            row.spawn((
                                DialogueButton(i),
                                Button,
                                Node {
                                    padding: UiRect::axes(Val::Px(12.0), Val::Px(5.0)),
                                    border_radius: BorderRadius::all(Val::Px(4.0)),
                                    ..default()
                                },
                                BackgroundColor(if i == talk.selected { BUTTON_SELECTED } else { BUTTON }),
                            ))
                            .with_child((
                                Text::new(label.clone()),
                                TextFont::from_font_size(14.0),
                                TextColor(Color::WHITE),
                            ));
                        }
                    });
                panel.spawn((
                    Text::new(hint),
                    TextFont::from_font_size(11.0),
                    TextColor(Color::srgba(1.0, 1.0, 1.0, 0.45)),
                ));
            });
        });
}
