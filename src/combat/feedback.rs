//! Combat feedback: RO-style damage numbers drawn with the bitmap font in
//! `ui/damage_font.png` (they burst out big, arc over and fall while shrinking and fading; a crit
//! bursts bigger and shudders), HP bars under units (the player's always, a monster's once hurt)
//! with a pale trail of the HP just lost that drains after a moment, and name labels.

use bevy::{
    image::{ImageLoaderSettings, ImageSampler},
    prelude::*,
};

use super::tactics::EdgeFlags;
use super::{DamageDealt, Healed, Health, HitOutcome};
use crate::camera::{MainCamera, update_camera_rig};
use crate::interior::Shrouded;
use crate::mobs::{Dying, Mob};
use crate::net::RemotePlayer;
use crate::player::Player;
use crate::sprite3d::{LayerRole, SpriteLayer, SpriteQuad};
use crate::targeting::{Hovered, Targeting};
use crate::world_curve::WorldCurve;

pub struct FeedbackPlugin;

impl Plugin for FeedbackPlugin {
    fn build(&self, app: &mut App) {
        app.add_systems(Startup, load_damage_font).add_systems(
            Update,
            (
                spawn_damage_numbers,
                animate_damage_numbers,
                sync_hp_bars,
                sync_name_labels,
            )
                .chain()
                .after(update_camera_rig),
        );
    }
}

/// The name shown under a unit.
#[derive(Component, Reflect, Clone, Debug)]
#[reflect(Component)]
pub struct DisplayName(pub String);

const BAR_WIDTH: f32 = 44.0;
/// Monsters further than this from the player (cells) show no name, unless the mouse is over
/// them or they're the target: a field full of names is noise.
const MONSTER_NAME_RANGE: f32 = 10.0;
/// How far away everyone else's are (cells): beyond the view, where the bent ground hides them.
const NAME_RANGE: f32 = 36.0;
const LABEL_WIDTH: f32 = 200.0;

/// Glyphs in `ui/damage_font.png`: (x, width) of 0–9, then K and M; all 48 px tall at y = 2.
const GLYPHS: [(f32, f32); 12] = [
    (2.0, 36.0),
    (40.0, 37.0),
    (79.0, 37.0),
    (118.0, 36.0),
    (156.0, 37.0),
    (195.0, 36.0),
    (233.0, 36.0),
    (271.0, 36.0),
    (309.0, 36.0),
    (347.0, 36.0),
    (385.0, 37.0),
    (424.0, 49.0),
];
const GLYPH_TOP: f32 = 2.0;
const GLYPH_HEIGHT: f32 = 48.0;
const GLYPH_K: usize = 10;
const GLYPH_M: usize = 11;
/// Neighbouring glyphs overlap by this many font pixels (their drop shadows tuck under).
const GLYPH_OVERLAP: f32 = 6.0;

/// Screen size of the font: normal hits at half its native size, crits bigger.
const NORMAL_SCALE: f32 = 0.5;
const CRIT_SCALE: f32 = 0.72;
/// The flight: up and sideways, then gravity pulls it down; it shrinks and fades as it falls.
const NUMBER_SECS: f32 = 1.1;
const RISE_SPEED: f32 = 170.0;
const GRAVITY: f32 = 380.0;
const DRIFT_SPEED: f32 = 45.0;
const END_SCALE: f32 = 0.4;
const FADE_FROM: f32 = 0.35;
/// Numbers burst out this much bigger (a crit more) and snap to size at `POP_RATE`.
const POP: f32 = 0.55;
const CRIT_POP: f32 = 0.9;
const POP_RATE: f32 = 18.0;
/// A crit's number shudders sideways for this long.
const CRIT_SHUDDER_SECS: f32 = 0.18;
/// The HP bar's trail of lost HP waits this long, then drains at this many percent a second.
const TRAIL_HOLD_SECS: f32 = 0.35;
const TRAIL_DRAIN: f32 = 90.0;

#[derive(Resource)]
struct DamageFont(Handle<Image>);

/// The font is shown at shrinking, non-integer sizes, so it is sampled smoothly; everything
/// else in the game stays nearest-neighbour.
fn load_damage_font(mut commands: Commands, asset_server: Res<AssetServer>) {
    let font = asset_server
        .load_builder()
        .with_settings(|s: &mut ImageLoaderSettings| s.sampler = ImageSampler::linear())
        .load("ui/damage_font.png");
    commands.insert_resource(DamageFont(font));
}

#[derive(Component)]
struct DamageNumber {
    /// World point on top of the target where the number starts.
    anchor: Vec3,
    age: f32,
    /// Sideways screen speed (px/s); alternates so consecutive numbers fan out.
    drift: f32,
    /// Laid-out size at the start scale, for centring.
    size: Vec2,
    /// How much bigger it bursts out (see [`POP`]), and whether it shudders (a crit).
    pop: f32,
    shudder: bool,
}

/// The glyphs for a damage value: the full number below 100 000, then K, then M.
fn damage_glyphs(damage: i32) -> Vec<usize> {
    let damage = damage.max(0);
    let (value, suffix) = if damage >= 10_000_000 {
        (damage / 1_000_000, Some(GLYPH_M))
    } else if damage >= 100_000 {
        (damage / 1_000, Some(GLYPH_K))
    } else {
        (damage, None)
    };
    value
        .to_string()
        .bytes()
        .map(|b| (b - b'0') as usize)
        .chain(suffix)
        .collect()
}

/// Size of the words over a number, and the box each line of them is centred in (px).
const WORD_SIZE: f32 = 18.0;
const WORD_LINE: Vec2 = Vec2::new(180.0, 19.0);
/// At most this many words: the strongest ones.
const MAX_WORDS: usize = 2;

/// The colour of an edge's word, so each can be told at a glance.
fn word_color(edge: u8) -> Color {
    match edge {
        EdgeFlags::EXPOSED => Color::srgb(1.0, 0.55, 0.15),
        EdgeFlags::AMBUSH => Color::srgb(0.8, 0.58, 1.0),
        EdgeFlags::BACK => Color::srgb(0.4, 0.9, 1.0),
        EdgeFlags::WEAK => Color::srgb(1.0, 0.45, 0.65),
        EdgeFlags::HIGH => Color::srgb(0.65, 0.95, 0.55),
        _ => Color::srgb(0.68, 0.7, 0.76),
    }
}

/// What a number shows.
enum Shown {
    Miss,
    Value {
        value: i32,
        tint: Color,
        scale: f32,
        crit: bool,
        /// What the player did right (or an element the monster resists): see [`EdgeFlags`].
        edge: EdgeFlags,
    },
}

#[allow(clippy::too_many_arguments)]
fn spawn_damage_numbers(
    mut commands: Commands,
    font: Res<DamageFont>,
    (mut damage, mut heals): (MessageReader<DamageDealt>, MessageReader<Healed>),
    mut count: Local<u32>,
    camera: Single<(&Camera, &GlobalTransform), With<MainCamera>>,
    curve: Res<WorldCurve>,
    units: Query<(&Transform, &Children)>,
    (players, me): (
        Query<(), Or<(With<Player>, With<RemotePlayer>)>>,
        Query<(), With<Player>>,
    ),
    quads: Query<(&SpriteQuad, &SpriteLayer)>,
) {
    let (camera, camera_transform) = *camera;
    // Damage players take is red; damage they deal is white; crits are yellow and bigger; heals
    // are green. The player's own blows also name what made them stronger.
    let hits = damage.read().map(|hit| {
        let edge = if me.contains(hit.attacker) {
            hit.edge
        } else {
            EdgeFlags::default()
        };
        let shown = match hit.outcome {
            HitOutcome::Miss => Shown::Miss,
            HitOutcome::Crit(value) => Shown::Value {
                value,
                tint: Color::srgb(1.0, 0.86, 0.25),
                scale: CRIT_SCALE,
                crit: true,
                edge,
            },
            HitOutcome::Hit(value) => Shown::Value {
                value,
                tint: if players.contains(hit.target) {
                    Color::srgb(1.0, 0.42, 0.38)
                } else {
                    Color::WHITE
                },
                scale: NORMAL_SCALE,
                crit: false,
                edge,
            },
        };
        (hit.target, shown)
    });
    let healed = heals.read().map(|heal| {
        let shown = Shown::Value {
            value: heal.amount,
            tint: Color::srgb(0.45, 1.0, 0.45),
            scale: NORMAL_SCALE,
            crit: false,
            edge: EdgeFlags::default(),
        };
        (heal.target, shown)
    });
    let numbers: Vec<(Entity, Shown)> = hits.chain(healed).collect();
    for (target, shown) in numbers {
        let Ok((transform, children)) = units.get(target) else {
            continue;
        };
        // Start on top of the target's sprite (not its swung weapon): the middle of its highest
        // quad's top edge.
        let top = children
            .iter()
            .filter_map(|c| quads.get(c).ok())
            .filter(|(_, layer)| layer.role != LayerRole::Weapon)
            .map(|(q, _)| q)
            .map(|q| (q.corners[2] + q.corners[3]) / 2.0)
            .max_by(|a, b| a.y.total_cmp(&b.y))
            .unwrap_or(Vec3::Y);
        let anchor = transform.translation + top + Vec3::Y * 0.1;
        *count += 1;
        let side = if count.is_multiple_of(2) { 1.0 } else { -1.0 };
        let drift = side * (DRIFT_SPEED + (*count * 7 % 20) as f32);
        let Some(screen) = curve.to_viewport(camera, camera_transform, anchor) else {
            continue;
        };

        let (damage, tint, scale, crit, edge) = match shown {
            Shown::Miss => {
                let size = Vec2::new(80.0, 24.0);
                commands.spawn((
                    Name::new("Damage Number"),
                    DamageNumber {
                        anchor,
                        age: 0.0,
                        drift,
                        size,
                        pop: POP * 0.4,
                        shudder: false,
                    },
                    Text::new("Miss"),
                    TextFont::from_font_size(18.0),
                    TextColor(Color::srgb(0.85, 0.85, 0.9)),
                    TextShadow {
                        offset: Vec2::splat(2.0),
                        color: Color::srgba(0.0, 0.0, 0.0, 0.85),
                    },
                    TextLayout {
                        justify: Justify::Center,
                        ..default()
                    },
                    number_node(screen, size),
                    UiTransform::IDENTITY,
                ));
                continue;
            }
            Shown::Value {
                value,
                tint,
                scale,
                crit,
                edge,
            } => (value, tint, scale, crit, edge),
        };
        let glyphs = damage_glyphs(damage);
        let width =
            glyphs.iter().map(|&g| GLYPHS[g].1).sum::<f32>() - glyphs.len().saturating_sub(1) as f32 * GLYPH_OVERLAP;
        let size = Vec2::new(width, GLYPH_HEIGHT) * scale;
        commands
            .spawn((
                Name::new("Damage Number"),
                DamageNumber {
                    anchor,
                    age: 0.0,
                    drift,
                    size,
                    pop: if crit { CRIT_POP } else { POP },
                    shudder: crit,
                },
                number_node(screen, size),
                UiTransform::IDENTITY,
            ))
            .with_children(|number| {
                for (i, &glyph) in glyphs.iter().enumerate() {
                    let (x, w) = GLYPHS[glyph];
                    number.spawn((
                        ImageNode::new(font.0.clone())
                            .with_rect(Rect::new(x, GLYPH_TOP, x + w, GLYPH_TOP + GLYPH_HEIGHT))
                            .with_color(tint),
                        Node {
                            width: Val::Px(w * scale),
                            height: Val::Px(GLYPH_HEIGHT * scale),
                            margin: UiRect::left(Val::Px(if i == 0 { 0.0 } else { -GLYPH_OVERLAP * scale })),
                            ..default()
                        },
                    ));
                }
                // Stacked above the number, the strongest at the top; they move with it.
                let words: Vec<_> = edge.labels().into_iter().take(MAX_WORDS).collect();
                let lines = words.len();
                for (i, (bit, word)) in words.into_iter().enumerate() {
                    number.spawn((
                        Text::new(word),
                        TextFont::from_font_size(WORD_SIZE),
                        TextColor(word_color(bit)),
                        TextShadow {
                            offset: Vec2::splat(1.5),
                            color: Color::srgba(0.0, 0.0, 0.0, 0.9),
                        },
                        TextLayout {
                            justify: Justify::Center,
                            ..default()
                        },
                        Node {
                            position_type: PositionType::Absolute,
                            width: Val::Px(WORD_LINE.x),
                            height: Val::Px(WORD_LINE.y),
                            left: Val::Px((size.x - WORD_LINE.x) / 2.0),
                            top: Val::Px(-WORD_LINE.y * (lines - i) as f32),
                            ..default()
                        },
                    ));
                }
            });
    }
}

/// An absolutely placed row centred on a screen point.
fn number_node(center: Vec2, size: Vec2) -> Node {
    Node {
        position_type: PositionType::Absolute,
        flex_direction: FlexDirection::Row,
        width: Val::Px(size.x),
        height: Val::Px(size.y),
        left: Val::Px(center.x - size.x / 2.0),
        top: Val::Px(center.y - size.y / 2.0),
        ..default()
    }
}

/// The RO arc: up and sideways, then falling, shrinking and fading.
fn animate_damage_numbers(
    mut commands: Commands,
    time: Res<Time>,
    camera: Single<(&Camera, &GlobalTransform), With<MainCamera>>,
    curve: Res<WorldCurve>,
    mut numbers: Query<(
        Entity,
        &mut DamageNumber,
        &mut Node,
        &mut UiTransform,
        Option<&mut TextColor>,
        Option<&Children>,
    )>,
    mut glyphs: Query<&mut ImageNode>,
    mut words: Query<(&mut TextColor, &mut TextShadow), Without<DamageNumber>>,
) {
    let (camera, camera_transform) = *camera;
    for (entity, mut number, mut node, mut transform, text_color, children) in &mut numbers {
        number.age += time.delta_secs();
        let t = number.age;
        if t >= NUMBER_SECS {
            commands.entity(entity).despawn();
            continue;
        }
        let Some(start) = curve.to_viewport(camera, camera_transform, number.anchor) else {
            continue;
        };
        // Screen y points down: rise first, then gravity wins.
        let mut offset = Vec2::new(number.drift * t, -RISE_SPEED * t + 0.5 * GRAVITY * t * t);
        if number.shudder && t < CRIT_SHUDDER_SECS {
            offset.x += (t * 120.0).sin() * 6.0 * (1.0 - t / CRIT_SHUDDER_SECS);
        }
        let center = start + offset - Vec2::Y * number.size.y / 2.0;
        node.left = Val::Px(center.x - number.size.x / 2.0);
        node.top = Val::Px(center.y - number.size.y / 2.0);
        let progress = t / NUMBER_SECS;
        // It bursts out big and snaps to size, then shrinks as it falls.
        let pop = 1.0 + number.pop * (-t * POP_RATE).exp();
        transform.scale = Vec2::splat(pop * (1.0 + (END_SCALE - 1.0) * progress));
        let alpha = 1.0 - ((t - FADE_FROM) / (NUMBER_SECS - FADE_FROM)).clamp(0.0, 1.0);
        if let Some(mut color) = text_color {
            color.0.set_alpha(alpha);
        }
        for child in children.into_iter().flatten() {
            if let Ok(mut glyph) = glyphs.get_mut(*child) {
                glyph.color.set_alpha(alpha);
            } else if let Ok((mut word, mut shadow)) = words.get_mut(*child) {
                word.0.set_alpha(alpha);
                shadow.color.set_alpha(alpha * 0.9);
            }
        }
    }
}

/// Positions an absolutely placed node of `width` centred under a world point.
fn place(
    node: &mut Node,
    curve: &WorldCurve,
    camera: &Camera,
    camera_transform: &GlobalTransform,
    world: Vec3,
    width: f32,
    dy: f32,
) {
    if let Some(screen) = curve.to_viewport(camera, camera_transform, world) {
        node.left = Val::Px(screen.x - width / 2.0);
        node.top = Val::Px(screen.y + dy);
    }
}

#[derive(Component)]
struct HpBar {
    owner: Entity,
}

#[derive(Component)]
struct HpBarFill;

/// The pale trail behind an HP bar's fill: the HP just lost, draining after a moment.
#[derive(Component)]
struct HpBarTrail {
    /// Percent shown, seconds before it starts draining, and the fill's percent last frame.
    percent: f32,
    hold: f32,
    last: f32,
}

/// Links a unit to its HP bar node.
#[derive(Component)]
struct HasHpBar(Entity);

#[allow(clippy::type_complexity)]
fn sync_hp_bars(
    mut commands: Commands,
    camera: Single<(&Camera, &GlobalTransform), With<MainCamera>>,
    curve: Res<WorldCurve>,
    units: Query<
        (
            Entity,
            &Health,
            &Transform,
            Option<&HasHpBar>,
            Has<Player>,
            Has<RemotePlayer>,
            Has<Dying>,
            Has<Shrouded>,
        ),
        Or<(With<Mob>, With<Player>, With<RemotePlayer>)>,
    >,
    mut bars: Query<(Entity, &HpBar, &mut Node, &Children)>,
    mut fills: Query<&mut Node, (With<HpBarFill>, Without<HpBar>, Without<HpBarTrail>)>,
    mut trails: Query<(&mut Node, &mut HpBarTrail), (Without<HpBar>, Without<HpBarFill>)>,
    time: Res<Time>,
) {
    let (camera, camera_transform) = *camera;

    for (entity, health, _, bar, local, remote, dying, _) in &units {
        // Every player character (this one and the party's) shows its bar; monsters once hurt.
        let is_player = local || remote;
        let show = is_player || (health.current < health.max && !dying);
        match (show, bar) {
            (true, None) => {
                let fill_color = if is_player {
                    Color::srgb(0.3, 0.85, 0.35)
                } else {
                    Color::srgb(0.9, 0.2, 0.15)
                };
                let bar = commands
                    .spawn((
                        Name::new("HP Bar"),
                        HpBar { owner: entity },
                        Node {
                            position_type: PositionType::Absolute,
                            width: Val::Px(BAR_WIDTH),
                            height: Val::Px(6.0),
                            border: UiRect::all(Val::Px(1.0)),
                            ..default()
                        },
                        BackgroundColor(Color::srgb(0.12, 0.1, 0.1)),
                        BorderColor::all(Color::srgb(0.02, 0.02, 0.03)),
                    ))
                    .with_child((
                        HpBarTrail {
                            percent: 100.0,
                            hold: 0.0,
                            last: 100.0,
                        },
                        Node {
                            position_type: PositionType::Absolute,
                            left: Val::Px(0.0),
                            top: Val::Px(0.0),
                            width: Val::Percent(100.0),
                            height: Val::Percent(100.0),
                            ..default()
                        },
                        BackgroundColor(Color::srgb(1.0, 0.92, 0.75)),
                    ))
                    .with_child((
                        HpBarFill,
                        Node {
                            width: Val::Percent(100.0),
                            height: Val::Percent(100.0),
                            ..default()
                        },
                        BackgroundColor(fill_color),
                    ))
                    .id();
                commands.entity(entity).insert(HasHpBar(bar));
            }
            (false, Some(bar)) => {
                commands.entity(bar.0).despawn();
                commands.entity(entity).remove::<HasHpBar>();
            }
            _ => {}
        }
    }

    for (bar_entity, bar, mut node, children) in &mut bars {
        let Ok((_, health, transform, .., shrouded)) = units.get(bar.owner) else {
            commands.entity(bar_entity).despawn();
            continue;
        };
        // Someone in another room (or indoors while you're out) shows no bar.
        let display = if shrouded { Display::None } else { Display::Flex };
        if node.display != display {
            node.display = display;
        }
        // Just under the unit's feet, like RO.
        place(
            &mut node,
            &curve,
            camera,
            camera_transform,
            transform.translation,
            BAR_WIDTH,
            8.0,
        );
        let percent = 100.0 * health.current.max(0) as f32 / health.max.max(1) as f32;
        for child in children.iter() {
            if let Ok(mut fill) = fills.get_mut(child) {
                fill.width = Val::Percent(percent);
            }
            if let Ok((mut node, mut trail)) = trails.get_mut(child) {
                if percent >= trail.percent {
                    // Healed (or new): no trail.
                    trail.percent = percent;
                    trail.hold = 0.0;
                } else {
                    // A fresh blow restarts the wait; then the trail drains down to the fill.
                    if percent < trail.last {
                        trail.hold = TRAIL_HOLD_SECS;
                    }
                    if trail.hold > 0.0 {
                        trail.hold -= time.delta_secs();
                    } else {
                        trail.percent = (trail.percent - TRAIL_DRAIN * time.delta_secs()).max(percent);
                    }
                }
                trail.last = percent;
                node.width = Val::Percent(trail.percent);
            }
        }
    }
}

#[derive(Component)]
struct NameLabel {
    owner: Entity,
}

/// Links a unit to its name label node.
#[derive(Component)]
struct HasNameLabel(Entity);

/// Names under units, below the HP bar; a dying monster's name goes with it, and a far one's is
/// hidden (see [`MONSTER_NAME_RANGE`]).
#[allow(clippy::too_many_arguments)]
fn sync_name_labels(
    mut commands: Commands,
    camera: Single<(&Camera, &GlobalTransform), With<MainCamera>>,
    curve: Res<WorldCurve>,
    units: Query<(
        Entity,
        &DisplayName,
        &Transform,
        Option<&HasNameLabel>,
        Has<Dying>,
        Has<Shrouded>,
    )>,
    mut labels: Query<(Entity, &NameLabel, &mut Node, &mut Text)>,
    monsters: Query<(), With<Mob>>,
    player: Option<Single<(&Transform, &Targeting), With<Player>>>,
    hovered: Res<Hovered>,
) {
    let (player_at, target) = player.map_or((None, None), |p| (Some(p.0.translation), p.1.target));
    let (camera, camera_transform) = *camera;
    for (entity, name, _, label, dying, _) in &units {
        match (label, dying) {
            (None, false) => {
                let label = commands
                    .spawn((
                        Name::new("Name Label"),
                        NameLabel { owner: entity },
                        Text::new(name.0.clone()),
                        TextFont::from_font_size(13.0),
                        TextColor(Color::srgb(0.97, 0.97, 0.95)),
                        TextShadow {
                            offset: Vec2::splat(1.0),
                            color: Color::srgba(0.0, 0.0, 0.0, 0.9),
                        },
                        TextLayout {
                            justify: Justify::Center,
                            ..default()
                        },
                        Node {
                            position_type: PositionType::Absolute,
                            width: Val::Px(LABEL_WIDTH),
                            ..default()
                        },
                    ))
                    .id();
                commands.entity(entity).insert(HasNameLabel(label));
            }
            (Some(label), true) => {
                commands.entity(label.0).despawn();
                commands.entity(entity).remove::<HasNameLabel>();
            }
            _ => {}
        }
    }
    for (label_entity, label, mut node, mut text) in &mut labels {
        let Ok((_, name, transform, .., shrouded)) = units.get(label.owner) else {
            commands.entity(label_entity).despawn();
            continue;
        };
        let range = if monsters.contains(label.owner) {
            MONSTER_NAME_RANGE
        } else {
            NAME_RANGE
        };
        let far = player_at.is_some_and(|p| p.xz().distance(transform.translation.xz()) > range)
            && hovered.0 != Some(label.owner)
            && target != Some(label.owner);
        let display = if shrouded || far { Display::None } else { Display::Flex };
        if node.display != display {
            node.display = display;
        }
        if text.0 != name.0 {
            text.0 = name.0.clone();
        }
        // Below the HP bar, which sits just under the feet.
        place(
            &mut node,
            &curve,
            camera,
            camera_transform,
            transform.translation,
            LABEL_WIDTH,
            16.0,
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn big_damage_is_abbreviated() {
        assert_eq!(damage_glyphs(0), vec![0]);
        assert_eq!(damage_glyphs(932), vec![9, 3, 2]);
        assert_eq!(damage_glyphs(99_999), vec![9, 9, 9, 9, 9]);
        assert_eq!(damage_glyphs(125_400), vec![1, 2, 5, GLYPH_K]);
        assert_eq!(damage_glyphs(12_000_000), vec![1, 2, GLYPH_M]);
    }
}
