//! What the player sees of the story besides the conversations: the quest log (J), a small tracker
//! of the active quests in the top right corner (the log has a button to hide it), and a notice
//! at the top of the screen when a quest starts, moves on or is complete.

use std::collections::VecDeque;

use bevy::prelude::*;
use leafwing_input_manager::prelude::*;

use super::{CastMember, Goal, Journal, NewsKind, Quest, QuestNews, StoryFiles};
use crate::input::Action;
use crate::loot::{Inventory, ItemDef};
use crate::player::Player;
use crate::ui_style::{GOLD, PANEL, TEXT, TEXT_DIM, button, button_color, panel, set_text, text, title_row, toggle};

pub struct StoryUiPlugin;

impl Plugin for StoryUiPlugin {
    fn build(&self, app: &mut App) {
        app.init_resource::<TrackerShown>()
            .init_resource::<Notices>()
            .add_systems(Startup, (spawn_quest_log, spawn_tracker))
            .add_systems(
                Update,
                (
                    (toggle_quest_log, press_tracker_button),
                    (show_quest_log, show_tracker),
                    show_notices,
                )
                    .chain()
                    .after(super::hand_over),
            );
    }
}

/// Whether the tracker is on the screen; the player's choice, saved with the character.
#[derive(Resource, Clone, Copy, Debug, PartialEq, Eq)]
pub struct TrackerShown(pub bool);

impl Default for TrackerShown {
    fn default() -> Self {
        Self(true)
    }
}

/// The tracker lists at most this many quests.
const TRACKED: usize = 3;
const DONE_GREEN: Color = Color::srgb(0.6, 1.0, 0.55);
const OWED_RED: Color = Color::srgb(1.0, 0.55, 0.45);

/// The quests in the player's journal, as the log and the tracker show them.
#[derive(Clone, Debug, Default, PartialEq)]
struct Shown {
    active: Vec<Entry>,
    done: Vec<String>,
    /// Rewards waiting for room in the bag.
    owed: Vec<String>,
}

#[derive(Clone, Debug, PartialEq)]
struct Entry {
    name: String,
    giver: Option<String>,
    summary: String,
    /// What to do now; none if this version of the game doesn't have the quest's step.
    step: Option<String>,
    /// How many of how many, for steps that count.
    progress: Option<(u32, u32)>,
}

impl Entry {
    /// What to do now, with how far it is on the right.
    fn spawn_step(&self, entry: &mut ChildSpawnerCommands) {
        entry.spawn(spread()).with_children(|row| {
            let step = self.step.as_deref().unwrap_or("?");
            row.spawn((
                Node {
                    flex_shrink: 1.0,
                    ..default()
                },
                text(step, 12.0, TEXT),
            ));
            if let Some((have, all)) = self.progress {
                row.spawn((
                    Node {
                        flex_shrink: 0.0,
                        ..default()
                    },
                    text(format!("{have} / {all}"), 12.0, GOLD),
                ));
            }
        });
    }
}

/// Everything the lists are made from.
#[derive(bevy::ecs::system::SystemParam)]
struct Book<'w, 's> {
    journal: Res<'w, Journal>,
    files: Res<'w, StoryFiles>,
    quests: Res<'w, Assets<Quest>>,
    cast: Res<'w, Assets<CastMember>>,
    items: Res<'w, Assets<ItemDef>>,
    server: Res<'w, AssetServer>,
    bag: Single<'w, 's, &'static Inventory, With<Player>>,
}

impl Book<'_, '_> {
    fn read(&self) -> Shown {
        let mut shown = Shown::default();
        for (id, state) in &self.journal.quests {
            let Some(quest) = self.files.quests.get(id).and_then(|q| self.quests.get(q)) else {
                continue;
            };
            if state.done {
                shown.done.push(quest.name.clone());
                continue;
            }
            let step = quest.step(&state.step);
            let giver = quest.giver.as_ref().and_then(|id| self.files.cast.get(id));
            shown.active.push(Entry {
                name: quest.name.clone(),
                giver: giver.and_then(|c| self.cast.get(c)).map(|c| c.name.clone()),
                summary: quest.summary.clone(),
                step: step.map(|s| s.text.clone()),
                progress: step.and_then(|s| progress(&s.goal, state.count, &self.bag)),
            });
        }
        let owed = self.journal.owed.iter().filter_map(|(path, qty)| {
            let item = self.server.get_handle::<ItemDef>(path.clone())?;
            Some(format!("{} x {qty}", self.items.get(&item)?.name))
        });
        shown.owed = owed.collect();
        shown
    }
}

/// How far a step that counts something has come.
fn progress(goal: &Goal, count: u32, bag: &Inventory) -> Option<(u32, u32)> {
    match goal {
        Goal::Kill(_, n) if *n > 1 => Some((count.min(*n), *n)),
        Goal::Collect(item, n) if *n > 1 => Some((bag.count_of(item).min(*n), *n)),
        _ => None,
    }
}

#[derive(Component)]
struct QuestLog;

#[derive(Component)]
struct QuestLogBody;

#[derive(Component)]
struct TrackerButton;

fn spawn_quest_log(mut commands: Commands) {
    commands
        .spawn((Name::new("Quest Log"), QuestLog, panel(352.0, 140.0, 380.0, false)))
        .with_children(|window| {
            title_row(window, "Quests", "J");
            window.spawn((
                QuestLogBody,
                Node {
                    flex_direction: FlexDirection::Column,
                    row_gap: Val::Px(10.0),
                    ..default()
                },
            ));
            window
                .spawn(Node {
                    justify_content: JustifyContent::FlexEnd,
                    margin: UiRect::top(Val::Px(6.0)),
                    ..default()
                })
                .with_child(button(TrackerButton, "", 170.0));
        });
}

fn toggle_quest_log(player: Single<&ActionState<Action>, With<Player>>, mut window: Single<&mut Node, With<QuestLog>>) {
    if player.just_pressed(&Action::Quests) {
        toggle(&mut window);
    }
}

/// The button under the log hides the tracker, or shows it again.
fn press_tracker_button(
    mut shown: ResMut<TrackerShown>,
    button: Single<(Ref<Interaction>, &mut BackgroundColor, &Children), With<TrackerButton>>,
    mut labels: Query<&mut Text>,
) {
    let (interaction, mut color, children) = button.into_inner();
    if interaction.is_changed() && *interaction == Interaction::Pressed {
        shown.0 = !shown.0;
    }
    color.set_if_neq(BackgroundColor(button_color(*interaction, true)));
    let label = if shown.0 {
        "Hide the tracker"
    } else {
        "Show the tracker"
    };
    for child in children {
        if let Ok(mut text) = labels.get_mut(*child) {
            set_text(&mut text, label.into());
        }
    }
}

/// Rebuilds the log when something in it changes (while it's open).
fn show_quest_log(
    mut commands: Commands,
    book: Book,
    window: Single<&Node, With<QuestLog>>,
    body: Single<Entity, With<QuestLogBody>>,
    mut last: Local<Option<Shown>>,
) {
    if window.display == Display::None {
        return;
    }
    let shown = book.read();
    if last.as_ref() == Some(&shown) {
        return;
    }
    let mut body = commands.entity(*body);
    body.despawn_children();
    body.with_children(|body| {
        if shown.active.is_empty() {
            body.spawn(text(
                "No quests at the moment. Talk to people: some of them need help.",
                12.0,
                TEXT_DIM,
            ));
        }
        for quest in &shown.active {
            body.spawn(column(2.0)).with_children(|entry| {
                entry.spawn(spread()).with_children(|row| {
                    row.spawn(text(&quest.name, 14.0, GOLD));
                    if let Some(giver) = &quest.giver {
                        row.spawn(text(giver, 11.0, TEXT_DIM));
                    }
                });
                if !quest.summary.is_empty() {
                    entry.spawn(text(&quest.summary, 12.0, TEXT_DIM));
                }
                quest.spawn_step(entry);
            });
        }
        if !shown.owed.is_empty() {
            let owed = shown.owed.join(", ");
            body.spawn(text(
                format!("Too heavy for your bag, and waiting for you: {owed}"),
                12.0,
                OWED_RED,
            ));
        }
        if !shown.done.is_empty() {
            body.spawn(column(2.0)).with_children(|entry| {
                entry.spawn(text("Done", 13.0, DONE_GREEN));
                entry.spawn(text(shown.done.join("  ·  "), 12.0, TEXT_DIM));
            });
        }
    });
    *last = Some(shown);
}

/// A row with something at either end.
fn spread() -> Node {
    Node {
        justify_content: JustifyContent::SpaceBetween,
        align_items: AlignItems::Baseline,
        column_gap: Val::Px(12.0),
        ..default()
    }
}

fn column(gap: f32) -> Node {
    Node {
        flex_direction: FlexDirection::Column,
        row_gap: Val::Px(gap),
        ..default()
    }
}

#[derive(Component)]
struct Tracker;

/// Under the windows (an open bag covers it) and no obstacle for the mouse.
fn spawn_tracker(mut commands: Commands) {
    commands.spawn((
        Name::new("Quest Tracker"),
        Tracker,
        GlobalZIndex(5),
        Node {
            position_type: PositionType::Absolute,
            right: Val::Px(16.0),
            top: Val::Px(12.0),
            width: Val::Px(270.0),
            padding: UiRect::axes(Val::Px(10.0), Val::Px(7.0)),
            border_radius: BorderRadius::all(Val::Px(6.0)),
            display: Display::None,
            ..column(6.0)
        },
        BackgroundColor(PANEL.with_alpha(0.55)),
    ));
}

fn show_tracker(
    mut commands: Commands,
    book: Book,
    wanted: Res<TrackerShown>,
    tracker: Single<(Entity, &mut Node), With<Tracker>>,
    mut last: Local<Vec<Entry>>,
) {
    let (tracker, mut node) = tracker.into_inner();
    let quests = if wanted.0 { book.read().active } else { Vec::new() };
    if *last == quests {
        return;
    }
    node.display = if quests.is_empty() {
        Display::None
    } else {
        Display::Flex
    };
    let mut tracker = commands.entity(tracker);
    tracker.despawn_children();
    tracker.with_children(|tracker| {
        for quest in quests.iter().take(TRACKED) {
            tracker.spawn(column(1.0)).with_children(|entry| {
                entry.spawn(text(&quest.name, 13.0, GOLD));
                quest.spawn_step(entry);
            });
        }
        if let Some(more) = quests.len().checked_sub(TRACKED + 1) {
            tracker.spawn(text(format!("and {} more (J)", more + 1), 11.0, TEXT_DIM));
        }
    });
    *last = quests;
}

/// News waiting to be shown, and for how long the first has been on the screen.
#[derive(Resource, Default)]
struct Notices {
    waiting: VecDeque<QuestNews>,
    age: f32,
}

/// Seconds a notice stays, the last of them fading out.
const NOTICE_SECS: f32 = 4.0;
const NOTICE_FADE_SECS: f32 = 0.6;

#[derive(Component)]
struct Notice;

/// One notice at a time; the next one waits its turn.
fn show_notices(
    mut commands: Commands,
    time: Res<Time>,
    mut news: MessageReader<QuestNews>,
    mut notices: ResMut<Notices>,
    notice: Query<Entity, With<Notice>>,
    children: Query<&Children>,
    mut colors: Query<(Option<&mut TextColor>, Option<&mut BackgroundColor>)>,
) {
    for news in news.read() {
        // A step that's passed the moment it's reached isn't worth a notice of its own.
        if let Some(last) = notices.waiting.back_mut()
            && news.kind == NewsKind::Moved
            && last.quest == news.quest
            && notice.is_empty()
        {
            last.text = news.text.clone();
        } else {
            notices.waiting.push_back(news.clone());
        }
    }
    let Some(current) = notices.waiting.front() else {
        return;
    };
    let Ok(root) = notice.single() else {
        spawn_notice(&mut commands, current);
        notices.age = 0.0;
        return;
    };
    notices.age += time.delta_secs();
    let left = NOTICE_SECS - notices.age;
    if left <= 0.0 {
        commands.entity(root).despawn();
        notices.waiting.pop_front();
    } else if left < NOTICE_FADE_SECS {
        let fade = left / NOTICE_FADE_SECS;
        for part in children.iter_descendants(root) {
            let Ok((text, background)) = colors.get_mut(part) else {
                continue;
            };
            if let Some(mut text) = text {
                text.0.set_alpha(fade);
            }
            if let Some(mut background) = background
                && background.0 != Color::NONE
            {
                background.0.set_alpha(fade * PANEL.alpha());
            }
        }
    }
}

/// Under the target frame, so a fight goes on being readable, and over the windows.
fn spawn_notice(commands: &mut Commands, news: &QuestNews) {
    let (title, color) = match news.kind {
        NewsKind::Started => ("New quest", TEXT_DIM),
        NewsKind::Moved => ("Quest", TEXT_DIM),
        NewsKind::Done => ("Quest complete!", DONE_GREEN),
    };
    commands
        .spawn((
            Name::new("Quest Notice"),
            Notice,
            GlobalZIndex(15),
            Node {
                position_type: PositionType::Absolute,
                width: Val::Percent(100.0),
                top: Val::Px(96.0),
                justify_content: JustifyContent::Center,
                ..default()
            },
        ))
        .with_children(|root| {
            root.spawn((
                Node {
                    align_items: AlignItems::Center,
                    max_width: Val::Px(420.0),
                    padding: UiRect::axes(Val::Px(22.0), Val::Px(9.0)),
                    border_radius: BorderRadius::all(Val::Px(6.0)),
                    ..column(3.0)
                },
                BackgroundColor(PANEL),
            ))
            .with_children(|panel| {
                panel.spawn(text(title, 12.0, color));
                panel.spawn(text(&news.quest, 20.0, GOLD));
                if !news.text.is_empty() {
                    panel.spawn(text(&news.text, 13.0, TEXT));
                }
            });
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_steps_that_count_show_numbers() {
        let bag = Inventory::default();
        let kill = |n| Goal::Kill("mobs/drops.mob.ron".into(), n);
        assert_eq!(progress(&kill(5), 2, &bag), Some((2, 5)));
        assert_eq!(progress(&kill(1), 0, &bag), None, "one is in the text");
        assert_eq!(
            progress(&Goal::Collect("items/jellopy.item.ron".into(), 3), 9, &bag),
            Some((0, 3))
        );
        assert_eq!(progress(&Goal::Talk, 0, &bag), None);
    }
}
