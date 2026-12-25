//! The story: who's in it (`assets/story/<id>.cast.ron`), its quests (`<id>.quest.ron`) and what
//! the player has done in it so far (the [`Journal`]). Dialogues read the journal to decide what
//! to say and offer (`condition`), and write to it with their effects; quests also move on by
//! themselves when the player has defeated, gathered or reached what a step asks for. `ui` shows
//! it all: the quest log (J), the tracker and the notices.
//!
//! The journal belongs to this game's player and is saved with the character. In co-op everyone
//! has their own; a kill counts for whoever hurt the monster, as in the Monster Notes.
//!
//! To start in the middle of a story (such runs are never saved):
//! - `--flags "met_guide,saw_ruins"` sets flags;
//! - `--quest "jellopy_run:return"` puts a quest at a step (without one: its first; `:done`:
//!   finished). Several can be given, with commas;
//! - `--talk Guide` opens that NPC's conversation, however far away it stands.

mod cast;
mod check;
mod condition;
mod quest;
mod ui;

use std::collections::{BTreeMap, BTreeSet};

use bevy::ecs::system::SystemParam;
use bevy::platform::collections::{HashMap, HashSet};
use bevy::prelude::*;
use serde::{Deserialize, Serialize};

pub use cast::{CastMember, validate as validate_cast};
pub use check::Library;
pub use condition::{Condition, Facts, all_hold};
pub use quest::{Goal, Quest, validate as validate_quest};
pub use ui::TrackerShown;

use crate::args;
use crate::asset_folder::asset_folder;
use crate::bestiary::Slain;
use crate::combat::{DisplayName, Stats};
use crate::level::CurrentLevel;
use crate::loot::{Inventory, ItemDef};
use crate::message_log::LogMessage;
use crate::movement::SimPosition;
use crate::net::game_file;
use crate::npc::dialogue::Dialogue;
use crate::player::Player;
use crate::progression::ExpEarned;

pub struct StoryPlugin;

impl Plugin for StoryPlugin {
    fn build(&self, app: &mut App) {
        app.init_asset::<CastMember>()
            .init_asset_loader::<cast::CastLoader>()
            .init_asset::<Quest>()
            .init_asset_loader::<quest::QuestLoader>()
            .init_resource::<StoryFiles>()
            .init_resource::<Journal>()
            .init_resource::<StorySetUp>()
            .add_message::<QuestNews>()
            .add_plugins(ui::StoryUiPlugin)
            .add_systems(Startup, find_story_files)
            .add_systems(
                Update,
                (
                    find_story_files.run_if(on_message::<AssetEvent<Dialogue>>),
                    set_up_story.run_if(|set_up: Res<StorySetUp>| !set_up.0),
                )
                    .chain()
                    .in_set(StorySystems),
            )
            .add_systems(
                Update,
                (follow_goals, hand_over).chain().after(crate::npc::GameplayInput),
            );
    }
}

/// Flags that set up a moment of the story; runs with them aren't saved (see `save`).
pub const STORY_FLAGS: [&str; 3] = ["--flags", "--quest", "--talk"];

/// The story's files are found and the [`STORY_FLAGS`] are carried out.
#[derive(SystemSet, Debug, Clone, PartialEq, Eq, Hash)]
pub struct StorySystems;

/// The cast and the quests, by id (the file's name).
#[derive(Resource, Default)]
pub struct StoryFiles {
    cast: HashMap<String, Handle<CastMember>>,
    quests: BTreeMap<String, Handle<Quest>>,
}

impl StoryFiles {
    /// Every file has been read, or has turned out to be broken.
    fn settled(&self, server: &AssetServer) -> bool {
        let settled = |id| server.get_load_state(id).is_none_or(|s| s.is_loaded() || s.is_failed());
        self.cast.values().all(|h| settled(h.id().untyped())) && self.quests.values().all(|h| settled(h.id().untyped()))
    }
}

/// Looks for the story's files: as the game starts, and whenever a dialogue changes, since a
/// conversation written while the game runs may talk about a new quest.
fn find_story_files(mut files: ResMut<StoryFiles>, server: Res<AssetServer>) {
    let Ok(folder) = std::fs::read_dir(asset_folder().join("story")) else {
        return;
    };
    for file in folder.flatten() {
        let name = file.file_name().to_string_lossy().into_owned();
        if let Some(id) = name.strip_suffix(".cast.ron") {
            if !files.cast.contains_key(id) {
                files.cast.insert(id.into(), server.load(cast::cast_path(id)));
            }
        } else if let Some(id) = name.strip_suffix(".quest.ron")
            && !files.quests.contains_key(id)
        {
            files.quests.insert(id.into(), server.load(quest::quest_path(id)));
        }
    }
}

/// How far the player is with a quest.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct QuestState {
    /// The step it's at, by id; empty when it's done.
    pub step: String,
    /// Monsters defeated for this step.
    pub count: u32,
    pub done: bool,
}

impl QuestState {
    pub fn at(step: &str, count: u32) -> Self {
        Self {
            step: step.into(),
            count,
            done: false,
        }
    }

    pub fn finished() -> Self {
        Self {
            done: true,
            ..default()
        }
    }
}

/// What the player has done in the story.
#[derive(Resource, Clone, Debug, Default, PartialEq)]
pub struct Journal {
    pub flags: BTreeSet<String>,
    /// Quests started, by id. One that this version of the game doesn't have (or whose step it
    /// doesn't have) waits here untouched.
    pub quests: BTreeMap<String, QuestState>,
    /// Quest rewards still to be handed over: item files and how many of each. They wait here
    /// until the bag has room, so none is ever lost.
    pub owed: Vec<(String, u32)>,
}

impl Journal {
    /// Active or done.
    pub fn started(&self, quest: &str) -> bool {
        self.quests.contains_key(quest)
    }

    pub fn active(&self, quest: &str) -> bool {
        self.quests.get(quest).is_some_and(|q| !q.done)
    }

    pub fn at(&self, quest: &str, step: &str) -> bool {
        self.quests.get(quest).is_some_and(|q| !q.done && q.step == step)
    }

    pub fn done(&self, quest: &str) -> bool {
        self.quests.get(quest).is_some_and(|q| q.done)
    }

    /// Puts a quest at a step, starting it if need be; none if it's there already, or done.
    fn go_to(&mut self, id: &str, step: &str) -> Option<NewsKind> {
        let news = match self.quests.get(id) {
            None => NewsKind::Started,
            Some(q) if !q.done && q.step != step => NewsKind::Moved,
            Some(_) => return None,
        };
        self.quests.insert(id.into(), QuestState::at(step, 0));
        Some(news)
    }

    /// Finishes a quest; false if it was done already, so its rewards are given only once.
    fn finish(&mut self, id: &str) -> bool {
        if self.done(id) {
            return false;
        }
        self.quests.insert(id.into(), QuestState::finished());
        true
    }

    fn owe(&mut self, item: &str, qty: u32) {
        match self.owed.iter_mut().find(|(owed, _)| owed == item) {
            Some((_, owed)) => *owed += qty,
            None => self.owed.push((item.into(), qty)),
        }
    }

    /// The player defeated a monster (its file): one more for every quest that asks for it now.
    fn count_kill<'a>(&mut self, mob: &str, quest: impl Fn(&str) -> Option<&'a Quest>) {
        for (id, state) in self.quests.iter_mut().filter(|(_, state)| !state.done) {
            if let Some(quest) = quest(id)
                && let Some(Goal::Kill(wanted, n)) = quest.step(&state.step).map(|s| &s.goal)
                && wanted == mob
            {
                state.count = (state.count + 1).min(*n);
            }
        }
    }
}

/// Finds out who a line in a conversation is from.
#[derive(SystemParam)]
pub struct Speakers<'w, 's> {
    files: Res<'w, StoryFiles>,
    cast: Res<'w, Assets<CastMember>>,
    player: Query<'w, 's, &'static DisplayName, With<Player>>,
}

impl Speakers<'_, '_> {
    /// `speaker` is a cast id or "player"; without one (or one that isn't there) it's the NPC the
    /// player talks to.
    pub fn find(&self, speaker: Option<&String>, npc: &str) -> CastMember {
        let just = |name: &str| CastMember {
            name: name.into(),
            title: None,
            portrait: None,
        };
        let found = match speaker.map(String::as_str) {
            Some(cast::PLAYER) => self.player.iter().next().map(|name| just(&name.0)),
            Some(id) => self.files.cast.get(id).and_then(|c| self.cast.get(c)).cloned(),
            None => None,
        };
        found.unwrap_or_else(|| just(npc))
    }
}

/// Something happened with a quest, for the notices.
#[derive(Message, Clone, Debug, PartialEq)]
pub struct QuestNews {
    pub kind: NewsKind,
    /// The quest's name.
    pub quest: String,
    /// What to do next (nothing when it's done).
    pub text: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NewsKind {
    Started,
    Moved,
    Done,
}

/// The story as other systems read and change it.
#[derive(SystemParam)]
pub struct Story<'w> {
    pub journal: ResMut<'w, Journal>,
    files: Res<'w, StoryFiles>,
    quests: Res<'w, Assets<Quest>>,
    news: MessageWriter<'w, QuestNews>,
    pub exp: MessageWriter<'w, ExpEarned>,
    pub log: MessageWriter<'w, LogMessage>,
}

impl Story<'_> {
    fn quest(&self, id: &str) -> Option<Quest> {
        let quest = self.files.quests.get(id).and_then(|q| self.quests.get(q));
        quest.cloned()
    }

    /// For what a dialogue asks for: a missing quest is a mistake in it.
    fn quest_or_warn(&self, id: &str) -> Option<Quest> {
        let quest = self.quest(id);
        if quest.is_none() {
            warn!("There's no quest {id:?} (or its file is broken)");
        }
        quest
    }

    /// Starts a quest at its first step, unless it was started before.
    pub fn start(&mut self, id: &str) {
        if !self.journal.started(id)
            && let Some(quest) = self.quest_or_warn(id)
        {
            self.go_to(id, &quest, &quest.steps[0].id);
        }
    }

    /// Jumps to a step of a quest that isn't done, starting it if need be.
    pub fn step(&mut self, id: &str, step: &str) {
        if let Some(quest) = self.quest_or_warn(id) {
            if quest.step(step).is_some() {
                self.go_to(id, &quest, step);
            } else {
                warn!("Quest {id:?} has no step {step:?}");
            }
        }
    }

    /// Finishes a quest and gives its rewards, once.
    pub fn finish(&mut self, id: &str, player: Entity) {
        if let Some(quest) = self.quest_or_warn(id) {
            self.complete(id, &quest, player);
        }
    }

    fn go_to(&mut self, id: &str, quest: &Quest, step: &str) {
        let Some(kind) = self.journal.go_to(id, step) else {
            return;
        };
        let text = quest.step(step).map(|s| s.text.clone()).unwrap_or_default();
        self.log.write(LogMessage::party(match kind {
            NewsKind::Started => format!("New quest: {} (quest log: J)", quest.name),
            _ => format!("{}: {text}", quest.name),
        }));
        self.news.write(QuestNews {
            kind,
            quest: quest.name.clone(),
            text,
        });
    }

    fn complete(&mut self, id: &str, quest: &Quest, player: Entity) {
        if !self.journal.finish(id) {
            return;
        }
        self.log
            .write(LogMessage::party(format!("Quest complete: {}!", quest.name)));
        self.news.write(QuestNews {
            kind: NewsKind::Done,
            quest: quest.name.clone(),
            text: String::new(),
        });
        let (base, job) = quest.exp();
        if (base, job) != (0, 0) {
            self.exp.write(ExpEarned { player, base, job });
        }
        for (item, qty) in quest.items() {
            self.journal.owe(item, qty);
        }
    }

    /// The step after this one, or the end.
    fn move_on(&mut self, id: &str, quest: &Quest, player: Entity) {
        let here = &self.journal.quests[id].step;
        match quest.after(here).map(|next| next.id.clone()) {
            Some(next) => self.go_to(id, quest, &next),
            None => self.complete(id, quest, player),
        }
    }
}

/// Where things stand for the goals that are met without talking to anyone.
struct Whereabouts<'a> {
    bag: &'a Inventory,
    level: Option<String>,
    position: Vec2,
}

impl Whereabouts<'_> {
    fn meets(&self, goal: &Goal, count: u32) -> bool {
        match goal {
            Goal::Talk => false,
            Goal::Kill(_, n) => count >= *n,
            Goal::Collect(item, n) => self.bag.count_of(item) >= *n,
            Goal::Reach { level, at, radius } => {
                self.level.as_deref() == Some(level.as_str()) && self.position.distance(*at) <= *radius
            }
        }
    }
}

/// Counts kills, and moves each quest on when its step's goal is met. The next step may be met
/// already (the items are in the bag), so it goes on until one isn't.
fn follow_goals(
    mut story: Story,
    mut slain: MessageReader<Slain>,
    current: Res<CurrentLevel>,
    player: Single<(Entity, &SimPosition, &Inventory), With<Player>>,
) {
    let (player, position, bag) = *player;
    for Slain(mob) in slain.read() {
        let Some(mob) = mob.path().map(|p| p.to_string()) else {
            continue;
        };
        let Story {
            journal, files, quests, ..
        } = &mut story;
        journal.count_kill(&mob, |id| files.quests.get(id).and_then(|q| quests.get(q)));
    }
    if !story.journal.quests.values().any(|state| !state.done) {
        return;
    }
    let here = Whereabouts {
        bag,
        level: (!current.switching()).then(|| current.path()).flatten(),
        position: position.current,
    };
    let active = |(id, state): (&String, &QuestState)| (!state.done).then(|| id.clone());
    let active: Vec<String> = story.journal.quests.iter().filter_map(active).collect();
    for id in active {
        let Some(quest) = story.quest(&id) else {
            continue;
        };
        for _ in 0..quest.steps.len() {
            let state = &story.journal.quests[&id];
            let met = |step: &quest::Step| here.meets(&step.goal, state.count);
            if state.done || !quest.step(&state.step).is_some_and(met) {
                break;
            }
            story.move_on(&id, &quest, player);
        }
    }
}

/// Hands over rewards as soon as the player can carry them.
fn hand_over(
    mut journal: ResMut<Journal>,
    server: Res<AssetServer>,
    items: Res<Assets<ItemDef>>,
    player: Single<(&mut Inventory, &Stats), With<Player>>,
    // Rewards on their way; none for an item this version of the game doesn't have.
    mut coming: Local<HashMap<String, Option<Handle<ItemDef>>>>,
    mut told: Local<HashSet<String>>,
    mut log: MessageWriter<LogMessage>,
) {
    if journal.owed.is_empty() {
        coming.clear();
        told.clear();
        return;
    }
    let (mut bag, stats) = player.into_inner();
    let mut handed_over = Vec::new();
    for (path, qty) in &journal.owed {
        let item = coming.entry(path.clone()).or_insert_with(|| {
            let known = game_file(path, "items/", ".item.ron") && asset_folder().join(path).is_file();
            known.then(|| server.load(path.clone()))
        });
        let Some((item, def)) = item.as_ref().and_then(|item| Some((item, items.get(item)?))) else {
            continue;
        };
        let capacity = bag.capacity(stats);
        if bag.fits(item, *qty, capacity, &items) && bag.try_add(item, *qty, capacity, &items).is_ok() {
            log.write(LogMessage::loot(format!("You got {} x {qty}", def.name)));
            handed_over.push(path.clone());
        } else if told.insert(path.clone()) {
            log.write(LogMessage::warn(format!(
                "You can't carry your reward, {} x {qty}: it's yours as soon as your bag has room.",
                def.name
            )));
        }
    }
    if !handed_over.is_empty() {
        journal.owed.retain(|(path, _)| !handed_over.contains(path));
        told.retain(|path| !handed_over.contains(path));
    }
}

/// The [`STORY_FLAGS`] that change the journal have been carried out (or there are none).
#[derive(Resource, Default)]
pub struct StorySetUp(pub bool);

/// `--flags` and `--quest`, once the files are read.
fn set_up_story(
    mut set_up: ResMut<StorySetUp>,
    mut journal: ResMut<Journal>,
    files: Res<StoryFiles>,
    quests: Res<Assets<Quest>>,
    server: Res<AssetServer>,
) {
    if STORY_FLAGS.iter().any(|flag| args::has(flag)) {
        if !files.settled(&server) {
            return;
        }
        let list = |flag| args::value(flag).unwrap_or_default();
        let flags = list("--flags");
        let flags = flags.split(',').map(str::trim).filter(|f| !f.is_empty());
        journal.flags.extend(flags.map(String::from));
        for wanted in list("--quest").split(',').map(str::trim).filter(|q| !q.is_empty()) {
            let (id, step) = wanted.split_once(':').unwrap_or((wanted, ""));
            let Some(quest) = files.quests.get(id).and_then(|q| quests.get(q)) else {
                warn!("--quest {wanted}: there's no assets/story/{id}.quest.ron, or it's broken");
                continue;
            };
            let state = if step.is_empty() {
                QuestState::at(&quest.steps[0].id, 0)
            } else if quest.step(step).is_some() {
                QuestState::at(step, 0)
            } else if step == "done" {
                QuestState::finished()
            } else {
                let steps: Vec<&str> = quest.steps.iter().map(|s| s.id.as_str()).collect();
                warn!("--quest {wanted}: no such step (it has {}, and done)", steps.join(", "));
                continue;
            };
            journal.quests.insert(id.into(), state);
        }
    }
    set_up.0 = true;
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::loot::ItemStack;
    use crate::mobs::MobDef;
    use crate::player::START_STATS;

    const HUNT: &str = r#"(
        name: "The Hunt",
        summary: "Things to do.",
        steps: [
            (id: "hunt", text: "Defeat 2 Drops", goal: Kill("drops", 2)),
            (id: "gather", text: "Gather 3 Jellopy", goal: Collect("jellopy", 3)),
            (id: "go", text: "Go to the well", goal: Reach("levels/a/a.level.ron", (10, -4), 2)),
            (id: "tell", text: "Tell the Guide", goal: Talk),
        ],
        rewards: [Give("sword", 1), Exp(50, 20), Give("jellopy", 2), Exp(5, 0)],
    )"#;

    fn quest() -> Quest {
        quest::parse(HUNT).unwrap()
    }

    /// A game with the quest "hunt" and a player, but no files: items and monsters are only names.
    fn app() -> App {
        let mut app = App::new();
        app.add_plugins((MinimalPlugins, AssetPlugin::default()))
            .init_asset::<ItemDef>()
            .init_asset::<MobDef>()
            .init_asset::<Quest>()
            .init_resource::<StoryFiles>()
            .init_resource::<Journal>()
            .init_resource::<CurrentLevel>()
            .add_message::<QuestNews>()
            .add_message::<ExpEarned>()
            .add_message::<LogMessage>()
            .add_message::<Slain>()
            .add_systems(Update, (follow_goals, hand_over).chain());
        let quest = app.world_mut().resource_mut::<Assets<Quest>>().add(quest());
        let mut files = app.world_mut().resource_mut::<StoryFiles>();
        files.quests.insert("hunt".into(), quest);
        app.world_mut().spawn((
            Player,
            START_STATS,
            Inventory::default(),
            SimPosition::at(Vec2::new(0.5, 0.5)),
        ));
        app
    }

    /// Runs `change` as a dialogue would.
    fn tell(app: &mut App, change: impl Fn(&mut Story, Entity) + Send + Sync + 'static) {
        use bevy::ecs::system::RunSystemOnce;
        app.world_mut()
            .run_system_once(move |mut story: Story, player: Single<Entity, With<Player>>| {
                change(&mut story, *player);
            })
            .unwrap();
    }

    fn slay(app: &mut App, mob: &str) {
        let mob = app
            .world()
            .resource::<AssetServer>()
            .load(crate::level::def::mob_path(mob));
        app.world_mut().write_message(Slain(mob));
        app.update();
    }

    fn put_in_bag(app: &mut App, item: &str, qty: u32) {
        let item = app.world().resource::<AssetServer>().load(crate::loot::item_path(item));
        let mut bags = app.world_mut().query::<&mut Inventory>();
        let mut bag = bags.single_mut(app.world_mut()).unwrap();
        bag.stacks.push(ItemStack { item, qty });
    }

    fn state(app: &App) -> QuestState {
        app.world().resource::<Journal>().quests["hunt"].clone()
    }

    fn earned(app: &mut App) -> Vec<(u64, u64)> {
        let mut messages = app.world_mut().resource_mut::<Messages<ExpEarned>>();
        messages.drain().map(|e| (e.base, e.job)).collect()
    }

    #[test]
    fn kills_and_gathering_move_a_quest_on_by_themselves() {
        let mut app = app();
        slay(&mut app, "drops");
        assert!(
            !app.world().resource::<Journal>().started("hunt"),
            "kills start nothing"
        );
        tell(&mut app, |story, _| story.start("hunt"));
        assert_eq!(state(&app), QuestState::at("hunt", 0), "and don't count beforehand");
        slay(&mut app, "deviling");
        assert_eq!(state(&app), QuestState::at("hunt", 0), "someone else");
        slay(&mut app, "drops");
        assert_eq!(state(&app), QuestState::at("hunt", 1));
        slay(&mut app, "drops");
        assert_eq!(state(&app), QuestState::at("gather", 0));
        put_in_bag(&mut app, "jellopy", 2);
        app.update();
        assert_eq!(state(&app).step, "gather");
        put_in_bag(&mut app, "jellopy", 1);
        app.update();
        assert_eq!(state(&app).step, "go");
    }

    #[test]
    fn a_step_met_beforehand_is_passed_at_once() {
        let mut app = app();
        put_in_bag(&mut app, "jellopy", 5);
        tell(&mut app, |story, _| story.start("hunt"));
        slay(&mut app, "drops");
        slay(&mut app, "drops");
        assert_eq!(state(&app).step, "go");
    }

    #[test]
    fn a_place_counts_only_in_its_own_level() {
        let here = |level: &str, x: f32, z: f32| {
            let bag = Inventory::default();
            let here = Whereabouts {
                bag: &bag,
                level: Some(level.into()),
                position: Vec2::new(x, z),
            };
            here.meets(&quest().step("go").unwrap().goal, 0)
        };
        // Within 2 cells of the middle of cell (10, -4).
        assert!(here("levels/a/a.level.ron", 10.5, -3.5));
        assert!(here("levels/a/a.level.ron", 12.4, -3.5));
        assert!(!here("levels/a/a.level.ron", 12.6, -3.5));
        assert!(!here("levels/b/b.level.ron", 10.5, -3.5));
    }

    #[test]
    fn talking_starts_jumps_and_finishes_a_quest_once() {
        let mut app = app();
        tell(&mut app, |story, player| {
            story.start("hunt");
            story.step("hunt", "tell");
            story.start("hunt");
            story.step("hunt", "nowhere");
            assert!(story.journal.at("hunt", "tell"), "started only once");
            story.finish("hunt", player);
            story.finish("hunt", player);
            story.step("hunt", "tell");
            story.start("hunt");
            story.start("no_such_quest");
            assert!(!story.journal.started("no_such_quest"));
        });
        assert_eq!(state(&app), QuestState::finished());
        assert_eq!(earned(&mut app), [(55, 20)], "rewarded once");
        let owed = [("items/sword.item.ron".into(), 1), ("items/jellopy.item.ron".into(), 2)];
        assert_eq!(app.world().resource::<Journal>().owed, owed);
        let mut news = app.world_mut().resource_mut::<Messages<QuestNews>>();
        let kinds: Vec<NewsKind> = news.drain().map(|n| n.kind).collect();
        assert_eq!(kinds, [NewsKind::Started, NewsKind::Moved, NewsKind::Done]);
    }

    #[test]
    fn rewards_wait_until_there_is_room() {
        let mut app = app();
        let sword: Handle<ItemDef> = app
            .world()
            .resource::<AssetServer>()
            .load(crate::loot::item_path("sword"));
        let def = ItemDef {
            name: "Sword".into(),
            icon: Handle::default(),
            weight: 1_500,
            description: String::new(),
            weapon: None,
        };
        app.world_mut()
            .resource_mut::<Assets<ItemDef>>()
            .insert(&sword, def)
            .unwrap();
        let mut bags = app.world_mut().query::<&mut Inventory>();
        bags.single_mut(app.world_mut()).unwrap().stacks.push(ItemStack {
            item: sword.clone(),
            qty: 1,
        });
        app.world_mut().resource_mut::<Journal>().owe("items/sword.item.ron", 1);
        app.update();
        let owed = |app: &App| app.world().resource::<Journal>().owed.len();
        let mut carried = |app: &mut App| bags.single(app.world()).unwrap().count_of("items/sword.item.ron");
        assert_eq!((owed(&app), carried(&mut app)), (1, 1), "two are too heavy");
        let mut bags = app.world_mut().query::<&mut Inventory>();
        bags.single_mut(app.world_mut()).unwrap().stacks.clear();
        app.update();
        assert_eq!((owed(&app), carried(&mut app)), (0, 1), "handed over once there's room");
        app.update();
        assert_eq!(carried(&mut app), 1, "and only once");
    }

    #[test]
    fn a_quest_or_step_from_another_version_is_left_alone() {
        let mut app = app();
        let mut journal = app.world_mut().resource_mut::<Journal>();
        journal.quests.insert("moon_hunt".into(), QuestState::at("howl", 2));
        journal.quests.insert("hunt".into(), QuestState::at("sing", 1));
        let before = journal.clone();
        slay(&mut app, "drops");
        assert_eq!(*app.world().resource::<Journal>(), before);
    }
}
