//! The character file: everything that makes a character someone's own, in names rather than
//! numbers (`"items/knife.item.ron"`, `"fire_bolt"`), so items and skills can be added or put in
//! another order without old files coming to mean something else.

use std::collections::{BTreeMap, BTreeSet};

use bevy::ecs::query::QueryData;
use bevy::ecs::system::SystemParam;
use bevy::prelude::*;
use serde::{Deserialize, Serialize};

use super::game_has;
use super::store::{self, Problem};
use crate::bestiary::{MonsterNotes, Notes};
use crate::combat::formulas::{max_hp, max_sp};
use crate::combat::{DisplayName, Health, Sp, Stats};
use crate::equipment::Equipment;
use crate::looks::Hairstyle;
use crate::loot::{AutoLoot, Inventory, ItemStack};
use crate::player::{PLAYER_NAME, START_STATS};
use crate::progression::Progress;
use crate::progression::tables::{Job, base_exp_to_next, job_exp_to_next};
use crate::skills::buffs::{Buffs, effective_stats};
use crate::skills::{Hotbar, HotbarOffered, SkillId, Skills};
use crate::story::{Journal, QuestState, TrackerShown};

/// The version written into character files. New fields don't need a new one (older files get
/// their defaults); raise it, and convert older files in [`parse`], when a field that's already
/// there changes its meaning.
pub const VERSION: u32 = 1;

/// The longest name the co-op window takes.
const NAME_CHARS: usize = 24;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(default)]
pub struct CharacterFile {
    pub version: u32,
    pub name: String,
    /// The hairstyle (row block of the head sheet).
    pub hair: u32,
    pub stats: Stats,
    /// The class, by [`Job::key`].
    pub job: String,
    pub job_level: u32,
    pub base_exp: u64,
    pub job_exp: u64,
    pub status_points: u32,
    pub skill_points: u32,
    /// HP and SP; no HP means the character had fallen.
    pub hp: i32,
    pub sp: i32,
    /// Skill levels by [`SkillDef::key`](crate::skills::defs::SkillDef).
    pub skills: BTreeMap<String, u8>,
    pub hotbar: Vec<Option<String>>,
    /// What the bag holds: item files and how many of each, in the bag's order.
    pub bag: Vec<(String, u32)>,
    pub weapon: Option<String>,
    pub auto_loot: bool,
    /// Monster Notes, by monster name.
    pub monster_notes: BTreeMap<String, Notes>,
    /// What the story remembers (see `story`).
    pub flags: BTreeSet<String>,
    /// Quests started, by id. Quests and steps this version of the game doesn't have stay here
    /// too: the journal keeps them, though it can't show them.
    pub quests: BTreeMap<String, QuestState>,
    /// Quest rewards there was no room for yet: item files and how many of each.
    pub owed: Vec<(String, u32)>,
    pub quest_tracker: bool,
    pub place: Option<Place>,
}

/// Where the character was.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Place {
    /// The level's file.
    pub level: String,
    /// The cell it stood on; none starts it at the level's spawn point.
    pub cell: Option<(i32, i32)>,
}

impl Default for CharacterFile {
    /// A new character's numbers, for whatever a file doesn't say.
    fn default() -> Self {
        let progress = Progress::default();
        Self {
            version: VERSION,
            name: PLAYER_NAME.into(),
            hair: 0,
            stats: START_STATS,
            job: progress.job.key().into(),
            job_level: progress.job_level,
            base_exp: progress.base_exp,
            job_exp: progress.job_exp,
            status_points: progress.status_points,
            skill_points: progress.skill_points,
            hp: i32::MAX,
            sp: i32::MAX,
            skills: BTreeMap::new(),
            hotbar: Vec::new(),
            bag: Vec::new(),
            weapon: None,
            auto_loot: false,
            monster_notes: BTreeMap::new(),
            flags: BTreeSet::new(),
            quests: BTreeMap::new(),
            owed: Vec::new(),
            quest_tracker: true,
            place: None,
        }
    }
}

pub fn parse(text: &str) -> Result<CharacterFile, Problem> {
    let file: CharacterFile = store::parse(text, VERSION)?;
    if Job::from_key(&file.job).is_none() {
        return Err(Problem::NotOurs(format!(
            "this version of the game has no class called {}",
            file.job
        )));
    }
    Ok(file)
}

/// The player's parts that are saved.
#[derive(QueryData)]
#[query_data(mutable)]
pub struct Character {
    name: &'static mut DisplayName,
    hair: &'static mut Hairstyle,
    stats: &'static mut Stats,
    progress: &'static mut Progress,
    skills: &'static mut Skills,
    health: &'static mut Health,
    sp: &'static mut Sp,
    inventory: &'static mut Inventory,
    equipment: &'static mut Equipment,
}

impl CharacterItem<'_, '_> {
    pub fn alive(&self) -> bool {
        self.health.current > 0
    }
}

/// What's saved with the character but kept outside it.
#[derive(SystemParam)]
pub struct Habits<'w> {
    hotbar: ResMut<'w, Hotbar>,
    offered: ResMut<'w, HotbarOffered>,
    auto_loot: ResMut<'w, AutoLoot>,
    notes: ResMut<'w, MonsterNotes>,
    journal: ResMut<'w, Journal>,
    tracker: ResMut<'w, TrackerShown>,
}

/// Things in a file that this version of the game doesn't have. They go back into the file with
/// the next save, so trying another version of the game costs nobody their items.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct LeftOut {
    pub skills: Vec<(String, u8)>,
    pub items: Vec<(String, u32)>,
}

impl CharacterFile {
    pub fn of(who: &CharacterItem, habits: &Habits, place: Option<Place>, left_out: &LeftOut) -> Self {
        let path = |stack: &ItemStack| Some((stack.item.path()?.to_string(), stack.qty));
        let key = |id: SkillId| id.def().key.to_string();
        Self {
            version: VERSION,
            name: who.name.0.clone(),
            hair: who.hair.0,
            stats: *who.stats,
            job: who.progress.job.key().into(),
            job_level: who.progress.job_level,
            base_exp: who.progress.base_exp,
            job_exp: who.progress.job_exp,
            status_points: who.progress.status_points,
            skill_points: who.progress.skill_points,
            hp: who.health.current.max(0),
            sp: who.sp.current,
            skills: (who.skills.learned().map(|(id, level)| (key(id), level)))
                .chain(left_out.skills.iter().cloned())
                .collect(),
            hotbar: habits.hotbar.0.iter().map(|slot| slot.map(key)).collect(),
            bag: (who.inventory.stacks.iter().filter_map(path))
                .chain(left_out.items.iter().cloned())
                .collect(),
            weapon: (who.equipment.weapon.as_ref()).and_then(|item| Some(item.path()?.to_string())),
            auto_loot: habits.auto_loot.0,
            monster_notes: (habits.notes.by_name.iter())
                .map(|(name, notes)| (name.clone(), notes.clone()))
                .collect(),
            flags: habits.journal.flags.clone(),
            quests: habits.journal.quests.clone(),
            owed: habits.journal.owed.clone(),
            quest_tracker: habits.tracker.0,
            place,
        }
    }

    /// Turns the player into this character, within the rules: a file can be edited, and the rules
    /// can change after it was written.
    pub fn put_on(&self, who: &mut CharacterItem, habits: &mut Habits, assets: &AssetServer) -> LeftOut {
        let mut left_out = LeftOut::default();
        let name: String = self.name.trim().chars().take(NAME_CHARS).collect();
        who.name.0 = if name.is_empty() { PLAYER_NAME.into() } else { name };
        who.hair.0 = self.hair;

        let stats = self.stats.within_limits();
        let job = Job::from_key(&self.job).unwrap_or_default();
        let job_level = self.job_level.clamp(1, job.max_job_level());
        let below = |exp: u64, next: Option<u64>| exp.min(next.unwrap_or(0).saturating_sub(1));
        *who.stats = stats;
        *who.progress = Progress {
            job,
            job_level,
            base_exp: below(self.base_exp, base_exp_to_next(stats.level)),
            job_exp: below(self.job_exp, job_exp_to_next(job, job_level)),
            status_points: self.status_points,
            skill_points: self.skill_points,
        };

        let mut learned = Vec::new();
        for (key, &level) in &self.skills {
            match SkillId::from_key(key) {
                Some(id) => learned.push((id, level)),
                None => left_out.skills.push((key.clone(), level)),
            }
        }
        let skills = Skills::of_class(learned, job);
        for (slot, saved) in habits.hotbar.0.iter_mut().zip(&self.hotbar) {
            *slot = saved
                .as_deref()
                .and_then(SkillId::from_key)
                .filter(|id| skills.knows(*id));
        }
        // They've had their turn: a slot the player emptied stays empty.
        habits.offered.0 = skills.clone();

        let mut stacks = Vec::new();
        for (path, qty) in &self.bag {
            if game_has(path, "items/", ".item.ron") {
                stacks.push(ItemStack {
                    item: assets.load(path.clone()),
                    qty: (*qty).max(1),
                });
            } else {
                warn!("The bag holds {path}, which this version of the game doesn't have");
                left_out.items.push((path.clone(), *qty));
            }
        }
        // Only something in the bag can be in hand.
        who.equipment.weapon = self.weapon.as_ref().and_then(|weapon| {
            let in_bag = |s: &&ItemStack| s.item.path().is_some_and(|path| path.to_string() == *weapon);
            stacks.iter().find(in_bag).map(|stack| stack.item.clone())
        });
        who.inventory.stacks = stacks;

        let s = effective_stats(&stats, &skills, &Buffs::default());
        *who.skills = skills;
        let (most_hp, most_sp) = (max_hp(&s, job), max_sp(&s, job));
        *who.health = Health {
            // Closed while down: up again with half, as after any fall.
            current: if self.hp > 0 {
                self.hp.min(most_hp)
            } else {
                (most_hp / 2).max(1)
            },
            max: most_hp,
        };
        *who.sp = Sp {
            current: self.sp.clamp(0, most_sp),
            max: most_sp,
        };

        habits.auto_loot.0 = self.auto_loot;
        habits.notes.by_name = (self.monster_notes.iter())
            .map(|(name, notes)| (name.clone(), notes.clone()))
            .collect();
        *habits.journal = Journal {
            flags: self.flags.clone(),
            quests: self.quests.clone(),
            owed: self.owed.clone(),
        };
        habits.tracker.0 = self.quest_tracker;
        left_out
    }
}

#[cfg(test)]
mod tests {
    use bevy::ecs::system::RunSystemOnce;

    use super::*;
    use crate::combat::element::Element;
    use crate::loot::ItemDef;
    use crate::player::Player;

    fn app() -> App {
        let mut app = App::new();
        app.add_plugins((MinimalPlugins, AssetPlugin::default()))
            .init_asset::<ItemDef>()
            .init_resource::<Hotbar>()
            .init_resource::<HotbarOffered>()
            .init_resource::<AutoLoot>()
            .init_resource::<MonsterNotes>()
            .init_resource::<Journal>()
            .init_resource::<TrackerShown>();
        app.world_mut().spawn((
            Player,
            (DisplayName(PLAYER_NAME.into()), Hairstyle::default()),
            START_STATS,
            Progress::default(),
            Skills::default(),
            Health::full(42),
            Sp::full(11),
            Inventory::default(),
            Equipment::default(),
        ));
        app
    }

    /// What a character read from `file` is saved as the next time.
    fn play(file: &CharacterFile) -> (CharacterFile, App) {
        let mut app = app();
        let (file, place) = (file.clone(), file.place.clone());
        let again = app
            .world_mut()
            .run_system_once(
                move |mut who: Single<Character, With<Player>>, mut habits: Habits, assets: Res<AssetServer>| {
                    let left_out = file.put_on(&mut who, &mut habits, &assets);
                    CharacterFile::of(&who, &habits, place.clone(), &left_out)
                },
            )
            .unwrap();
        (again, app)
    }

    fn skilled_mage() -> CharacterFile {
        let known = |list: &[(&str, u8)]| list.iter().map(|(key, level)| (key.to_string(), *level)).collect();
        CharacterFile {
            name: "Ana".into(),
            hair: 3,
            stats: Stats {
                level: 23,
                int: 40,
                ..START_STATS
            },
            job: "mage".into(),
            job_level: 12,
            base_exp: 1_000,
            job_exp: 50,
            status_points: 7,
            skill_points: 2,
            hp: 60,
            sp: 25,
            skills: known(&[("basic_skill", 9), ("first_aid", 1), ("fire_bolt", 4)]),
            // First Aid was taken off the bar, and Fire Bolt moved.
            hotbar: (0..9).map(|slot| (slot == 4).then(|| "fire_bolt".into())).collect(),
            bag: vec![("items/jellopy.item.ron".into(), 12), ("items/rod.item.ron".into(), 1)],
            weapon: Some("items/rod.item.ron".into()),
            auto_loot: true,
            monster_notes: [(
                "Deviling".to_string(),
                Notes {
                    kills: 5,
                    element: true,
                    weak: vec![Element::Holy],
                    back: Some(true),
                    ..default()
                },
            )]
            .into(),
            flags: ["met_guide".to_string()].into(),
            quests: [
                ("jellopy_run".to_string(), QuestState::at("hunt", 3)),
                ("old_song".to_string(), QuestState::finished()),
            ]
            .into(),
            owed: vec![("items/sword.item.ron".into(), 1)],
            quest_tracker: false,
            place: Some(Place {
                level: "levels/meadow/meadow.level.ron".into(),
                cell: Some((-4, 11)),
            }),
            ..default()
        }
    }

    #[test]
    fn a_character_comes_back_just_as_it_was() {
        let file = skilled_mage();
        let read = parse(&store::to_text(&file).unwrap()).unwrap();
        assert_eq!(read, file, "through the file");
        let (again, _) = play(&read);
        assert_eq!(again, file, "through the game");
    }

    /// A file as version 1 wrote it. Files like this one are on players' disks: if this test
    /// fails, a change to the format needs a new [`VERSION`] and a conversion, not a new sample.
    #[test]
    fn version_1_files_can_still_be_read() {
        let text = r#"(
            version: 1,
            name: "Ana",
            stats: (level: 23, str: 3, agi: 5, vit: 5, int: 40, dex: 5, luk: 3),
            job: "mage",
            job_level: 12,
            skills: {"basic_skill": 9, "fire_bolt": 4},
            hotbar: [None, Some("fire_bolt")],
            bag: [("items/jellopy.item.ron", 12), ("items/rod.item.ron", 1)],
            weapon: Some("items/rod.item.ron"),
            monster_notes: {"Deviling": (kills: 5, element: true, weak: [Holy], back: Some(true))},
            place: Some((level: "levels/meadow/meadow.level.ron", cell: Some((-4, 11)))),
        )"#;
        let (now, _) = play(&parse(text).unwrap());
        assert_eq!((now.stats.level, now.stats.int, now.job_level), (23, 40, 12));
        assert_eq!(now.skills["fire_bolt"], 4);
        assert_eq!(now.hotbar[..3], [None, Some("fire_bolt".to_string()), None]);
        assert_eq!(now.bag.len(), 2);
        assert_eq!(now.weapon.as_deref(), Some("items/rod.item.ron"));
        assert_eq!(now.monster_notes["Deviling"].weak, [Element::Holy]);
        assert_eq!(now.place.unwrap().cell, Some((-4, 11)));
        // What the file doesn't say is as for a new character.
        assert_eq!(now.status_points, Progress::default().status_points);
        assert!(now.hp > 1);
        assert!(now.flags.is_empty() && now.quests.is_empty() && now.owed.is_empty());
        assert!(now.quest_tracker);
    }

    #[test]
    fn unknown_items_and_skills_stay_in_the_file() {
        let mut file = skilled_mage();
        file.bag.push(("items/moon_hat.item.ron".into(), 2));
        file.skills.insert("moon_dance".into(), 3);
        file.hotbar[0] = Some("moon_dance".into());
        let (again, mut app) = play(&file);
        assert_eq!(again.bag, file.bag);
        assert_eq!(again.skills, file.skills);
        assert_eq!(again.hotbar[0], None);
        let mut bags = app.world_mut().query::<&Inventory>();
        assert_eq!(
            bags.single(app.world()).unwrap().stacks.len(),
            2,
            "not in the bag itself"
        );
    }

    /// Quests as version 1 writes them; see `version_1_files_can_still_be_read`.
    #[test]
    fn quests_and_flags_can_still_be_read() {
        let text = r#"(
            version: 1,
            flags: ["met_guide"],
            quests: {
                "moon_hunt": (step: "howl", count: 2),
                "old_song": (step: "", done: true),
            },
            owed: [("items/moon_hat.item.ron", 1)],
            quest_tracker: false,
        )"#;
        let file = parse(text).unwrap();
        let (now, app) = play(&file);
        let journal = app.world().resource::<Journal>();
        assert!(journal.flags.contains("met_guide"));
        assert_eq!(journal.quests["moon_hunt"], QuestState::at("howl", 2));
        assert!(journal.quests["old_song"].done);
        // Neither the quest nor the item is in the game: they stay in the file.
        assert_eq!((&now.quests, &now.owed), (&file.quests, &file.owed));
        assert!(!now.quest_tracker);
    }

    #[test]
    fn numbers_outside_the_rules_are_put_right() {
        let mut file = skilled_mage();
        file.stats.level = 5_000;
        file.stats.str = -3;
        file.job_level = 0;
        file.base_exp = u64::MAX;
        file.job_exp = u64::MAX;
        file.hp = i32::MAX;
        file.skills.insert("fire_bolt".into(), 200);
        file.skills.insert("bash".into(), 5);
        file.weapon = Some("items/sword.item.ron".into());
        file.name = "  ".into();
        let (now, _) = play(&file);
        assert_eq!((now.stats.level, now.stats.str), (99, 0));
        assert_eq!((now.job_level, now.base_exp), (1, 0));
        assert!(now.job_exp < job_exp_to_next(Job::Mage, 1).unwrap());
        assert!(now.hp < 100_000);
        assert_eq!(now.skills["fire_bolt"], SkillId::FireBolt.def().max_level);
        assert!(!now.skills.contains_key("bash"), "a Swordman's");
        assert_eq!(now.weapon, None, "not in the bag");
        assert_eq!(now.name, PLAYER_NAME);
    }

    #[test]
    fn a_fallen_character_gets_up_with_half_its_hp() {
        let mut file = skilled_mage();
        file.hp = 0;
        let (now, mut app) = play(&file);
        let mut health = app.world_mut().query::<&Health>();
        assert_eq!(now.hp, health.single(app.world()).unwrap().max / 2);
    }

    #[test]
    fn a_class_from_another_version_is_left_alone() {
        let mut file = skilled_mage();
        file.job = "monk".into();
        let text = store::to_text(&file).unwrap();
        assert!(matches!(parse(&text), Err(Problem::NotOurs(why)) if why.contains("monk")));
    }
}
