//! The basic info box (top left: name, job, HP, SP, and base and job levels with their EXP) and
//! the status window (C), where status points raise stats.

use bevy::prelude::*;
use leafwing_input_manager::prelude::*;

use super::tables::{MAX_BASE_LEVEL, base_exp_to_next, job_exp_to_next};
use super::{Progress, Stat};
use crate::combat::formulas::{MAX_STAT, stat_raise_cost};
use crate::combat::{Combatant, DisplayName, Health, Sp, Stats};
use crate::equipment::Equipment;
use crate::input::Action;
use crate::loot::ItemDef;
use crate::player::Player;
use crate::skills::Skills;
use crate::skills::buffs::{Buffs, effective_stats};
use crate::ui_style::{GOLD, TEXT, TEXT_DIM, button, button_color, panel, set_text, text, title_row, toggle};

pub struct ProgressionUiPlugin;

impl Plugin for ProgressionUiPlugin {
    fn build(&self, app: &mut App) {
        app.add_systems(Startup, (spawn_basic_info, spawn_status_window))
            .add_systems(
                Update,
                (toggle_status_window, raise_stats, sync_basic_info, sync_status_window).chain(),
            );
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Meter {
    Hp,
    Sp,
    Base,
    Job,
}

#[derive(Component)]
struct MeterFill(Meter);

#[derive(Component)]
struct MeterLabel(Meter);

#[derive(Component)]
struct MeterValue(Meter);

#[derive(Component)]
struct InfoName;

#[derive(Component)]
struct InfoJob;

#[derive(Component)]
struct StatusWindow;

#[derive(Component)]
struct StatValue(Stat);

#[derive(Component)]
struct StatCost(Stat);

/// What buffs and passive skills add to a stat ("+3").
#[derive(Component)]
struct StatBonus(Stat);

#[derive(Component)]
struct StatButton(Stat);

#[derive(Component)]
struct DerivedStats;

#[derive(Component)]
struct StatusPoints;

#[derive(Component)]
struct StatusLevels;

const BAR_WIDTH: f32 = 110.0;

fn spawn_basic_info(mut commands: Commands) {
    let meters = [
        (Meter::Hp, Color::srgb(0.3, 0.85, 0.35)),
        (Meter::Sp, Color::srgb(0.3, 0.55, 1.0)),
        (Meter::Base, GOLD),
        (Meter::Job, Color::srgb(0.55, 0.85, 1.0)),
    ];
    commands
        .spawn((Name::new("Basic Info"), panel(12.0, 12.0, 290.0, true)))
        .with_children(|info| {
            info.spawn(Node {
                justify_content: JustifyContent::SpaceBetween,
                align_items: AlignItems::Baseline,
                ..default()
            })
            .with_children(|row| {
                row.spawn((InfoName, text("", 15.0, Color::WHITE)));
                row.spawn((InfoJob, text("", 12.0, TEXT_DIM)));
            });
            for (meter, color) in meters {
                info.spawn(Node {
                    align_items: AlignItems::Center,
                    column_gap: Val::Px(6.0),
                    ..default()
                })
                .with_children(|row| {
                    row.spawn((
                        MeterLabel(meter),
                        text("", 12.0, TEXT),
                        TextLayout::no_wrap(),
                        Node {
                            width: Val::Px(74.0),
                            ..default()
                        },
                    ));
                    row.spawn((
                        Node {
                            width: Val::Px(BAR_WIDTH),
                            height: Val::Px(8.0),
                            border_radius: BorderRadius::all(Val::Px(3.0)),
                            overflow: Overflow::clip(),
                            ..default()
                        },
                        BackgroundColor(Color::srgba(0.0, 0.0, 0.0, 0.45)),
                    ))
                    .with_child((
                        MeterFill(meter),
                        Node {
                            width: Val::Percent(0.0),
                            height: Val::Percent(100.0),
                            ..default()
                        },
                        BackgroundColor(color),
                    ));
                    row.spawn((MeterValue(meter), text("", 12.0, TEXT), TextLayout::no_wrap()));
                });
            }
        });
}

/// Fraction towards the next level and its percentage, or full and "MAX" at the top.
fn exp_meter(exp: u64, need: Option<u64>) -> (f32, String) {
    match need {
        Some(need) => {
            let fraction = exp as f32 / need.max(1) as f32;
            (fraction, format!("{:.1}%", fraction * 100.0))
        }
        None => (1.0, "MAX".into()),
    }
}

#[allow(clippy::type_complexity)]
fn sync_basic_info(
    player: Single<(&DisplayName, &Health, &Sp, &Stats, &Progress), With<Player>>,
    mut fills: Query<(&MeterFill, &mut Node)>,
    mut texts: ParamSet<(
        Query<(&MeterLabel, &mut Text)>,
        Query<(&MeterValue, &mut Text)>,
        Single<&mut Text, With<InfoName>>,
        Single<&mut Text, With<InfoJob>>,
    )>,
) {
    let (name, health, sp, stats, progress) = *player;
    let (base_fill, base_pct) = exp_meter(progress.base_exp, base_exp_to_next(stats.level));
    let (job_fill, job_pct) = exp_meter(progress.job_exp, job_exp_to_next(progress.job, progress.job_level));
    let meter = |m: Meter| match m {
        Meter::Hp => (
            health.current.max(0) as f32 / health.max.max(1) as f32,
            "HP".to_string(),
            format!("{} / {}", health.current.max(0), health.max),
        ),
        Meter::Sp => (
            sp.current.max(0) as f32 / sp.max.max(1) as f32,
            "SP".to_string(),
            format!("{} / {}", sp.current.max(0), sp.max),
        ),
        Meter::Base => (base_fill, format!("Base Lv. {}", stats.level), base_pct.clone()),
        Meter::Job => (job_fill, format!("Job Lv. {}", progress.job_level), job_pct.clone()),
    };
    for (fill, mut node) in &mut fills {
        let width = Val::Percent(meter(fill.0).0.clamp(0.0, 1.0) * 100.0);
        if node.width != width {
            node.width = width;
        }
    }
    for (label, mut text) in &mut texts.p0() {
        set_text(&mut text, meter(label.0).1);
    }
    for (value, mut text) in &mut texts.p1() {
        set_text(&mut text, meter(value.0).2);
    }
    set_text(&mut texts.p2(), name.0.clone());
    set_text(&mut texts.p3(), progress.job.name().to_string());
}

fn spawn_status_window(mut commands: Commands) {
    commands
        .spawn((
            Name::new("Status Window"),
            StatusWindow,
            panel(12.0, 140.0, 330.0, false),
        ))
        .with_children(|window| {
            title_row(window, "Status", "C");
            window.spawn((StatusLevels, text("", 12.0, TEXT_DIM)));
            window
                .spawn(Node {
                    column_gap: Val::Px(18.0),
                    ..default()
                })
                .with_children(|body| {
                    body.spawn(Node {
                        flex_direction: FlexDirection::Column,
                        row_gap: Val::Px(4.0),
                        ..default()
                    })
                    .with_children(|stats| {
                        for stat in Stat::ALL {
                            stats
                                .spawn(Node {
                                    align_items: AlignItems::Center,
                                    column_gap: Val::Px(6.0),
                                    ..default()
                                })
                                .with_children(|row| {
                                    row.spawn((
                                        text(stat.label(), 13.0, GOLD),
                                        Node {
                                            width: Val::Px(32.0),
                                            ..default()
                                        },
                                    ));
                                    row.spawn((
                                        StatValue(stat),
                                        text("", 13.0, TEXT),
                                        Node {
                                            width: Val::Px(24.0),
                                            ..default()
                                        },
                                    ));
                                    row.spawn((
                                        StatBonus(stat),
                                        text("", 12.0, Color::srgb(0.5, 1.0, 0.55)),
                                        Node {
                                            width: Val::Px(24.0),
                                            ..default()
                                        },
                                    ));
                                    row.spawn(button(StatButton(stat), "+", 22.0));
                                    row.spawn((StatCost(stat), text("", 11.0, TEXT_DIM)));
                                });
                        }
                    });
                    body.spawn((DerivedStats, text("", 13.0, TEXT)));
                });
            window.spawn((StatusPoints, text("", 13.0, GOLD)));
            window.spawn(text(
                "[+] spends status points; the small number is the cost.",
                11.0,
                TEXT_DIM,
            ));
        });
}

fn toggle_status_window(
    player: Single<&ActionState<Action>, With<Player>>,
    mut window: Single<&mut Node, With<StatusWindow>>,
) {
    if player.just_pressed(&Action::Status) {
        toggle(&mut window);
    }
}

fn raise_stats(
    buttons: Query<(&Interaction, &StatButton), Changed<Interaction>>,
    player: Single<(&mut Progress, &mut Stats), With<Player>>,
) {
    let (mut progress, mut stats) = player.into_inner();
    for (interaction, button) in &buttons {
        let mut raised = *stats;
        if *interaction == Interaction::Pressed && progress.raise(&mut raised, button.0) {
            *stats = raised;
        }
    }
}

#[allow(clippy::type_complexity)]
fn sync_status_window(
    window: Single<&Node, With<StatusWindow>>,
    player: Single<(&Stats, &Progress, &Combatant, &Health, &Sp, &Equipment, &Skills, &Buffs), With<Player>>,
    items: Res<Assets<ItemDef>>,
    mut buttons: Query<(&StatButton, &Interaction, &mut BackgroundColor)>,
    mut texts: ParamSet<(
        Query<(&StatValue, &mut Text)>,
        Query<(&StatCost, &mut Text)>,
        Single<&mut Text, With<DerivedStats>>,
        Single<&mut Text, With<StatusPoints>>,
        Single<&mut Text, With<StatusLevels>>,
        Query<(&StatBonus, &mut Text)>,
    )>,
) {
    if window.display == Display::None {
        return;
    }
    let (stats, progress, fighter, health, sp, equipment, skills, buffs) = *player;
    let boosted = effective_stats(stats, skills, buffs);
    for (bonus, mut text) in &mut texts.p5() {
        let extra = bonus.0.get(&boosted) - bonus.0.get(stats);
        set_text(&mut text, if extra > 0 { format!("+{extra}") } else { String::new() });
    }
    let weapon = equipment
        .weapon
        .as_ref()
        .and_then(|item| items.get(item))
        .map_or("Bare hands".to_string(), |def| def.name.clone());
    let affordable =
        |stat: Stat| progress.status_points >= stat_raise_cost(stat.get(stats)) && stat.get(stats) < MAX_STAT;
    for (value, mut text) in &mut texts.p0() {
        set_text(&mut text, value.0.get(stats).to_string());
    }
    for (cost, mut text) in &mut texts.p1() {
        set_text(&mut text, stat_raise_cost(cost.0.get(stats)).to_string());
    }
    for (button, interaction, mut background) in &mut buttons {
        background.set_if_neq(BackgroundColor(button_color(*interaction, affordable(button.0))));
    }
    // RO shows ASPD on its 0–190 scale: 150 is one attack a second.
    let aspd = 200.0 - fighter.attack_delay * 50.0;
    set_text(
        &mut texts.p2(),
        format!(
            "{weapon}\nATK   {} ~ {}\nMATK  {} ~ {}\nDEF   {} + {}\nHIT   {}\nFLEE  {}\nCRIT  {:.1}%\nASPD  {:.0}\nHP    {}\nSP    {}",
            fighter.atk_min,
            fighter.atk_max,
            fighter.matk_min,
            fighter.matk_max,
            fighter.def,
            fighter.vit_def,
            fighter.hit,
            fighter.flee,
            fighter.crit_percent,
            aspd,
            health.max,
            sp.max,
        ),
    );
    set_text(&mut texts.p3(), format!("Status points: {}", progress.status_points));
    set_text(
        &mut texts.p4(),
        format!(
            "Base Lv. {} / {MAX_BASE_LEVEL}    Job Lv. {} / {}",
            stats.level,
            progress.job_level,
            progress.job.max_job_level()
        ),
    );
}
