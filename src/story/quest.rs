//! A quest: `assets/story/<id>.quest.ron`, steps to do one after another and what they earn.

use std::path::Path;

use bevy::{
    asset::{AssetLoader, LoadContext, io::Reader},
    ecs::error::BevyError,
    platform::collections::HashSet,
    prelude::*,
};
use serde::Deserialize;

use super::check::Library;
use crate::loot::item_path;

#[derive(Asset, TypePath, Clone, Debug)]
pub struct Quest {
    pub name: String,
    pub summary: String,
    /// Who gives it, by cast id.
    pub giver: Option<String>,
    /// At least one.
    pub steps: Vec<Step>,
    rewards: Vec<Reward>,
}

#[derive(Clone, Debug)]
pub struct Step {
    pub id: String,
    /// What to do, for the quest log.
    pub text: String,
    pub goal: Goal,
}

/// When a step is done.
#[derive(Clone, Debug, PartialEq)]
pub enum Goal {
    /// A conversation moves it on (`QuestStep`, `FinishQuest`).
    Talk,
    /// Defeat this many of a monster (its file).
    Kill(String, u32),
    /// Have this many of an item (its file) in the bag.
    Collect(String, u32),
    /// Come within `radius` cells of a place in a level.
    Reach { level: String, at: Vec2, radius: f32 },
}

#[derive(Deserialize, Clone, Debug)]
enum Reward {
    /// Item id and how many.
    Give(String, u32),
    /// Base and job EXP.
    Exp(u64, u64),
}

impl Quest {
    pub fn step(&self, id: &str) -> Option<&Step> {
        self.steps.iter().find(|step| step.id == id)
    }

    pub fn after(&self, id: &str) -> Option<&Step> {
        let here = self.steps.iter().position(|step| step.id == id)?;
        self.steps.get(here + 1)
    }

    /// The (base, job) EXP it earns.
    pub fn exp(&self) -> (u64, u64) {
        self.rewards.iter().fold((0, 0), |(base, job), reward| match reward {
            Reward::Exp(b, j) => (base + b, job + j),
            Reward::Give(..) => (base, job),
        })
    }

    /// The items (their files) it earns, and how many of each.
    pub fn items(&self) -> impl Iterator<Item = (&str, u32)> {
        self.rewards.iter().filter_map(|reward| match reward {
            Reward::Give(item, qty) => Some((item.as_str(), *qty)),
            Reward::Exp(..) => None,
        })
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct QuestFile {
    name: String,
    #[serde(default)]
    summary: String,
    #[serde(default)]
    giver: Option<String>,
    steps: Vec<StepFile>,
    #[serde(default)]
    rewards: Vec<Reward>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct StepFile {
    id: String,
    text: String,
    goal: GoalFile,
}

#[derive(Deserialize)]
enum GoalFile {
    Talk,
    /// Monster id (`assets/mobs/<id>.mob.ron`) and how many.
    Kill(String, u32),
    /// Item id and how many.
    Collect(String, u32),
    /// Level asset path, a cell in it, and how near (cells) to come to the cell's middle.
    Reach(String, (f32, f32), f32),
}

/// Reads a quest; one without steps is an error.
pub fn parse(text: &str) -> Result<Quest, String> {
    let file: QuestFile = ron::from_str(text).map_err(|e| format!("does not parse: {e}"))?;
    if file.steps.is_empty() {
        return Err("no steps: a quest needs at least one".into());
    }
    let step = |step: StepFile| Step {
        id: step.id,
        text: step.text,
        goal: match step.goal {
            GoalFile::Talk => Goal::Talk,
            GoalFile::Kill(mob, n) => Goal::Kill(crate::level::def::mob_path(&mob), n),
            GoalFile::Collect(item, n) => Goal::Collect(item_path(&item), n),
            GoalFile::Reach(level, (x, z), radius) => Goal::Reach {
                level,
                at: Vec2::new(x, z) + 0.5,
                radius,
            },
        },
    };
    let reward = |reward| match reward {
        Reward::Give(item, qty) => Reward::Give(item_path(&item), qty),
        exp => exp,
    };
    Ok(Quest {
        name: file.name,
        summary: file.summary,
        giver: file.giver,
        steps: file.steps.into_iter().map(step).collect(),
        rewards: file.rewards.into_iter().map(reward).collect(),
    })
}

pub fn quest_path(id: &str) -> String {
    format!("story/{id}.quest.ron")
}

#[derive(Default, TypePath)]
pub struct QuestLoader;

impl AssetLoader for QuestLoader {
    type Asset = Quest;
    type Settings = ();
    type Error = BevyError;

    async fn load(
        &self,
        reader: &mut dyn Reader,
        _settings: &(),
        _load_context: &mut LoadContext<'_>,
    ) -> Result<Quest, BevyError> {
        let mut bytes = Vec::new();
        reader.read_to_end(&mut bytes).await?;
        Ok(parse(std::str::from_utf8(&bytes)?)?)
    }

    fn extensions(&self) -> &[&str] {
        &["quest.ron"]
    }
}

/// Checks a `.quest.ron`: its steps can be told apart and done, and everything it names exists
/// (see `crate::validate`).
pub fn validate(_path: &Path, text: &str, assets: &Path) -> Vec<String> {
    let quest = match parse(text) {
        Ok(quest) => quest,
        Err(why) => return vec![why],
    };
    let library = Library::new(assets);
    let mut problems = Vec::new();
    if quest.name.trim().is_empty() {
        problems.push("the name is empty".into());
    }
    if let Some(giver) = &quest.giver {
        problems.extend(library.cast(giver).map(|p| format!("giver: {p}")));
    }
    let mut seen = HashSet::new();
    for step in &quest.steps {
        let id = &step.id;
        let mut problem = |what: String| problems.push(format!("step {id:?}: {what}"));
        if id.is_empty() {
            problem("the id is empty".into());
        } else if !seen.insert(id) {
            problem("another step has the same id".into());
        }
        if step.text.trim().is_empty() {
            problem("the text is empty".into());
        }
        match &step.goal {
            Goal::Talk => {}
            Goal::Kill(_, 0) | Goal::Collect(_, 0) => problem("asks for 0".into()),
            Goal::Kill(mob, _) => library.file("monster", mob).into_iter().for_each(problem),
            Goal::Collect(item, _) => library.file("item", item).into_iter().for_each(problem),
            Goal::Reach { level, radius, .. } => {
                if radius.is_nan() || *radius <= 0.0 {
                    problem(format!("radius {radius} can't be reached"));
                }
                library.file("level", level).into_iter().for_each(problem);
            }
        }
    }
    for (item, qty) in quest.items() {
        if qty == 0 {
            problems.push(format!("reward: 0 of {item:?}"));
        }
        problems.extend(library.file("item", item).map(|p| format!("reward: {p}")));
    }
    problems
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mistakes_are_reported() {
        let check = |text: &str| validate(Path::new("a.quest.ron"), text, Path::new("assets")).join("\n");
        let problems = check(
            r#"(
                name: "", giver: Some("nobody"),
                steps: [
                    (id: "a", text: "A", goal: Kill("ghost", 1)),
                    (id: "a", text: " ", goal: Collect("ectoplasm", 1)),
                    (id: "b", text: "B", goal: Kill("drops", 0)),
                    (id: "c", text: "C", goal: Reach("levels/moon/moon.level.ron", (1, 2), 0)),
                ],
                rewards: [Give("moon_hat", 1), Give("jellopy", 0)],
            )"#,
        );
        for expected in [
            "name is empty",
            "giver: cast \"nobody\" not found",
            "step \"a\": monster \"mobs/ghost.mob.ron\" not found",
            "step \"a\": another step has the same id",
            "step \"a\": the text is empty",
            "step \"a\": item \"items/ectoplasm.item.ron\" not found",
            "step \"b\": asks for 0",
            "step \"c\": radius 0",
            "step \"c\": level \"levels/moon/moon.level.ron\" not found",
            "reward: item \"items/moon_hat.item.ron\" not found",
            "reward: 0 of \"items/jellopy.item.ron\"",
        ] {
            assert!(problems.contains(expected), "missing {expected:?} in:\n{problems}");
        }
        assert!(check(r#"(name: "A", steps: [])"#).contains("no steps"));
        assert!(check(r#"(name: "A", step: [])"#).contains("does not parse"));
    }

    #[test]
    fn steps_follow_each_other() {
        let quest = parse(
            r#"(name: "A", steps: [(id: "a", text: "A", goal: Talk), (id: "b", text: "B", goal: Talk)],
                rewards: [Exp(1, 2), Give("jellopy", 3)])"#,
        )
        .unwrap();
        assert_eq!(quest.after("a").unwrap().id, "b");
        assert!(quest.after("b").is_none());
        assert!(quest.after("z").is_none());
        assert_eq!(quest.exp(), (1, 2));
        assert_eq!(quest.items().collect::<Vec<_>>(), [("items/jellopy.item.ron", 3)]);
    }
}
