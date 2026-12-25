//! The skill side of the HUD:
//!
//! - **Skill window (K):** the Novice's skills and the class's, each with its icon, level, what
//!   it costs and what it needs, a [+] to spend a skill point and a [Use] button. It is rebuilt
//!   when the class changes.
//! - **Hotbar (bottom right):** skills on keys 1–9. Drag a skill's icon from the window onto a
//!   slot, between slots to swap them, or off the bar to clear it (right-click clears too).
//!   Click a slot to use it. A slot darkens while the after-cast delay runs, and greys out
//!   without the SP. With the pad in hand, each slot shows its button instead of its key (hold
//!   L2 with the D-pad or a face button, see `input`), and the bar lights up while L2 is held.
//! - **Tooltips** over any skill or buff icon; a **cast bar** over the player's head while
//!   casting; and the **buff bar** (top, beside the basic info) with each buff's time left.

use bevy::{platform::collections::HashMap, prelude::*, window::PrimaryWindow};
use leafwing_input_manager::prelude::*;

use super::buffs::{BuffKind, Buffs};
use super::{Casting, Hotbar, Learning, SkillDelay, SkillId, SkillKind, Skills, UseSkill};
use crate::camera::{MainCamera, update_camera_rig};
use crate::combat::Sp;
use crate::input::{Action, BlocksWorldPointer, LastInput, PadStyle};
use crate::player::Player;
use crate::progression::Progress;
use crate::progression::tables::Job;
use crate::sprite3d::SPRITE_SCALE;
use crate::ui_style::{
    BUTTON, BUTTON_HOVER, GOLD, PANEL, PANEL_BORDER, TEXT, TEXT_DIM, WINDOW_LAYER, button, button_color, panel,
    set_text, text, toggle,
};
use crate::world_curve::WorldCurve;

pub struct SkillsUiPlugin;

impl Plugin for SkillsUiPlugin {
    fn build(&self, app: &mut App) {
        app.init_resource::<SkillIcons>()
            .init_resource::<PadGlyphs>()
            .init_resource::<Dragging>()
            .init_resource::<Tip>()
            .add_systems(
                Startup,
                (
                    spawn_skill_window,
                    spawn_hotbar,
                    spawn_cast_bar,
                    spawn_buff_bar,
                    spawn_tooltip,
                    spawn_drag_ghost,
                ),
            )
            .add_systems(
                Update,
                (
                    toggle_skill_window,
                    rebuild_skill_list,
                    skill_buttons,
                    sync_skill_window,
                    sync_hotbar,
                    sync_slot_prompts,
                    sync_buff_bar,
                    sync_tooltip,
                )
                    .chain(),
            )
            .add_systems(Update, sync_cast_bar.after(update_camera_rig));
    }
}

/// Every skill's icon (`ui/skills/<key>.png`, from `tools/make_skill_icons.py`).
#[derive(Resource)]
struct SkillIcons(HashMap<SkillId, Handle<Image>>);

impl FromWorld for SkillIcons {
    fn from_world(world: &mut World) -> Self {
        let asset_server = world.resource::<AssetServer>();
        Self(
            SkillId::ALL
                .into_iter()
                .map(|id| (id, asset_server.load(format!("ui/skills/{}.png", id.def().key))))
                .collect(),
        )
    }
}

impl SkillIcons {
    fn get(&self, id: SkillId) -> Handle<Image> {
        self.0.get(&id).cloned().unwrap_or_default()
    }
}

/// The icon size on the hotbar and in the skill window (the art is 24 px).
const SLOT_ICON: f32 = 48.0;
const SLOT_SIZE: f32 = 54.0;
const LIST_ICON: f32 = 32.0;
const BUFF_ICON: f32 = 32.0;
const CAST_BAR_WIDTH: f32 = 64.0;

#[derive(Component)]
struct SkillWindow;

#[derive(Component)]
struct SkillTitle;

#[derive(Component)]
struct SkillPointsText;

#[derive(Component)]
struct ClassSummary;

/// The skill window's rows (rebuilt for each class).
#[derive(Component)]
struct SkillList;

#[derive(Component)]
struct SkillLevelText(SkillId);

#[derive(Component)]
struct SkillNote(SkillId);

#[derive(Component)]
struct RaiseButton(SkillId);

#[derive(Component)]
struct UseButton(SkillId);

/// Where a dragged skill icon comes from.
#[derive(Component, Clone, Copy)]
enum SkillSource {
    Window(SkillId),
    Slot(usize),
}

#[derive(Component)]
struct HotbarSlot(usize);

#[derive(Component)]
struct SlotIcon(usize);

#[derive(Component)]
struct SlotCooldown(usize);

#[derive(Component)]
struct SlotCost(usize);

/// A slot's key number (keyboard), and its pad buttons (shown instead with the pad in hand).
#[derive(Component)]
struct SlotKey;

#[derive(Component)]
struct SlotPadPrompt;

/// One of the two glyphs of a slot's pad prompt: the held trigger, then the button.
#[derive(Component)]
struct PadGlyph(usize, usize);

/// The controller button glyphs (`ui/pad/<name>.png`, from `tools/make_pad_glyphs.py`).
#[derive(Resource)]
struct PadGlyphs(HashMap<&'static str, Handle<Image>>);

impl FromWorld for PadGlyphs {
    fn from_world(world: &mut World) -> Self {
        let asset_server = world.resource::<AssetServer>();
        let names = [
            "cross", "circle", "square", "triangle", "a", "b", "x", "y", "up", "right", "down", "left", "l2", "r2",
            "lt", "rt",
        ];
        Self(
            names
                .into_iter()
                .map(|n| (n, asset_server.load(format!("ui/pad/{n}.png"))))
                .collect(),
        )
    }
}

/// The glyphs for hotbar slot `slot` on a pad: the trigger to hold, then the button (the cross
/// hotbar in `input`).
fn slot_buttons(slot: usize, style: PadStyle) -> (&'static str, &'static str) {
    let ps = style == PadStyle::PlayStation;
    let (l2, r2) = if ps { ("l2", "r2") } else { ("lt", "rt") };
    let face = if ps {
        ["triangle", "circle", "cross", "square"]
    } else {
        ["y", "b", "a", "x"]
    };
    match slot {
        0..=3 => (l2, ["up", "right", "down", "left"][slot]),
        4..=7 => (l2, face[slot - 4]),
        _ => (r2, face[0]),
    }
}

/// The icon following the cursor while a skill is dragged.
#[derive(Component)]
struct DragGhost;

/// The skill being dragged, where from, and whether it landed on a slot.
#[derive(Resource, Default)]
struct Dragging {
    skill: Option<SkillId>,
    from: Option<usize>,
    dropped: bool,
}

/// What the tooltip is about (the icon under the mouse).
#[derive(Resource, Default, Clone, Copy, PartialEq)]
enum Tip {
    #[default]
    None,
    Skill(SkillId),
    Buff(BuffKind),
}

#[derive(Component)]
struct Tooltip;

#[derive(Component)]
struct TooltipTitle;

#[derive(Component)]
struct TooltipBody;

#[derive(Component)]
struct CastBar;

#[derive(Component)]
struct CastBarFill;

#[derive(Component)]
struct CastBarName;

#[derive(Component)]
struct BuffBar;

#[derive(Component)]
struct BuffTime(BuffKind);

// ---------------------------------------------------------------- the skill window

fn spawn_skill_window(mut commands: Commands) {
    commands
        .spawn((
            Name::new("Skill Window"),
            SkillWindow,
            panel(352.0, 140.0, 380.0, false),
        ))
        .with_children(|window| {
            window
                .spawn(Node {
                    justify_content: JustifyContent::SpaceBetween,
                    align_items: AlignItems::Baseline,
                    margin: UiRect::bottom(Val::Px(4.0)),
                    ..default()
                })
                .with_children(|row| {
                    row.spawn((SkillTitle, text("Skills", 16.0, Color::WHITE)));
                    row.spawn(text("K", 12.0, TEXT_DIM));
                });
            window.spawn((ClassSummary, text("", 12.0, TEXT_DIM)));
            window.spawn((SkillPointsText, text("", 13.0, GOLD)));
            window.spawn((
                SkillList,
                Node {
                    flex_direction: FlexDirection::Column,
                    ..default()
                },
            ));
            window.spawn(text(
                "Hover a skill for details. Drag its icon onto the hotbar (keys 1-9); right-click a slot to clear it.",
                11.0,
                TEXT_DIM,
            ));
        });
}

fn toggle_skill_window(
    player: Single<&ActionState<Action>, With<Player>>,
    mut window: Single<&mut Node, With<SkillWindow>>,
) {
    if player.just_pressed(&Action::SkillList) {
        toggle(&mut window);
    }
}

/// Fills the window with the Novice's skills and the class's, again whenever the class changes.
fn rebuild_skill_list(
    mut commands: Commands,
    icons: Res<SkillIcons>,
    progress: Single<&Progress, With<Player>>,
    list: Single<Entity, With<SkillList>>,
    mut texts: ParamSet<(
        Single<&mut Text, With<SkillTitle>>,
        Single<&mut Text, With<ClassSummary>>,
    )>,
    mut shown: Local<Option<Job>>,
) {
    let job = progress.job;
    if *shown == Some(job) {
        return;
    }
    *shown = Some(job);
    set_text(&mut texts.p0(), format!("Skills: {}", job.name()));
    set_text(&mut texts.p1(), job.summary().to_string());
    let mut list = commands.entity(*list);
    list.despawn_children();
    let skills: Vec<SkillId> = if job == Job::Novice {
        SkillId::of(Job::Novice).collect()
    } else {
        SkillId::of(job).chain(SkillId::of(Job::Novice)).collect()
    };
    list.with_children(|list| {
        for id in skills {
            skill_row(list, &icons, id);
        }
    });
}

fn skill_row(list: &mut ChildSpawnerCommands, icons: &SkillIcons, id: SkillId) {
    let def = id.def();
    // One line per skill, as in RO: the description is in the tooltip (hover the row).
    list.spawn((
        Node {
            align_items: AlignItems::Center,
            column_gap: Val::Px(8.0),
            padding: UiRect::vertical(Val::Px(4.0)),
            border: UiRect::top(Val::Px(1.0)),
            ..default()
        },
        BorderColor::all(Color::srgba(1.0, 1.0, 1.0, 0.08)),
    ))
    .observe(tip_on(Tip::Skill(id)))
    .observe(tip_off)
    .with_children(|row| {
        row.spawn((
            SkillSource::Window(id),
            ImageNode::new(icons.get(id)),
            Node {
                width: Val::Px(LIST_ICON),
                height: Val::Px(LIST_ICON),
                flex_shrink: 0.0,
                ..default()
            },
        ))
        .observe(start_drag)
        .observe(follow_drag)
        .observe(end_drag);
        row.spawn(Node {
            flex_direction: FlexDirection::Column,
            flex_grow: 1.0,
            flex_basis: Val::Px(0.0),
            ..default()
        })
        .with_children(|entry| {
            entry.spawn((text(def.name, 14.0, Color::WHITE), TextLayout::no_wrap()));
            entry.spawn((SkillNote(id), text("", 11.0, GOLD)));
        });
        row.spawn((
            SkillLevelText(id),
            text("", 12.0, TEXT),
            TextLayout::no_wrap(),
            Node {
                width: Val::Px(74.0),
                flex_shrink: 0.0,
                ..default()
            },
        ));
        // Empty cells keep the buttons lined up down the window.
        let gap = |width: f32| Node {
            width: Val::Px(width),
            flex_shrink: 0.0,
            ..default()
        };
        if def.learning == Learning::Points {
            row.spawn(button(RaiseButton(id), "+", 22.0));
        } else {
            row.spawn(gap(22.0));
        }
        if def.kind == SkillKind::Active {
            row.spawn(button(UseButton(id), "Use", 40.0));
        } else {
            row.spawn(gap(40.0));
        }
    });
}

#[allow(clippy::type_complexity)]
fn skill_buttons(
    raises: Query<(&Interaction, &RaiseButton), Changed<Interaction>>,
    uses: Query<(&Interaction, &UseButton), Changed<Interaction>>,
    player: Single<(&mut Skills, &mut Progress), With<Player>>,
    mut use_skill: MessageWriter<UseSkill>,
) {
    let (mut skills, mut progress) = player.into_inner();
    for (interaction, button) in &raises {
        if *interaction == Interaction::Pressed {
            // Work on copies, so change detection only fires for a real raise.
            let (mut raised, mut spent) = (skills.clone(), progress.clone());
            if raised.raise(button.0, &mut spent) {
                *skills = raised;
                *progress = spent;
            }
        }
    }
    for (interaction, button) in &uses {
        if *interaction == Interaction::Pressed {
            use_skill.write(UseSkill(button.0));
        }
    }
}

/// What the window says under a skill's name: its cost now, and what raising it needs.
fn skill_note(id: SkillId, skills: &Skills, progress: &Progress, slot: Option<usize>) -> String {
    let def = id.def();
    let level = skills.level(id);
    let mut parts = Vec::new();
    match def.kind {
        SkillKind::Active if level > 0 => {
            let mut cost = format!("{} SP", id.sp(level));
            let cast = id.cast_time(level);
            if cast > 0.0 {
                cost += &format!(", cast {cast:.1} s");
            }
            if let Some(slot) = slot {
                cost += &format!(", key {}", slot + 1);
            }
            parts.push(cost);
        }
        SkillKind::Passive if level > 0 => parts.push("Passive".to_string()),
        _ => {}
    }
    // Only what stands in the way: a teacher, another class, a missing prerequisite. (A lit [+]
    // says it can be raised; the level says when it's mastered.)
    let blocked = level < def.max_level && !(matches!(def.learning, Learning::Quest { .. }) && level > 0);
    if let Some(why) = skills.cannot_raise(id, progress).filter(|_| blocked)
        && !why.starts_with("No skill points")
    {
        parts.push(why);
    }
    parts.join("   ")
}

#[allow(clippy::type_complexity)]
fn sync_skill_window(
    window: Single<&Node, With<SkillWindow>>,
    player: Single<(&Skills, &Progress, &Sp, Option<&SkillDelay>), With<Player>>,
    hotbar: Res<Hotbar>,
    mut raises: Query<(&RaiseButton, &Interaction, &mut BackgroundColor), Without<UseButton>>,
    mut uses: Query<(&UseButton, &Interaction, &mut BackgroundColor), Without<RaiseButton>>,
    mut texts: ParamSet<(
        Query<(&SkillLevelText, &mut Text)>,
        Query<(&SkillNote, &mut Text)>,
        Single<&mut Text, With<SkillPointsText>>,
    )>,
) {
    if window.display == Display::None {
        return;
    }
    let (skills, progress, sp, delay) = *player;
    for (level, mut text) in &mut texts.p0() {
        set_text(
            &mut text,
            format!("Lv {} / {}", skills.level(level.0), level.0.def().max_level),
        );
    }
    for (note, mut text) in &mut texts.p1() {
        let slot = hotbar.0.iter().position(|s| *s == Some(note.0));
        set_text(&mut text, skill_note(note.0, skills, progress, slot));
    }
    for (button, interaction, mut background) in &mut raises {
        let can = skills.cannot_raise(button.0, progress).is_none();
        background.set_if_neq(BackgroundColor(button_color(*interaction, can)));
    }
    let ready = delay.is_none_or(|d| d.remaining <= 0.0);
    for (button, interaction, mut background) in &mut uses {
        let level = skills.level(button.0);
        let can = level > 0 && sp.current >= button.0.sp(level) && ready;
        background.set_if_neq(BackgroundColor(button_color(*interaction, can)));
    }
    set_text(
        &mut texts.p2(),
        format!("Skill points: {}   (one per job level)", progress.skill_points),
    );
}

// ---------------------------------------------------------------- the hotbar

fn spawn_hotbar(mut commands: Commands) {
    commands
        .spawn((
            Name::new("Hotbar"),
            BlocksWorldPointer,
            WINDOW_LAYER,
            Node {
                position_type: PositionType::Absolute,
                right: Val::Px(16.0),
                bottom: Val::Px(14.0),
                column_gap: Val::Px(4.0),
                padding: UiRect::all(Val::Px(5.0)),
                border: UiRect::all(Val::Px(1.0)),
                border_radius: BorderRadius::all(Val::Px(6.0)),
                ..default()
            },
            BackgroundColor(PANEL),
            BorderColor::all(PANEL_BORDER),
        ))
        .with_children(|bar| {
            for slot in 0..9 {
                bar.spawn((
                    HotbarSlot(slot),
                    Button,
                    Node {
                        width: Val::Px(SLOT_SIZE),
                        height: Val::Px(SLOT_SIZE),
                        justify_content: JustifyContent::Center,
                        align_items: AlignItems::Center,
                        border_radius: BorderRadius::all(Val::Px(4.0)),
                        overflow: Overflow::clip(),
                        ..default()
                    },
                    BackgroundColor(BUTTON),
                ))
                .observe(
                    move |click: On<Pointer<Click>>, mut hotbar: ResMut<Hotbar>, mut uses: MessageWriter<UseSkill>| {
                        match click.button {
                            PointerButton::Primary => {
                                if let Some(skill) = hotbar.0[slot] {
                                    uses.write(UseSkill(skill));
                                }
                            }
                            PointerButton::Secondary => hotbar.0[slot] = None,
                            PointerButton::Middle => {}
                        }
                    },
                )
                .observe(
                    move |_: On<Pointer<DragDrop>>, mut dragging: ResMut<Dragging>, mut hotbar: ResMut<Hotbar>| {
                        let Some(skill) = dragging.skill else {
                            return;
                        };
                        dragging.dropped = true;
                        match dragging.from {
                            Some(from) => hotbar.0.swap(from, slot),
                            None => {
                                for other in hotbar.0.iter_mut().filter(|s| **s == Some(skill)) {
                                    *other = None;
                                }
                                hotbar.0[slot] = Some(skill);
                            }
                        }
                    },
                )
                .with_children(|cell| {
                    cell.spawn((
                        SlotIcon(slot),
                        SkillSource::Slot(slot),
                        ImageNode::default(),
                        Node {
                            width: Val::Px(SLOT_ICON),
                            height: Val::Px(SLOT_ICON),
                            ..default()
                        },
                        Visibility::Hidden,
                    ))
                    .observe(start_drag)
                    .observe(follow_drag)
                    .observe(end_drag)
                    .observe(move |_: On<Pointer<Over>>, hotbar: Res<Hotbar>, mut tip: ResMut<Tip>| {
                        if let Some(skill) = hotbar.0[slot] {
                            tip.set_if_neq(Tip::Skill(skill));
                        }
                    })
                    .observe(tip_off);
                    cell.spawn((
                        SlotCooldown(slot),
                        Pickable::IGNORE,
                        Node {
                            position_type: PositionType::Absolute,
                            left: Val::Px(0.0),
                            bottom: Val::Px(0.0),
                            width: Val::Percent(100.0),
                            height: Val::Percent(0.0),
                            ..default()
                        },
                        BackgroundColor(Color::srgba(0.0, 0.0, 0.05, 0.65)),
                    ));
                    cell.spawn((
                        SlotKey,
                        Pickable::IGNORE,
                        text((slot + 1).to_string(), 11.0, Color::WHITE),
                        TextShadow::default(),
                        Node {
                            position_type: PositionType::Absolute,
                            left: Val::Px(3.0),
                            top: Val::Px(0.0),
                            ..default()
                        },
                    ));
                    cell.spawn((
                        SlotPadPrompt,
                        Pickable::IGNORE,
                        Node {
                            position_type: PositionType::Absolute,
                            left: Val::Px(2.0),
                            top: Val::Px(2.0),
                            column_gap: Val::Px(1.0),
                            display: Display::None,
                            ..default()
                        },
                    ))
                    .with_children(|prompt| {
                        for part in 0..2 {
                            prompt.spawn((
                                PadGlyph(slot, part),
                                Pickable::IGNORE,
                                ImageNode::default(),
                                Node {
                                    width: Val::Px(14.0),
                                    height: Val::Px(14.0),
                                    ..default()
                                },
                            ));
                        }
                    });
                    cell.spawn((
                        SlotCost(slot),
                        Pickable::IGNORE,
                        text("", 10.0, Color::srgb(0.6, 0.8, 1.0)),
                        TextShadow::default(),
                        Node {
                            position_type: PositionType::Absolute,
                            right: Val::Px(3.0),
                            bottom: Val::Px(0.0),
                            ..default()
                        },
                    ));
                });
            }
        });
}

#[allow(clippy::type_complexity, clippy::too_many_arguments)]
fn sync_hotbar(
    hotbar: Res<Hotbar>,
    icons: Res<SkillIcons>,
    player: Single<(&Skills, &Sp, Option<&SkillDelay>, Option<&Casting>), With<Player>>,
    pads: Query<&Gamepad>,
    mut slots: Query<(&HotbarSlot, &Interaction, &mut BackgroundColor)>,
    mut images: Query<(&SlotIcon, &mut ImageNode, &mut Visibility)>,
    mut shades: Query<(&SlotCooldown, &mut Node)>,
    mut costs: Query<(&SlotCost, &mut Text)>,
) {
    let (skills, sp, delay, casting) = *player;
    let waiting = delay.map_or(0.0, |d| d.remaining / d.total.max(1e-3));
    // Holding L2 (R2) readies slots 1–8 (9) on the pad.
    let held = |button| pads.iter().any(|pad| pad.pressed(button));
    let (l2, r2) = (held(GamepadButton::LeftTrigger2), held(GamepadButton::RightTrigger2));
    for (slot, interaction, mut background) in &mut slots {
        let skill = hotbar.0[slot.0];
        let readied = if slot.0 < 8 { l2 } else { r2 };
        let lit = readied
            || skill.is_some()
                && (*interaction != Interaction::None || casting.is_some_and(|c| Some(c.skill) == skill));
        background.set_if_neq(BackgroundColor(if lit { BUTTON_HOVER } else { BUTTON }));
    }
    for (slot, mut image, mut visibility) in &mut images {
        let Some(skill) = hotbar.0[slot.0] else {
            visibility.set_if_neq(Visibility::Hidden);
            continue;
        };
        visibility.set_if_neq(Visibility::Inherited);
        let icon = icons.get(skill);
        if image.image != icon {
            image.image = icon;
        }
        let usable = sp.current >= skill.sp(skills.level(skill));
        let tint = if usable {
            Color::WHITE
        } else {
            Color::srgb(0.4, 0.4, 0.45)
        };
        if image.color != tint {
            image.color = tint;
        }
    }
    for (shade, mut node) in &mut shades {
        let height = Val::Percent(if hotbar.0[shade.0].is_some() {
            waiting * 100.0
        } else {
            0.0
        });
        if node.height != height {
            node.height = height;
        }
    }
    for (cost, mut text) in &mut costs {
        let value = hotbar.0[cost.0].map_or(String::new(), |s| s.sp(skills.level(s)).to_string());
        set_text(&mut text, value);
    }
}

/// Slots show their key numbers, or their pad buttons once the pad is in use.
#[allow(clippy::type_complexity)]
fn sync_slot_prompts(
    (last, style): (Res<LastInput>, Res<PadStyle>),
    glyphs: Res<PadGlyphs>,
    mut keys: Query<&mut Visibility, With<SlotKey>>,
    mut prompts: Query<&mut Node, With<SlotPadPrompt>>,
    mut images: Query<(&PadGlyph, &mut ImageNode)>,
    mut shown: Local<Option<(LastInput, PadStyle)>>,
) {
    if *shown == Some((*last, *style)) {
        return;
    }
    *shown = Some((*last, *style));
    let pad = *last == LastInput::Pad;
    for mut visibility in &mut keys {
        *visibility = if pad { Visibility::Hidden } else { Visibility::Inherited };
    }
    for mut node in &mut prompts {
        node.display = if pad { Display::Flex } else { Display::None };
    }
    for (glyph, mut image) in &mut images {
        let (held, button) = slot_buttons(glyph.0, *style);
        let name = if glyph.1 == 0 { held } else { button };
        image.image = glyphs.0.get(name).cloned().unwrap_or_default();
    }
}

// ---------------------------------------------------------------- dragging and tooltips

fn spawn_drag_ghost(mut commands: Commands) {
    commands.spawn((
        Name::new("Dragged Skill"),
        DragGhost,
        Pickable::IGNORE,
        ImageNode::default().with_color(Color::srgba(1.0, 1.0, 1.0, 0.8)),
        Node {
            position_type: PositionType::Absolute,
            width: Val::Px(SLOT_ICON),
            height: Val::Px(SLOT_ICON),
            ..default()
        },
        GlobalZIndex(90),
        Visibility::Hidden,
    ));
}

#[allow(clippy::type_complexity)]
fn start_drag(
    start: On<Pointer<DragStart>>,
    sources: Query<&SkillSource>,
    hotbar: Res<Hotbar>,
    player: Single<&Skills, With<Player>>,
    icons: Res<SkillIcons>,
    mut dragging: ResMut<Dragging>,
    ghost: Single<(&mut ImageNode, &mut Node, &mut Visibility), With<DragGhost>>,
) {
    if start.button != PointerButton::Primary {
        return;
    }
    let Ok(source) = sources.get(start.entity) else {
        return;
    };
    let (skill, from) = match *source {
        SkillSource::Window(id) => (Some(id), None),
        SkillSource::Slot(slot) => (hotbar.0[slot], Some(slot)),
    };
    // Only learned active skills go on the bar.
    let Some(skill) = skill.filter(|s| s.def().kind == SkillKind::Active && player.knows(*s)) else {
        return;
    };
    *dragging = Dragging {
        skill: Some(skill),
        from,
        dropped: false,
    };
    let (mut image, mut node, mut visibility) = ghost.into_inner();
    image.image = icons.get(skill);
    let at = start.pointer_location.position;
    node.left = Val::Px(at.x - SLOT_ICON / 2.0);
    node.top = Val::Px(at.y - SLOT_ICON / 2.0);
    *visibility = Visibility::Inherited;
}

fn follow_drag(drag: On<Pointer<Drag>>, dragging: Res<Dragging>, mut ghost: Single<&mut Node, With<DragGhost>>) {
    if dragging.skill.is_some() {
        let at = drag.pointer_location.position;
        ghost.left = Val::Px(at.x - SLOT_ICON / 2.0);
        ghost.top = Val::Px(at.y - SLOT_ICON / 2.0);
    }
}

/// A drag that ends anywhere but a slot takes a hotbar skill off the bar.
fn end_drag(
    _: On<Pointer<DragEnd>>,
    mut dragging: ResMut<Dragging>,
    mut hotbar: ResMut<Hotbar>,
    mut ghost: Single<&mut Visibility, With<DragGhost>>,
) {
    if dragging.skill.is_some()
        && !dragging.dropped
        && let Some(from) = dragging.from
    {
        hotbar.0[from] = None;
    }
    *dragging = Dragging::default();
    **ghost = Visibility::Hidden;
}

/// An observer showing the tooltip for `tip` while the mouse is over its icon.
fn tip_on(tip: Tip) -> impl Fn(On<Pointer<Over>>, ResMut<Tip>) {
    move |_, mut shown| {
        shown.set_if_neq(tip);
    }
}

fn tip_off(_: On<Pointer<Out>>, mut shown: ResMut<Tip>) {
    shown.set_if_neq(Tip::None);
}

fn spawn_tooltip(mut commands: Commands) {
    commands
        .spawn((
            Name::new("Skill Tooltip"),
            Tooltip,
            Pickable::IGNORE,
            Node {
                position_type: PositionType::Absolute,
                max_width: Val::Px(280.0),
                flex_direction: FlexDirection::Column,
                row_gap: Val::Px(3.0),
                padding: UiRect::all(Val::Px(8.0)),
                border: UiRect::all(Val::Px(1.0)),
                border_radius: BorderRadius::all(Val::Px(5.0)),
                display: Display::None,
                ..default()
            },
            BackgroundColor(Color::srgba(0.04, 0.05, 0.08, 0.95)),
            BorderColor::all(Color::srgba(1.0, 0.84, 0.35, 0.5)),
            GlobalZIndex(80),
        ))
        .with_children(|tip| {
            tip.spawn((TooltipTitle, Pickable::IGNORE, text("", 14.0, GOLD)));
            tip.spawn((TooltipBody, Pickable::IGNORE, text("", 12.0, TEXT)));
        });
}

/// What a skill's tooltip says at the character's level of it (or its first level).
fn skill_tip(id: SkillId, level: u8) -> (String, String) {
    let def = id.def();
    let shown = level.max(1);
    let title = format!("{}   Lv {level} / {}", def.name, def.max_level);
    let mut lines = vec![format!("{} skill", def.job.name())];
    if def.kind == SkillKind::Active {
        let mut numbers = format!("SP {}", id.sp(shown));
        let cast = id.cast_time(shown);
        if cast > 0.0 {
            numbers += &format!("   Cast {cast:.1} s");
        }
        numbers += &format!("   Delay {:.1} s", id.delay(shown));
        if let Some(area) = id.area() {
            numbers += &format!("   Area {area} cells");
        }
        lines.push(numbers);
    } else {
        lines.push("Passive: always working once learned.".to_string());
    }
    lines.push(def.description.to_string());
    (title, lines.join("\n"))
}

#[allow(clippy::type_complexity)]
fn sync_tooltip(
    tip: Res<Tip>,
    window: Single<&Window, With<PrimaryWindow>>,
    player: Single<(&Skills, &Buffs), With<Player>>,
    mut tooltip: Single<&mut Node, With<Tooltip>>,
    mut texts: ParamSet<(
        Single<&mut Text, With<TooltipTitle>>,
        Single<&mut Text, With<TooltipBody>>,
    )>,
) {
    let (skills, buffs) = *player;
    let (title, body) = match *tip {
        Tip::None => {
            tooltip.display = Display::None;
            return;
        }
        Tip::Skill(id) => skill_tip(id, skills.level(id)),
        Tip::Buff(kind) => {
            let left = buffs.0.iter().find(|b| b.kind == kind).map_or(0.0, |b| b.remaining);
            let what = match kind {
                BuffKind::Blessing => "STR, DEX and INT raised.",
                BuffKind::IncreaseAgi => "AGI raised, walking 25% faster.",
                BuffKind::LoudExclamation => "STR +4.",
            };
            (kind.name().to_string(), format!("{what}\n{} left", time_left(left)))
        }
    };
    set_text(&mut texts.p0(), title);
    set_text(&mut texts.p1(), body);
    let Some(cursor) = window.cursor_position() else {
        tooltip.display = Display::None;
        return;
    };
    // Above and to the right of the cursor, kept on screen.
    tooltip.display = Display::Flex;
    tooltip.left = Val::Px((cursor.x + 14.0).min(window.width() - 290.0).max(4.0));
    tooltip.bottom = Val::Px((window.height() - cursor.y + 14.0).max(4.0));
}

fn time_left(seconds: f32) -> String {
    let seconds = seconds.max(0.0).ceil() as u32;
    if seconds >= 60 {
        format!("{}m {:02}s", seconds / 60, seconds % 60)
    } else {
        format!("{seconds}s")
    }
}

// ---------------------------------------------------------------- the cast bar and buff bar

fn spawn_cast_bar(mut commands: Commands) {
    commands
        .spawn((
            Name::new("Cast Bar"),
            CastBar,
            Pickable::IGNORE,
            Node {
                position_type: PositionType::Absolute,
                width: Val::Px(CAST_BAR_WIDTH + 40.0),
                flex_direction: FlexDirection::Column,
                align_items: AlignItems::Center,
                row_gap: Val::Px(2.0),
                ..default()
            },
            Visibility::Hidden,
        ))
        .with_children(|bar| {
            bar.spawn((CastBarName, text("", 12.0, Color::WHITE), TextShadow::default()));
            bar.spawn((
                Node {
                    width: Val::Px(CAST_BAR_WIDTH),
                    height: Val::Px(7.0),
                    border: UiRect::all(Val::Px(1.0)),
                    border_radius: BorderRadius::all(Val::Px(2.0)),
                    overflow: Overflow::clip(),
                    ..default()
                },
                BackgroundColor(Color::srgba(0.0, 0.0, 0.0, 0.6)),
                BorderColor::all(Color::srgba(0.0, 0.0, 0.0, 0.8)),
            ))
            .with_child((
                CastBarFill,
                Node {
                    width: Val::Percent(0.0),
                    height: Val::Percent(100.0),
                    ..default()
                },
                BackgroundColor(Color::srgb(0.75, 0.55, 1.0)),
            ));
        });
}

/// The cast bar floats over the player's head while a cast with a cast time runs.
#[allow(clippy::type_complexity)]
fn sync_cast_bar(
    camera: Single<(&Camera, &GlobalTransform), With<MainCamera>>,
    curve: Res<WorldCurve>,
    player: Single<(&Transform, Option<&Casting>), With<Player>>,
    bar: Single<(&mut Node, &mut Visibility), (With<CastBar>, Without<CastBarFill>)>,
    mut fill: Single<&mut Node, (With<CastBarFill>, Without<CastBar>)>,
    mut name: Single<&mut Text, With<CastBarName>>,
) {
    let (transform, casting) = *player;
    let (mut node, mut visibility) = bar.into_inner();
    let Some(cast) = casting.filter(|c| c.total > 0.0) else {
        visibility.set_if_neq(Visibility::Hidden);
        return;
    };
    let (camera, camera_transform) = *camera;
    let Some(screen) = curve.to_viewport(
        camera,
        camera_transform,
        transform.translation + Vec3::Y * 3.3 * SPRITE_SCALE,
    ) else {
        return;
    };
    node.left = Val::Px(screen.x - (CAST_BAR_WIDTH + 40.0) / 2.0);
    node.top = Val::Px(screen.y - 24.0);
    fill.width = Val::Percent(100.0 * (1.0 - cast.remaining / cast.total).clamp(0.0, 1.0));
    set_text(&mut name, cast.skill.def().name.to_string());
    visibility.set_if_neq(Visibility::Inherited);
}

fn spawn_buff_bar(mut commands: Commands) {
    commands.spawn((
        Name::new("Buff Bar"),
        BuffBar,
        Node {
            position_type: PositionType::Absolute,
            left: Val::Px(312.0),
            top: Val::Px(12.0),
            column_gap: Val::Px(6.0),
            ..default()
        },
    ));
}

/// One icon per buff with its time left; the row is rebuilt when buffs come or go.
fn sync_buff_bar(
    mut commands: Commands,
    icons: Res<SkillIcons>,
    player: Single<&Buffs, With<Player>>,
    bar: Single<Entity, With<BuffBar>>,
    mut times: Query<(&BuffTime, &mut Text)>,
    mut shown: Local<Vec<BuffKind>>,
) {
    let kinds: Vec<BuffKind> = player.0.iter().map(|b| b.kind).collect();
    if *shown != kinds {
        *shown = kinds.clone();
        let mut bar = commands.entity(*bar);
        bar.despawn_children();
        bar.with_children(|bar| {
            for kind in kinds {
                bar.spawn(Node {
                    flex_direction: FlexDirection::Column,
                    align_items: AlignItems::Center,
                    ..default()
                })
                .with_children(|buff| {
                    buff.spawn((
                        ImageNode::new(icons.get(kind.skill())),
                        Node {
                            width: Val::Px(BUFF_ICON),
                            height: Val::Px(BUFF_ICON),
                            border: UiRect::all(Val::Px(1.0)),
                            ..default()
                        },
                        BorderColor::all(GOLD),
                    ))
                    .observe(tip_on(Tip::Buff(kind)))
                    .observe(tip_off);
                    buff.spawn((
                        BuffTime(kind),
                        Pickable::IGNORE,
                        text("", 11.0, Color::WHITE),
                        TextShadow::default(),
                    ));
                });
            }
        });
        return;
    }
    for (time, mut text) in &mut times {
        let left = player.0.iter().find(|b| b.kind == time.0).map_or(0.0, |b| b.remaining);
        set_text(&mut text, time_left(left));
    }
}
