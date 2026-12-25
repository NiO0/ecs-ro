//! NPC conversations: `assets/npcs/<id>.dialogue.ron`, shown RO-style in a box with the speaker's
//! name (and portrait), a few lines of text, then a Next / Close button or a menu of choices.
//! Nodes can heal the player, give and take items, teach skills, change their class, warp them to
//! another level or move the story on. Where a conversation starts and which choices it offers can
//! depend on what the player has done (see `story`).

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
use crate::progression::{ExpEarned, LeveledUp, Progress};
use crate::skills::{SkillId, Skills};
use crate::story::{CastMember, Condition, Facts, Library, Speakers, Story, all_hold};

/// A menu choice leading here ends the conversation (when no node has this name).
pub const CLOSE: &str = "close";

#[derive(Asset, TypePath, Debug)]
pub struct Dialogue {
    /// Who talks, by cast id; the NPC itself if none.
    pub speaker: Option<String>,
    pub start: String,
    /// Other nodes to start at, checked in this order as the conversation opens.
    pub starts: Vec<Start>,
    pub nodes: HashMap<String, DialogueNode>,
}

impl Dialogue {
    /// The node the conversation opens at.
    pub fn opening(&self, facts: &Facts) -> &str {
        let start = self.starts.iter().find(|start| all_hold(&start.when, facts));
        start.map_or(&self.start, |start| &start.node)
    }

    fn has(&self, node: &str) -> bool {
        self.nodes.contains_key(node)
    }

    /// The buttons under a node. A choice whose conditions don't hold isn't offered; if none is
    /// left, there's a Close button.
    fn answers(&self, node: &DialogueNode, facts: &Facts) -> Vec<Answer> {
        let answer = |label: &str, to: &str| Answer {
            label: label.into(),
            to: (to != CLOSE || self.has(CLOSE)).then(|| to.into()),
        };
        let mut answers: Vec<Answer> = match &node.then {
            Then::Next(next) => vec![Answer {
                label: "Next".into(),
                to: Some(next.clone()),
            }],
            Then::Menu(choices) => choices.iter().map(|(label, to)| answer(label, to)).collect(),
            Then::Choices(choices) => {
                let offered = choices.iter().filter(|choice| all_hold(&choice.when, facts));
                offered.map(|choice| answer(&choice.label, &choice.to)).collect()
            }
            Then::End => Vec::new(),
        };
        if answers.is_empty() {
            answers.push(Answer {
                label: "Close".into(),
                to: None,
            });
        }
        answers
    }
}

/// A node to start at when every condition holds.
#[derive(Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
pub struct Start {
    #[serde(default)]
    when: Vec<Condition>,
    node: String,
}

#[derive(Debug, Clone)]
pub struct DialogueNode {
    /// Who says this line, if not the one the conversation is with: a cast id, or "player".
    pub speaker: Option<String>,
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
    /// Choices that can have conditions.
    Choices(Vec<Choice>),
    /// A "Close" button.
    End,
}

#[derive(Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
pub struct Choice {
    label: String,
    to: String,
    /// Offered only when all of these hold.
    #[serde(default)]
    when: Vec<Condition>,
}

/// A button in the box: its label, and the node it leads to (none closes the box).
#[derive(Debug, Clone, PartialEq)]
pub struct Answer {
    pub label: String,
    pub to: Option<String>,
}

#[derive(Debug, Clone)]
pub enum Effect {
    /// Restore the player's HP and SP.
    Heal,
    /// Give the player items (if they can carry them).
    Give(Handle<ItemDef>, u32),
    /// Take items from the player (as many of them as they have).
    Take(Handle<ItemDef>, u32),
    /// Base and job EXP.
    Exp(u64, u64),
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
    /// Remember something about the player, for conditions.
    SetFlag(String),
    ClearFlag(String),
    /// Start a quest (once).
    StartQuest(String),
    /// Jump to a step of a quest.
    QuestStep(String, String),
    /// Finish a quest, with its rewards (once).
    FinishQuest(String),
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DialogueFile {
    /// Cast id (`assets/story/<id>.cast.ron`).
    #[serde(default)]
    speaker: Option<String>,
    start: String,
    #[serde(default)]
    starts: Vec<Start>,
    nodes: std::collections::HashMap<String, NodeFile>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NodeFile {
    /// Cast id, or "player".
    #[serde(default)]
    speaker: Option<String>,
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
    /// Item id and how many.
    Take(String, u32),
    /// Base and job EXP.
    Exp(u64, u64),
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
    SetFlag(String),
    ClearFlag(String),
    /// Quest id (`assets/story/<id>.quest.ron`).
    StartQuest(String),
    /// Quest id and step id.
    QuestStep(String, String),
    FinishQuest(String),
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
                        EffectFile::Take(item, qty) => Some(Effect::Take(load_context.load(item_path(&item)), qty)),
                        EffectFile::Exp(base, job) => Some(Effect::Exp(base, job)),
                        EffectFile::SetFlag(flag) => Some(Effect::SetFlag(flag)),
                        EffectFile::ClearFlag(flag) => Some(Effect::ClearFlag(flag)),
                        EffectFile::StartQuest(quest) => Some(Effect::StartQuest(quest)),
                        EffectFile::QuestStep(quest, step) => Some(Effect::QuestStep(quest, step)),
                        EffectFile::FinishQuest(quest) => Some(Effect::FinishQuest(quest)),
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
                        speaker: node.speaker,
                        say: node.say,
                        effects,
                        then: node.then,
                    },
                )
            })
            .collect();
        Ok(Dialogue {
            speaker: file.speaker,
            start: file.start,
            starts: file.starts,
            nodes,
        })
    }

    fn extensions(&self) -> &[&str] {
        &["dialogue.ron"]
    }
}

/// Checks a `.dialogue.ron`: the starts and every link lead to nodes, and the items, levels,
/// quests and people it names exist (see `crate::validate`).
pub fn validate(_path: &Path, text: &str, assets: &Path) -> Vec<String> {
    let file: DialogueFile = match ron::from_str(text) {
        Ok(file) => file,
        Err(e) => return vec![format!("does not parse: {e}")],
    };
    let library = Library::new(assets);
    let mut problems = Vec::new();
    let exists = |node: &str| file.nodes.contains_key(node);
    problems.extend(file.speaker.as_ref().and_then(|speaker| library.speaker(speaker)));
    if !exists(&file.start) {
        problems.push(format!("start node {:?} does not exist", file.start));
    }
    for Start { when, node } in &file.starts {
        if !exists(node) {
            problems.push(format!("start node {node:?} does not exist"));
        }
        let wrong = when.iter().filter_map(|condition| condition.problem(&library));
        problems.extend(wrong.map(|p| format!("start at {node:?}: {p}")));
    }
    let mut names: Vec<&String> = file.nodes.keys().collect();
    names.sort();
    for name in names {
        let node = &file.nodes[name];
        let speaker = node.speaker.as_ref().and_then(|speaker| library.speaker(speaker));
        problems.extend(speaker.map(|p| format!("node {name:?}: {p}")));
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
            Then::Choices(choices) if choices.is_empty() => problems.push(format!("node {name:?}: no choices")),
            Then::Choices(choices) => {
                for Choice { label, to, when } in choices {
                    if !exists(to) && to != CLOSE {
                        problems.push(format!("node {name:?}: choice {label:?} leads to missing node {to:?}"));
                    }
                    let wrong = when.iter().filter_map(|condition| condition.problem(&library));
                    problems.extend(wrong.map(|p| format!("node {name:?}: choice {label:?}: {p}")));
                }
            }
            _ => {}
        }
        for effect in &node.effects {
            let problem = match effect {
                EffectFile::Take(item, _) => library.item(item),
                EffectFile::StartQuest(quest) | EffectFile::FinishQuest(quest) => library.quest(quest),
                EffectFile::QuestStep(quest, step) => library.step(quest, step),
                EffectFile::SetFlag(flag) | EffectFile::ClearFlag(flag) if flag.is_empty() => {
                    Some("a flag without a name".into())
                }
                _ => None,
            };
            problems.extend(problem.map(|p| format!("node {name:?}: {p}")));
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
    /// None until `dialogue_input` has found out where the conversation starts.
    pub node: Option<String>,
    /// The node's effects have run, and its answers are known.
    pub applied: bool,
    /// The node's buttons, as they were offered when it came up: both the box and the input go by
    /// this list, so the one that's picked is the one that's shown.
    pub answers: Vec<Answer>,
    /// The highlighted answer.
    pub selected: usize,
}

impl Talk {
    pub fn new(npc: Entity, npc_name: &str, dialogue: Handle<Dialogue>) -> Self {
        Self {
            npc,
            npc_name: npc_name.to_string(),
            dialogue,
            node: None,
            applied: false,
            answers: Vec::new(),
            selected: 0,
        }
    }

    fn go_to(&mut self, node: String) {
        self.node = Some(node);
        self.applied = false;
        self.answers.clear();
        self.selected = 0;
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
    mut story: Story,
    (mut go, mut leveled): (MessageWriter<GoToLevel>, MessageWriter<LeveledUp>),
) {
    // Work on a copy and write it back only when it changes, so the box is rebuilt only then.
    let Some(mut talk) = active.0.clone() else {
        *last_stick = 0;
        return;
    };
    let Some(dialogue) = dialogues.get(&talk.dialogue) else {
        active.0 = None;
        return;
    };
    let (entity, actions, (mut health, mut sp, mut inventory, stats), (mut skills, mut equipment, mut progress)) =
        player.into_inner();

    if talk.node.is_none() {
        let facts = Facts {
            journal: &story.journal,
            carried: &|item| inventory.count_of(item),
            job: progress.job,
            level: stats.level,
        };
        talk.go_to(dialogue.opening(&facts).to_string());
    }
    let Some(node) = talk.node.as_ref().and_then(|name| dialogue.nodes.get(name)) else {
        active.0 = None;
        return;
    };

    if !talk.applied {
        talk.applied = true;
        for effect in &node.effects {
            match effect {
                Effect::Heal => {
                    health.current = health.max;
                    sp.current = sp.max;
                    story.log.write(LogMessage::info("HP and SP fully restored."));
                }
                Effect::Learn(skill) => {
                    let name = skill.def().name;
                    if skills.learn(*skill) {
                        story
                            .log
                            .write(LogMessage::party(format!("You learned {name}! It is on your hotbar.")));
                    } else {
                        story.log.write(LogMessage::info(format!("You already know {name}.")));
                    }
                }
                Effect::Give(item, qty) => {
                    let Some(def) = items.get(item) else {
                        continue;
                    };
                    let capacity = inventory.capacity(stats);
                    match inventory.try_add(item, *qty, capacity, &items) {
                        Ok(()) => story
                            .log
                            .write(LogMessage::loot(format!("You got {} x {qty}", def.name))),
                        Err(_) => story.log.write(LogMessage::warn(
                            "You cannot carry more items because you are overweight.",
                        )),
                    };
                }
                Effect::Take(item, qty) => {
                    let taken = inventory.take(item, *qty);
                    if equipment.weapon.as_ref() == Some(item) && !inventory.stacks.iter().any(|s| s.item == *item) {
                        equipment.weapon = None;
                    }
                    if taken > 0 {
                        let name = items.get(item).map_or("something", |def| &def.name);
                        story
                            .log
                            .write(LogMessage::info(format!("You hand over {name} x {taken}.")));
                    }
                }
                Effect::Exp(base, job) => {
                    story.exp.write(ExpEarned {
                        player: entity,
                        base: *base,
                        job: *job,
                    });
                }
                Effect::SetFlag(flag) => {
                    story.journal.flags.insert(flag.clone());
                }
                Effect::ClearFlag(flag) => {
                    story.journal.flags.remove(flag);
                }
                Effect::StartQuest(quest) => story.start(quest),
                Effect::QuestStep(quest, step) => story.step(quest, step),
                Effect::FinishQuest(quest) => story.finish(quest, entity),
                Effect::Equip(item) => {
                    let Some(def) = items.get(item) else {
                        continue;
                    };
                    if let Some(weapon) = &def.weapon
                        && !progress.job.can_use(weapon.kind)
                    {
                        story.log.write(LogMessage::warn(format!(
                            "A {} can't fight with a {}.",
                            progress.job.name(),
                            weapon.kind.name().to_lowercase()
                        )));
                        continue;
                    }
                    let owned = inventory.stacks.iter().any(|stack| stack.item == *item);
                    let capacity = inventory.capacity(stats);
                    if !owned && inventory.try_add(item, 1, capacity, &items).is_err() {
                        story.log.write(LogMessage::warn(
                            "You cannot carry more items because you are overweight.",
                        ));
                        continue;
                    }
                    if equipment.weapon.as_ref() != Some(item) {
                        equipment.weapon = Some(item.clone());
                    }
                    story
                        .log
                        .write(LogMessage::loot(format!("You take the {} in hand.", def.name)));
                }
                Effect::ChangeJob(job, not_ready) => match progress.change_job(*job, &skills) {
                    Ok(()) => {
                        story.log.write(LogMessage::party(format!(
                            "You are now a {}! Learn its skills in the skill window (K).",
                            job.name()
                        )));
                        leveled.write(LeveledUp {
                            entity,
                            base: false,
                            job: true,
                        });
                        put_away_unusable(&mut equipment, *job, &items, &mut story.log);
                    }
                    Err(why) => {
                        story.log.write(LogMessage::warn(why));
                        talk.go_to(not_ready.clone());
                        active.0 = Some(talk);
                        return;
                    }
                },
                Effect::TryJob(job) => {
                    progress.try_job(*job, &mut skills);
                    let points = progress.skill_points;
                    story.log.write(LogMessage::party(format!(
                        "Class trial: you are a {} (job level {}, {points} skill points to spend in the skill window, K).",
                        job.name(),
                        progress.job_level
                    )));
                    leveled.write(LeveledUp {
                        entity,
                        base: false,
                        job: true,
                    });
                    put_away_unusable(&mut equipment, *job, &items, &mut story.log);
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
        // After the effects, which can change what there is to choose from.
        let facts = Facts {
            journal: &story.journal,
            carried: &|item| inventory.count_of(item),
            job: progress.job,
            level: stats.level,
        };
        talk.answers = dialogue.answers(node, &facts);
    }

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
        talk.selected = (talk.selected as i32 - push).rem_euclid(talk.answers.len() as i32) as usize;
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
        match talk.answers.get(talk.selected).and_then(|answer| answer.to.clone()) {
            Some(next) => talk.go_to(next),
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

/// A button in the dialogue box: the answer it picks.
#[derive(Component)]
pub struct DialogueButton(pub usize);

#[derive(Component)]
pub struct DialogueBox;

const PANEL: Color = Color::srgba(0.06, 0.07, 0.1, 0.92);
const BUTTON: Color = Color::srgba(1.0, 1.0, 1.0, 0.07);
const BUTTON_SELECTED: Color = Color::srgba(0.45, 0.6, 1.0, 0.35);
const NAME_COLOR: Color = Color::srgb(0.55, 0.75, 1.0);

/// Rebuilds the box whenever the conversation moves on (or closes it).
#[allow(clippy::too_many_arguments)]
pub fn show_dialogue(
    mut commands: Commands,
    active: Res<ActiveDialogue>,
    dialogues: Res<Assets<Dialogue>>,
    speakers: Speakers,
    mut recast: MessageReader<AssetEvent<CastMember>>,
    boxes: Query<Entity, With<DialogueBox>>,
    mut buttons: Query<(&DialogueButton, &Interaction, &mut BackgroundColor)>,
    (style, last): (Res<PadStyle>, Res<LastInput>),
) {
    // The node just reached hasn't got its answers yet: the box follows with the next frame.
    if active.0.as_ref().is_some_and(|talk| !talk.applied) {
        return;
    }
    let recast = recast.read().count() > 0;
    if active.is_changed() || last.is_changed() || recast {
        for entity in &boxes {
            commands.entity(entity).despawn();
        }
        if let Some(talk) = &active.0
            && let Some(dialogue) = dialogues.get(&talk.dialogue)
            && let Some(node) = talk.node.as_ref().and_then(|name| dialogue.nodes.get(name))
        {
            let speaker = node.speaker.as_ref().or(dialogue.speaker.as_ref());
            let speaker = speakers.find(speaker, &talk.npc_name);
            let pad = (*last == LastInput::Pad).then_some(*style);
            spawn_box(&mut commands, talk, node, &speaker, pad);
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

/// A portrait's size in the box (px); a picture of another shape keeps its proportions.
const PORTRAIT: f32 = 112.0;

fn spawn_box(commands: &mut Commands, talk: &Talk, node: &DialogueNode, speaker: &CastMember, pad: Option<PadStyle>) {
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
                    column_gap: Val::Px(14.0),
                    padding: UiRect::all(Val::Px(14.0)),
                    border: UiRect::all(Val::Px(1.0)),
                    border_radius: BorderRadius::all(Val::Px(6.0)),
                    ..default()
                },
                BackgroundColor(PANEL),
                BorderColor::all(Color::srgba(1.0, 1.0, 1.0, 0.2)),
            ))
            .with_children(|panel| {
                if let Some(portrait) = &speaker.portrait {
                    panel.spawn((
                        ImageNode::new(portrait.clone()),
                        Node {
                            width: Val::Px(PORTRAIT),
                            flex_shrink: 0.0,
                            align_self: AlignSelf::FlexStart,
                            ..default()
                        },
                    ));
                }
                panel
                    .spawn(Node {
                        flex_direction: FlexDirection::Column,
                        flex_grow: 1.0,
                        flex_basis: Val::Px(0.0),
                        row_gap: Val::Px(8.0),
                        ..default()
                    })
                    .with_children(|lines| spawn_lines(lines, talk, node, speaker, pad));
            });
        });
}

/// What's in the box beside the portrait: the name, the text, the answers and the keys.
fn spawn_lines(
    lines: &mut ChildSpawnerCommands,
    talk: &Talk,
    node: &DialogueNode,
    speaker: &CastMember,
    pad: Option<PadStyle>,
) {
    let is_menu = matches!(node.then, Then::Menu(_) | Then::Choices(_));
    lines
        .spawn(Node {
            align_items: AlignItems::Baseline,
            column_gap: Val::Px(10.0),
            ..default()
        })
        .with_children(|row| {
            row.spawn((
                Text::new(format!("[{}]", speaker.name)),
                TextFont::from_font_size(16.0),
                TextColor(NAME_COLOR),
            ));
            if let Some(title) = &speaker.title {
                row.spawn((
                    Text::new(title),
                    TextFont::from_font_size(12.0),
                    TextColor(Color::srgba(1.0, 1.0, 1.0, 0.5)),
                ));
            }
        });
    lines.spawn((
        Text::new(node.say.join("\n")),
        TextFont::from_font_size(15.0),
        TextColor(Color::srgb(0.95, 0.95, 0.92)),
    ));
    lines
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
            for (i, answer) in talk.answers.iter().enumerate() {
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
                    Text::new(&answer.label),
                    TextFont::from_font_size(14.0),
                    TextColor(Color::WHITE),
                ));
            }
        });
    lines.spawn((
        Text::new(dialogue_hint(is_menu, pad)),
        TextFont::from_font_size(11.0),
        TextColor(Color::srgba(1.0, 1.0, 1.0, 0.45)),
    ));
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::story::{Journal, QuestState};

    /// A dialogue file as the game holds it (without effects, which need the asset server).
    fn read(text: &str) -> Dialogue {
        let file: DialogueFile = ron::from_str(text).unwrap();
        let node = |(name, node): (String, NodeFile)| {
            let node = DialogueNode {
                speaker: node.speaker,
                say: node.say,
                effects: Vec::new(),
                then: node.then,
            };
            (name, node)
        };
        Dialogue {
            speaker: file.speaker,
            start: file.start,
            starts: file.starts,
            nodes: file.nodes.into_iter().map(node).collect(),
        }
    }

    const STORY: &str = r#"(
        speaker: Some("smith"),
        start: "hello",
        starts: [
            (when: [QuestDone("blade")], node: "thanks"),
            (when: [QuestAt("blade", "return"), HasItem("sword", 1)], node: "found"),
            (when: [QuestActive("blade")], node: "waiting"),
        ],
        nodes: {
            "hello": (say: ["Hello."], then: Choices([
                (label: "I'll help.", to: "waiting", when: [Not(QuestStarted("blade"))]),
                (label: "A mage?", to: "waiting", when: [Job("mage"), BaseLevel(10)]),
                (label: "Goodbye.", to: "close"),
            ])),
            "waiting": (speaker: Some("player"), say: ["Soon."], then: Choices([
                (label: "Here.", to: "found", when: [Flag("found")]),
            ])),
            "found": (say: ["You found it!"], effects: [Take("sword", 1), FinishQuest("blade")], then: Next("thanks")),
            "thanks": (say: ["Thanks."], then: End),
        },
    )"#;

    fn with(journal: &Journal, job: Job, swords: u32, check: impl FnOnce(&Facts)) {
        check(&Facts {
            journal,
            carried: &|item| if item == "items/sword.item.ron" { swords } else { 0 },
            job,
            level: 12,
        });
    }

    fn journal(quest: Option<QuestState>) -> Journal {
        Journal {
            quests: quest.map(|state| ("blade".to_string(), state)).into_iter().collect(),
            ..default()
        }
    }

    #[test]
    fn a_conversation_opens_where_the_story_is() {
        let dialogue = read(STORY);
        let opening = |quest, swords| {
            let mut node = String::new();
            with(&journal(quest), Job::Novice, swords, |facts| {
                node = dialogue.opening(facts).into()
            });
            node
        };
        assert_eq!(opening(None, 0), "hello");
        assert_eq!(opening(Some(QuestState::at("hunt", 0)), 0), "waiting");
        assert_eq!(opening(Some(QuestState::at("return", 0)), 1), "found");
        assert_eq!(
            opening(Some(QuestState::at("return", 0)), 0),
            "waiting",
            "every condition counts"
        );
        assert_eq!(
            opening(Some(QuestState::finished()), 0),
            "thanks",
            "the first that holds wins"
        );
    }

    #[test]
    fn hidden_choices_leave_no_gaps() {
        let dialogue = read(STORY);
        let answers = |node: &str, quest, job| {
            let mut answers = Vec::new();
            with(&journal(quest), job, 0, |facts| {
                answers = dialogue.answers(&dialogue.nodes[node], facts);
            });
            let to = |a: Answer| (a.label, a.to.unwrap_or("-".into()));
            answers.into_iter().map(to).collect::<Vec<_>>()
        };
        let list = |pairs: &[(&str, &str)]| -> Vec<(String, String)> {
            pairs.iter().map(|(a, b)| (a.to_string(), b.to_string())).collect()
        };
        let help = ("I'll help.", "waiting");
        assert_eq!(answers("hello", None, Job::Thief), list(&[help, ("Goodbye.", "-")]));
        let busy = Some(QuestState::at("hunt", 0));
        // What's shown is what's picked: the second button is Goodbye now.
        assert_eq!(
            answers("hello", busy, Job::Mage),
            list(&[("A mage?", "waiting"), ("Goodbye.", "-")])
        );
        assert_eq!(
            answers("waiting", None, Job::Mage),
            list(&[("Close", "-")]),
            "none left"
        );
        assert_eq!(answers("found", None, Job::Mage), list(&[("Next", "thanks")]));
        assert_eq!(answers("thanks", None, Job::Mage), list(&[("Close", "-")]));
    }

    #[test]
    fn files_from_before_the_story_mean_the_same() {
        let dialogue = read(
            r#"(start: "hello", nodes: {
                "hello": (say: ["Hi."], effects: [Heal, Give("jellopy", 1)], then: Menu([("Shop", "shop"), ("Bye", "close")])),
                "shop": (say: ["Closed."], then: Menu([("Leave", "close"), ("Back", "hello")])),
            })"#,
        );
        assert!(dialogue.speaker.is_none() && dialogue.starts.is_empty());
        with(&Journal::default(), Job::Novice, 0, |facts| {
            assert_eq!(dialogue.opening(facts), "hello");
            let to = |node: &str| -> Vec<_> {
                let answers = dialogue.answers(&dialogue.nodes[node], facts);
                answers.into_iter().map(|answer| answer.to).collect()
            };
            assert_eq!(to("hello"), [Some("shop".to_string()), None]);
            assert_eq!(to("shop"), [None, Some("hello".to_string())]);
        });
        // A node named "close" is a node like any other.
        let named = read(
            r#"(start: "a", nodes: {
            "a": (say: [], then: Menu([("Bye", "close")])), "close": (say: ["Bye."], then: End)})"#,
        );
        with(&Journal::default(), Job::Novice, 0, |facts| {
            assert_eq!(named.answers(&named.nodes["a"], facts)[0].to.as_deref(), Some("close"));
        });
    }

    #[test]
    fn mistakes_in_the_story_are_reported() {
        let text = r#"(
            speaker: Some("nobody"), start: "a",
            starts: [(when: [QuestDone("no_quest")], node: "gone"), (when: [Not(Job("king"))], node: "a")],
            nodes: {"a": (
                speaker: Some("ghost"), say: ["A"],
                effects: [StartQuest("no_quest"), QuestStep("no_quest", "b"), Take("moon_hat", 1), SetFlag("")],
                then: Choices([(label: "Go", to: "nowhere", when: [HasItem("moon_hat", 1)])]),
            ), "b": (speaker: Some("player"), say: ["B"], then: Choices([]))},
        )"#;
        let problems = validate(Path::new("a.dialogue.ron"), text, Path::new("assets")).join("\n");
        for expected in [
            "speaker \"nobody\" not found",
            "start node \"gone\" does not exist",
            "start at \"gone\": quest \"no_quest\" not found",
            "start at \"a\": unknown class \"king\"",
            "node \"a\": speaker \"ghost\" not found",
            "node \"a\": quest \"no_quest\" not found",
            "node \"a\": item \"moon_hat\" not found",
            "node \"a\": a flag without a name",
            "choice \"Go\" leads to missing node \"nowhere\"",
            "choice \"Go\": item \"moon_hat\" not found",
            "node \"b\": no choices",
        ] {
            assert!(problems.contains(expected), "missing {expected:?} in:\n{problems}");
        }
        assert!(!problems.contains("player"), "{problems}");
    }
}
