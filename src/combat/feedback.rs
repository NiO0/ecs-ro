//! Combat feedback: RO-style damage numbers drawn with the bitmap font in
//! `ui/damage_font.png` (they pop up from the target, arc over and fall while shrinking and
//! fading), HP bars under units (the player's always, a monster's once hurt), and name labels.

use bevy::{
    image::{ImageLoaderSettings, ImageSampler},
    prelude::*,
};

use super::{DamageDealt, Health, HitOutcome};
use crate::camera::{update_camera_rig, MainCamera};
use crate::mobs::{Dying, Mob};
use crate::player::Player;
use crate::sprite3d::{LayerRole, SpriteLayer, SpriteQuad};

pub struct FeedbackPlugin;

impl Plugin for FeedbackPlugin {
    fn build(&self, app: &mut App) {
        app.add_systems(Startup, load_damage_font).add_systems(
            Update,
            (spawn_damage_numbers, animate_damage_numbers, sync_hp_bars, sync_name_labels)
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

#[allow(clippy::too_many_arguments)]
fn spawn_damage_numbers(
    mut commands: Commands,
    font: Res<DamageFont>,
    mut damage: MessageReader<DamageDealt>,
    mut count: Local<u32>,
    camera: Single<(&Camera, &GlobalTransform), With<MainCamera>>,
    units: Query<(&Transform, &Children)>,
    players: Query<(), With<Player>>,
    quads: Query<(&SpriteQuad, &SpriteLayer)>,
) {
    let (camera, camera_transform) = *camera;
    for hit in damage.read() {
        let Ok((transform, children)) = units.get(hit.target) else {
            continue;
        };
        // Start on top of the target's sprite (not its swung weapon): the middle of its highest
        // quad's top edge (the quads lean back with the camera, so this isn't straight above the feet).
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
        let side = if *count % 2 == 0 { 1.0 } else { -1.0 };
        let drift = side * (DRIFT_SPEED + (*count * 7 % 20) as f32);
        let Ok(screen) = camera.world_to_viewport(camera_transform, anchor) else {
            continue;
        };

        let damage = match hit.outcome {
            HitOutcome::Miss => {
                let size = Vec2::new(80.0, 24.0);
                commands.spawn((
                    Name::new("Damage Number"),
                    DamageNumber { anchor, age: 0.0, drift, size },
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
            HitOutcome::Hit(d) | HitOutcome::Crit(d) => d,
        };

        // Damage the player takes is red; damage the player deals is white; crits are yellow and bigger.
        let taken = !players.contains(hit.attacker);
        let (tint, scale) = match hit.outcome {
            HitOutcome::Crit(_) => (Color::srgb(1.0, 0.86, 0.25), CRIT_SCALE),
            _ if taken => (Color::srgb(1.0, 0.42, 0.38), NORMAL_SCALE),
            _ => (Color::WHITE, NORMAL_SCALE),
        };
        let glyphs = damage_glyphs(damage);
        let width = glyphs.iter().map(|&g| GLYPHS[g].1).sum::<f32>()
            - glyphs.len().saturating_sub(1) as f32 * GLYPH_OVERLAP;
        let size = Vec2::new(width, GLYPH_HEIGHT) * scale;
        commands
            .spawn((
                Name::new("Damage Number"),
                DamageNumber { anchor, age: 0.0, drift, size },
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
    mut numbers: Query<(
        Entity,
        &mut DamageNumber,
        &mut Node,
        &mut UiTransform,
        Option<&mut TextColor>,
        Option<&Children>,
    )>,
    mut glyphs: Query<&mut ImageNode>,
) {
    let (camera, camera_transform) = *camera;
    for (entity, mut number, mut node, mut transform, text_color, children) in &mut numbers {
        number.age += time.delta_secs();
        let t = number.age;
        if t >= NUMBER_SECS {
            commands.entity(entity).despawn();
            continue;
        }
        let Ok(start) = camera.world_to_viewport(camera_transform, number.anchor) else {
            continue;
        };
        // Screen y points down: rise first, then gravity wins.
        let offset = Vec2::new(number.drift * t, -RISE_SPEED * t + 0.5 * GRAVITY * t * t);
        let center = start + offset - Vec2::Y * number.size.y / 2.0;
        node.left = Val::Px(center.x - number.size.x / 2.0);
        node.top = Val::Px(center.y - number.size.y / 2.0);
        let progress = t / NUMBER_SECS;
        transform.scale = Vec2::splat(1.0 + (END_SCALE - 1.0) * progress);
        let alpha = 1.0 - ((t - FADE_FROM) / (NUMBER_SECS - FADE_FROM)).clamp(0.0, 1.0);
        if let Some(mut color) = text_color {
            color.0.set_alpha(alpha);
        }
        for child in children.into_iter().flatten() {
            if let Ok(mut glyph) = glyphs.get_mut(*child) {
                glyph.color.set_alpha(alpha);
            }
        }
    }
}

/// Positions an absolutely placed node of `width` centred under a world point.
fn place(node: &mut Node, camera: &Camera, camera_transform: &GlobalTransform, world: Vec3, width: f32, dy: f32) {
    if let Ok(screen) = camera.world_to_viewport(camera_transform, world) {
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

/// Links a unit to its HP bar node.
#[derive(Component)]
struct HasHpBar(Entity);

#[allow(clippy::type_complexity)]
fn sync_hp_bars(
    mut commands: Commands,
    camera: Single<(&Camera, &GlobalTransform), With<MainCamera>>,
    units: Query<(Entity, &Health, &Transform, Option<&HasHpBar>, Has<Player>, Has<Dying>), Or<(With<Mob>, With<Player>)>>,
    mut bars: Query<(Entity, &HpBar, &mut Node, &Children)>,
    mut fills: Query<&mut Node, (With<HpBarFill>, Without<HpBar>)>,
) {
    let (camera, camera_transform) = *camera;

    for (entity, health, _, bar, is_player, dying) in &units {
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
        let Ok((_, health, transform, ..)) = units.get(bar.owner) else {
            commands.entity(bar_entity).despawn();
            continue;
        };
        // Just under the unit's feet, like RO.
        place(&mut node, camera, camera_transform, transform.translation, BAR_WIDTH, 8.0);
        let percent = 100.0 * health.current.max(0) as f32 / health.max.max(1) as f32;
        for child in children.iter() {
            if let Ok(mut fill) = fills.get_mut(child) {
                fill.width = Val::Percent(percent);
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

/// Names under units, below the HP bar; a dying monster's name goes with it.
fn sync_name_labels(
    mut commands: Commands,
    camera: Single<(&Camera, &GlobalTransform), With<MainCamera>>,
    units: Query<(Entity, &DisplayName, &Transform, Option<&HasNameLabel>, Has<Dying>)>,
    mut labels: Query<(Entity, &NameLabel, &mut Node, &mut Text)>,
) {
    let (camera, camera_transform) = *camera;
    for (entity, name, _, label, dying) in &units {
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
        let Ok((_, name, transform, ..)) = units.get(label.owner) else {
            commands.entity(label_entity).despawn();
            continue;
        };
        if text.0 != name.0 {
            text.0 = name.0.clone();
        }
        // Below the HP bar, which sits just under the feet.
        place(&mut node, camera, camera_transform, transform.translation, LABEL_WIDTH, 16.0);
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
