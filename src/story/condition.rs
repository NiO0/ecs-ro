//! Conditions: what a dialogue checks before it opens at a node or offers a choice.

use serde::Deserialize;

use super::Journal;
use super::check::Library;
use crate::loot::item_path;
use crate::progression::tables::Job;

#[derive(Deserialize, Clone, Debug, PartialEq)]
pub enum Condition {
    /// A dialogue has set this flag.
    Flag(String),
    /// The quest is active or done.
    QuestStarted(String),
    QuestActive(String),
    /// The quest is at this step.
    QuestAt(String, String),
    QuestDone(String),
    /// At least this many of an item (by id) are in the bag.
    HasItem(String, u32),
    /// The player's class, by id (e.g. "mage").
    Job(String),
    /// At least this base level.
    BaseLevel(i32),
    Not(Box<Condition>),
}

/// What conditions are checked against.
pub struct Facts<'a> {
    pub journal: &'a Journal,
    /// How many of an item (its file) are in the bag.
    pub carried: &'a dyn Fn(&str) -> u32,
    pub job: Job,
    pub level: i32,
}

impl Condition {
    pub fn holds(&self, facts: &Facts) -> bool {
        match self {
            Condition::Flag(flag) => facts.journal.flags.contains(flag),
            Condition::QuestStarted(quest) => facts.journal.started(quest),
            Condition::QuestActive(quest) => facts.journal.active(quest),
            Condition::QuestAt(quest, step) => facts.journal.at(quest, step),
            Condition::QuestDone(quest) => facts.journal.done(quest),
            Condition::HasItem(item, n) => (facts.carried)(&item_path(item)) >= *n,
            Condition::Job(job) => facts.job.key() == job,
            Condition::BaseLevel(level) => facts.level >= *level,
            Condition::Not(condition) => !condition.holds(facts),
        }
    }

    /// What's wrong with it, if anything (see `crate::validate`).
    pub fn problem(&self, library: &Library) -> Option<String> {
        match self {
            Condition::Flag(flag) => flag.is_empty().then(|| "a flag without a name".into()),
            Condition::QuestStarted(quest) | Condition::QuestActive(quest) | Condition::QuestDone(quest) => {
                library.quest(quest)
            }
            Condition::QuestAt(quest, step) => library.step(quest, step),
            Condition::HasItem(item, 0) => Some(format!("HasItem({item:?}, 0) always holds")),
            Condition::HasItem(item, _) => library.item(item),
            Condition::Job(job) => library.job(job),
            Condition::BaseLevel(_) => None,
            Condition::Not(condition) => condition.problem(library),
        }
    }
}

/// Whether every condition holds (none at all do).
pub fn all_hold(when: &[Condition], facts: &Facts) -> bool {
    when.iter().all(|condition| condition.holds(facts))
}

#[cfg(test)]
mod tests {
    use super::super::QuestState;
    use super::*;

    #[test]
    fn conditions_look_at_the_journal_the_bag_and_the_character() {
        let journal = Journal {
            flags: ["met".to_string()].into(),
            quests: [
                ("now".to_string(), QuestState::at("hunt", 1)),
                ("past".to_string(), QuestState::finished()),
            ]
            .into(),
            owed: Vec::new(),
        };
        let facts = Facts {
            journal: &journal,
            carried: &|item| if item == "items/jellopy.item.ron" { 3 } else { 0 },
            job: Job::Mage,
            level: 12,
        };
        let holds = |text: &str| ron::from_str::<Condition>(text).unwrap().holds(&facts);
        for yes in [
            r#"Flag("met")"#,
            r#"QuestStarted("now")"#,
            r#"QuestStarted("past")"#,
            r#"QuestActive("now")"#,
            r#"QuestAt("now", "hunt")"#,
            r#"QuestDone("past")"#,
            r#"HasItem("jellopy", 3)"#,
            r#"Job("mage")"#,
            "BaseLevel(12)",
            r#"Not(QuestDone("now"))"#,
            r#"Not(Not(Flag("met")))"#,
        ] {
            assert!(holds(yes), "{yes}");
        }
        for no in [
            r#"Flag("gone")"#,
            r#"QuestStarted("later")"#,
            r#"QuestActive("past")"#,
            r#"QuestAt("now", "return")"#,
            r#"QuestAt("past", "")"#,
            r#"QuestDone("now")"#,
            r#"HasItem("jellopy", 4)"#,
            r#"HasItem("rod", 1)"#,
            r#"Job("novice")"#,
            "BaseLevel(13)",
            r#"Not(Flag("met"))"#,
        ] {
            assert!(!holds(no), "{no}");
        }
        let list = |text: &str| all_hold(&ron::from_str::<Vec<Condition>>(text).unwrap(), &facts);
        assert!(list("[]"));
        assert!(list(r#"[Flag("met"), Job("mage")]"#));
        assert!(!list(r#"[Flag("met"), Job("thief")]"#));
    }
}
