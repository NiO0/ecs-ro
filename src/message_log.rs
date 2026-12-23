//! RO-style message log (the chat box) in the bottom-left corner: pickups, warnings, tests.
//! Lines fade out after a while so the screen stays clear.

use bevy::prelude::*;

pub struct MessageLogPlugin;

impl Plugin for MessageLogPlugin {
    fn build(&self, app: &mut App) {
        app.add_message::<LogMessage>()
            .add_systems(Startup, spawn_log)
            .add_systems(Update, (show_messages, fade_lines, stay_above_floor).chain());
    }
}

/// A UI node at the bottom left (the help text) that the log stays just above, however many
/// lines it wraps to.
#[derive(Component)]
pub struct LogFloor;

/// A line for the message log.
#[derive(Message, Clone, Debug)]
pub struct LogMessage {
    pub text: String,
    pub color: Color,
}

impl LogMessage {
    pub fn info(text: impl Into<String>) -> Self {
        Self {
            text: text.into(),
            color: Color::WHITE,
        }
    }

    pub fn warn(text: impl Into<String>) -> Self {
        Self {
            text: text.into(),
            color: Color::srgb(1.0, 0.55, 0.45),
        }
    }

    /// Item pickups, in RO's chat-box green.
    pub fn loot(text: impl Into<String>) -> Self {
        Self {
            text: text.into(),
            color: Color::srgb(0.6, 1.0, 0.55),
        }
    }

    /// Party news (joins, leaves, the session), in RO's party-chat blue.
    pub fn party(text: impl Into<String>) -> Self {
        Self {
            text: text.into(),
            color: Color::srgb(0.55, 0.8, 1.0),
        }
    }
}

const MAX_LINES: usize = 7;
const LINE_SECS: f32 = 10.0;
const FADE_SECS: f32 = 1.5;

#[derive(Component)]
struct MessageLog;

#[derive(Component)]
struct LogLine {
    age: f32,
    color: Color,
}

fn spawn_log(mut commands: Commands) {
    commands.spawn((
        Name::new("Message Log"),
        MessageLog,
        Node {
            position_type: PositionType::Absolute,
            left: Val::Px(12.0),
            bottom: Val::Px(74.0),
            flex_direction: FlexDirection::Column,
            row_gap: Val::Px(2.0),
            ..default()
        },
    ));
}

fn stay_above_floor(
    floor: Query<(&ComputedNode, &Node), (With<LogFloor>, Without<MessageLog>)>,
    mut log: Single<&mut Node, With<MessageLog>>,
) {
    let Some((computed, node)) = floor.iter().next() else {
        return;
    };
    let below = match node.bottom {
        Val::Px(px) => px,
        _ => 0.0,
    };
    let height = computed.size().y * computed.inverse_scale_factor();
    let bottom = Val::Px(below + height + 6.0);
    if log.bottom != bottom {
        log.bottom = bottom;
    }
}

fn show_messages(
    mut commands: Commands,
    mut messages: MessageReader<LogMessage>,
    log: Single<(Entity, Option<&Children>), With<MessageLog>>,
) {
    let (log, lines) = *log;
    let mut count = lines.map_or(0, |c| c.len());
    let mut oldest = lines.into_iter().flatten().copied();
    for message in messages.read() {
        info!("[log] {}", message.text);
        if count >= MAX_LINES
            && let Some(line) = oldest.next()
        {
            commands.entity(line).despawn();
            count -= 1;
        }
        commands.entity(log).with_child((
            LogLine {
                age: 0.0,
                color: message.color,
            },
            Text::new(message.text.clone()),
            TextFont::from_font_size(15.0),
            TextColor(message.color),
            TextShadow {
                offset: Vec2::splat(1.5),
                color: Color::srgba(0.0, 0.0, 0.0, 0.9),
            },
        ));
        count += 1;
    }
}

fn fade_lines(mut commands: Commands, time: Res<Time>, mut lines: Query<(Entity, &mut LogLine, &mut TextColor)>) {
    for (entity, mut line, mut color) in &mut lines {
        line.age += time.delta_secs();
        let alpha = 1.0 - ((line.age - LINE_SECS) / FADE_SECS).clamp(0.0, 1.0);
        if alpha <= 0.0 {
            commands.entity(entity).despawn();
            continue;
        }
        color.0 = line.color.with_alpha(alpha);
    }
}
