//! DualSense support (PLAN.md §5.14). The pad's buttons and sticks reach the game through Bevy's
//! gamepad input like any controller's (see `input` for the bindings); this module drives the
//! rest of the controller, talking to it directly:
//!
//! - **HD haptics** (USB): every footstep is felt, different on grass, dirt, stone, wood or a
//!   rug; tall grass brushes past as a texture under the palms; a faint tick on the side of a new
//!   target; a thud when hit, a tap when landing a blow (two for a crit), a buzz as a skill goes
//!   off, a swell on a level up.
//! - **Speaker** (USB): the world close around the character: birdsong, a gust of wind, leaves
//!   overhead under trees, a nearby stream or fire, tall grass swishing past.
//! - **Lightbar**: the player's HP, green to red, pulsing when low, golden on a level up; the
//!   middle player LED is lit.
//! - **Bluetooth** has no audio device, so the haptics fall back to the classic rumble.
//!
//! Two background threads talk to the controller (see [`hid`] and [`audio`]); they find it again
//! after it is unplugged. Volumes and switches are in F3 → Controller.

pub mod audio;
pub mod haptics;
pub mod hid;

use std::{
    sync::{
        Arc, Mutex,
        atomic::{AtomicU8, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

use bevy::{platform::collections::HashMap, prelude::*};

use crate::audio::Wav;
use crate::camera::CameraRig;
use crate::combat::{DamageDealt, Dead, Health, HitOutcome};
use crate::interior::Indoors;
use crate::level::ground::{Ground, GroundMap};
use crate::level::walk_grid::WalkGrid;
use crate::movement::SimPosition;
use crate::player::Player;
use crate::progression::LeveledUp;
use crate::skills::{PlayingDead, SkillUsed};
use crate::targeting::Targeting;
use audio::{AudioLink, Command, LoopId, Out, Sound};
use hid::Outputs;

pub struct DualSensePlugin;

impl Plugin for DualSensePlugin {
    fn build(&self, app: &mut App) {
        let mut settings = ControllerSettings::default();
        if std::env::args().any(|a| a == "--mute") {
            settings.speaker = 0.0;
        }
        app.insert_resource(settings)
            .insert_resource(DualSense::start())
            .add_systems(Startup, load_speaker_sounds)
            .add_systems(
                Update,
                (
                    take_speaker_sounds,
                    footsteps,
                    grass_brush,
                    target_feel,
                    combat_feel,
                    ambience,
                    lightbar,
                    rumble_fallback,
                )
                    .chain(),
            )
            .add_systems(Last, hand_back_on_exit);
    }
}

/// How strong the haptics are and how loud the speaker is (0..1), and whether the lightbar shows
/// the player's HP.
#[derive(Resource, Clone, Copy, Debug, PartialEq)]
pub struct ControllerSettings {
    pub haptics: f32,
    pub speaker: f32,
    pub lightbar: bool,
}

impl Default for ControllerSettings {
    fn default() -> Self {
        Self {
            haptics: 0.8,
            speaker: 0.7,
            lightbar: true,
        }
    }
}

/// The haptic waveforms, made once (see [`haptics`]).
struct Waves {
    steps: HashMap<Ground, Sound>,
    grass: Sound,
    tick: Sound,
    thump: Sound,
    tap: Sound,
    crit: Sound,
    cast: Sound,
    swell: Sound,
}

impl Waves {
    fn new() -> Self {
        let wave = |samples: Vec<f32>| Sound::new(samples, haptics::RATE);
        let grounds = [
            Ground::Grass,
            Ground::Dirt,
            Ground::Stone,
            Ground::Wood,
            Ground::Cloth,
            Ground::Water,
        ];
        Self {
            steps: grounds.into_iter().map(|g| (g, wave(haptics::footstep(g)))).collect(),
            grass: wave(haptics::grass_texture()),
            tick: wave(haptics::tick()),
            thump: wave(haptics::thump()),
            tap: wave(haptics::tap(false)),
            crit: wave(haptics::tap(true)),
            cast: wave(haptics::cast()),
            swell: wave(haptics::swell()),
        }
    }
}

/// The controller: its outputs, its audio device, and what the game plays on them.
#[derive(Resource)]
pub struct DualSense {
    audio: AudioLink,
    outputs: Arc<Mutex<Outputs>>,
    /// 0: not found, 1: USB, 2: Bluetooth.
    hid: Arc<AtomicU8>,
    waves: Waves,
    /// The speaker's sounds, by name, once loaded.
    speaker: HashMap<&'static str, Sound>,
    /// The rumble standing in for the haptics over Bluetooth (right light motor, left heavy).
    rumble: [f32; 2],
}

impl DualSense {
    fn start() -> Self {
        let outputs = Arc::new(Mutex::new(Outputs::default()));
        let hid = Arc::new(AtomicU8::new(0));
        let (thread_outputs, thread_hid) = (outputs.clone(), hid.clone());
        let started = thread::Builder::new()
            .name("dualsense-hid".into())
            .spawn(move || run_hid(thread_outputs, thread_hid));
        if let Err(e) = started {
            warn!("DualSense output thread didn't start: {e}");
        }
        Self {
            audio: AudioLink::start(),
            outputs,
            hid,
            waves: Waves::new(),
            speaker: HashMap::default(),
            rumble: [0.0; 2],
        }
    }

    /// Whether the actuators play waveforms (USB, with the 4-channel audio device).
    fn hd_haptics(&self) -> bool {
        self.audio.channels() >= 4
    }

    /// How the controller is connected, for the F3 panel.
    pub fn status(&self) -> &'static str {
        match (self.hid.load(Ordering::Relaxed), self.audio.channels()) {
            (_, c) if c >= 4 => "USB: speaker and HD haptics",
            (_, c) if c > 0 => "USB: speaker only (no haptic channels)",
            (1, _) => "USB: no audio device (rumble only)",
            (2, _) => "Bluetooth: rumble (plug in USB for HD haptics and the speaker)",
            _ => "not found",
        }
    }

    /// A haptic effect at `gain` (0..1, before the player's setting), weighted left and right.
    fn feel(&mut self, wave: &Sound, gain: f32, left: f32, right: f32, settings: &ControllerSettings) {
        let gain = gain * settings.haptics;
        if gain <= 0.0 {
            return;
        }
        if self.hd_haptics() {
            self.audio.send(Command::Play {
                sound: wave.clone(),
                gain,
                out: Out::Haptics { left, right },
            });
        } else if self.hid.load(Ordering::Relaxed) != 0 {
            let peak = wave.samples.iter().fold(0.0f32, |m, v| m.max(v.abs())) * gain;
            // Short, crisp effects suit the light motor; long, heavy ones the heavy motor.
            let heavy = wave.samples.len() as f32 / wave.rate as f32 > 0.12;
            let side = if heavy { 1 } else { 0 };
            self.rumble[side] = self.rumble[side].max(peak * left.max(right));
        }
    }

    fn speak(&self, name: &str, gain: f32, settings: &ControllerSettings) {
        if let Some(sound) = self.speaker.get(name)
            && settings.speaker > 0.0
        {
            debug!("Speaker: {name} at {gain:.2}");
            self.audio.send(Command::Play {
                sound: sound.clone(),
                gain: gain * settings.speaker,
                out: Out::Speaker,
            });
        }
    }
}

/// Keeps the controller's outputs (lightbar, LEDs, rumble) as the game last set them, finding it
/// again whenever it is plugged back in.
fn run_hid(outputs: Arc<Mutex<Outputs>>, status: Arc<AtomicU8>) {
    let mut controller: Option<hid::Controller> = None;
    let mut sent: Option<Outputs> = None;
    let mut retry = Instant::now();
    loop {
        if controller.is_none() && Instant::now() >= retry {
            retry = Instant::now() + Duration::from_secs(2);
            controller = hid::find();
            if let Some(c) = &controller {
                status.store(
                    if c.transport == hid::Transport::Usb { 1 } else { 2 },
                    Ordering::Relaxed,
                );
                info!("DualSense found: {:?} (product {:04x})", c.transport, c.product_id);
                sent = None;
            }
        }
        if let Some(c) = controller.as_mut() {
            let wanted = outputs.lock().map(|o| *o).unwrap_or_default();
            if sent != Some(wanted) {
                match c.write(&wanted) {
                    Ok(()) => sent = Some(wanted),
                    Err(e) => {
                        warn!("DualSense output: {e}; looking for it again");
                        controller = None;
                        status.store(0, Ordering::Relaxed);
                    }
                }
            }
        }
        thread::sleep(Duration::from_millis(16));
    }
}

// ---------------------------------------------------------------- the speaker's sounds

const SPEAKER_SOUNDS: [&str; 9] = [
    "bird_1",
    "bird_2",
    "bird_3",
    "bird_4",
    "wind",
    "leaves",
    "water_loop",
    "fire_loop",
    "grass_loop",
];

#[derive(Resource)]
struct SpeakerAssets(Vec<(&'static str, Handle<Wav>)>);

fn load_speaker_sounds(mut commands: Commands, asset_server: Res<AssetServer>) {
    let handles = SPEAKER_SOUNDS
        .iter()
        .map(|&name| (name, asset_server.load(format!("audio/controller/{name}.wav"))))
        .collect();
    commands.insert_resource(SpeakerAssets(handles));
}

/// Turns each speaker sound into samples for the mixer once it has loaded.
fn take_speaker_sounds(assets: Option<Res<SpeakerAssets>>, wavs: Res<Assets<Wav>>, mut ds: ResMut<DualSense>) {
    let Some(assets) = assets else {
        return;
    };
    if ds.speaker.len() == assets.0.len() {
        return;
    }
    for (name, handle) in &assets.0 {
        if !ds.speaker.contains_key(name)
            && let Some(wav) = wavs.get(handle)
        {
            let (samples, rate) = wav.mono();
            ds.speaker.insert(name, Sound::new(samples, rate));
        }
    }
}

// ---------------------------------------------------------------- haptics from the world

/// Cells walked per footstep (two per walk cycle).
const STRIDE: f32 = 2.0;
/// A jump further than this in one frame is a warp or a respawn, not a step.
const TELEPORT: f32 = 3.0;

#[derive(Default)]
struct Stride {
    last: Option<Vec2>,
    walked: f32,
    left_foot: bool,
    still_for: f32,
}

/// A footstep every stride, felt on the foot's side, in the ground under it.
#[allow(clippy::type_complexity)]
fn footsteps(
    time: Res<Time>,
    mut ds: ResMut<DualSense>,
    settings: Res<ControllerSettings>,
    ground: Option<Res<GroundMap>>,
    player: Single<(&SimPosition, Has<Dead>, Has<PlayingDead>), With<Player>>,
    mut stride: Local<Stride>,
) {
    let (pos, dead, playing_dead) = *player;
    let here = pos.current;
    let moved = stride.last.map_or(0.0, |last| last.distance(here));
    stride.last = Some(here);
    if dead || playing_dead || moved > TELEPORT {
        stride.walked = 0.0;
        return;
    }
    if moved < 1e-4 {
        stride.still_for += time.delta_secs();
        // Starting to walk again puts a foot down soon.
        if stride.still_for > 0.25 {
            stride.walked = STRIDE * 0.7;
        }
        return;
    }
    stride.still_for = 0.0;
    stride.walked += moved;
    if stride.walked < STRIDE {
        return;
    }
    stride.walked -= STRIDE;
    let kind = ground
        .as_ref()
        .map_or(Ground::Grass, |g| g.ground_at(WalkGrid::cell_at(here)));
    let wave = ds.waves.steps[&kind].clone();
    debug!("Footstep on {kind:?}");
    let (left, right) = if stride.left_foot { (1.0, 0.35) } else { (0.35, 1.0) };
    stride.left_foot = !stride.left_foot;
    ds.feel(&wave, 1.0, left, right, &settings);
}

/// Loop volumes last sent, so a loop is only told when its volume really changes.
#[derive(Default)]
struct LoopVolumes(HashMap<LoopId, f32>);

impl LoopVolumes {
    fn set(&mut self, ds: &DualSense, id: LoopId, sound: Option<Sound>, out: Out, gain: f32) {
        let last = self.0.get(&id).copied().unwrap_or(0.0);
        if (gain - last).abs() < 0.02 && !(gain == 0.0 && last > 0.0) {
            return;
        }
        let Some(sound) = sound else {
            return;
        };
        self.0.insert(id, gain);
        debug!("{id:?} loop at {gain:.2}");
        ds.audio.send(Command::Loop { id, sound, out, gain });
    }
}

/// Wading through tall grass: a texture under the palms and a swish from the speaker, as strong
/// as the grass is thick and the walk is fast.
#[allow(clippy::type_complexity)]
fn grass_brush(
    time: Res<Time>,
    ds: Res<DualSense>,
    settings: Res<ControllerSettings>,
    ground: Option<Res<GroundMap>>,
    indoors: Res<Indoors>,
    player: Single<(&SimPosition, Has<Dead>), With<Player>>,
    mut last: Local<Option<Vec2>>,
    mut speed: Local<f32>,
    mut volumes: Local<LoopVolumes>,
) {
    let (pos, dead) = *player;
    let here = pos.current;
    let dt = time.delta_secs().max(1e-3);
    // The character moves on fixed steps, so some frames see no movement: smooth the speed.
    let instant = last.map_or(0.0, |l| l.distance(here)) / dt;
    *last = Some(here);
    *speed += (instant.min(20.0) - *speed) * (1.0 - (-dt / 0.15).exp());
    let thick = match &ground {
        Some(g) if !dead && indoors.room.is_none() => g.grass_at(here).sqrt(),
        _ => 0.0,
    };
    // Walking speed is about 6 cells a second.
    let wading = thick * (*speed / 6.0).min(1.0);
    let feel = if ds.hd_haptics() {
        wading * 0.55 * settings.haptics
    } else {
        0.0
    };
    let hiss = wading * 0.45 * settings.speaker;
    volumes.set(
        &ds,
        LoopId::GrassHaptic,
        Some(ds.waves.grass.clone()),
        Out::Haptics { left: 1.0, right: 1.0 },
        feel,
    );
    volumes.set(
        &ds,
        LoopId::GrassRustle,
        ds.speaker.get("grass_loop").cloned(),
        Out::Speaker,
        hiss,
    );
}

/// A new target: a faint tick on its side of the controller.
fn target_feel(
    mut ds: ResMut<DualSense>,
    settings: Res<ControllerSettings>,
    player: Single<(&Targeting, &SimPosition), With<Player>>,
    positions: Query<&SimPosition>,
    rig: Single<&CameraRig>,
    mut last: Local<Option<Entity>>,
) {
    let (targeting, pos) = *player;
    if targeting.target == *last {
        return;
    }
    *last = targeting.target;
    let Some(target) = targeting.target.and_then(|t| positions.get(t).ok()) else {
        return;
    };
    let (left, right) = pan(target.current - pos.current, rig.target_yaw());
    debug!("Target tick (left {left:.2}, right {right:.2})");
    let wave = ds.waves.tick.clone();
    ds.feel(&wave, 1.0, left, right, &settings);
}

/// Left and right weights for something in direction `to` (on the ground), as seen by a camera
/// turned `yaw`: louder on the side of the screen it is on.
pub fn pan(to: Vec2, yaw: f32) -> (f32, f32) {
    let screen_right = Vec2::new(yaw.cos(), -yaw.sin());
    let side = to.normalize_or_zero().dot(screen_right);
    let (left, right) = (1.0 - side.max(0.0) * 0.85, 1.0 + side.min(0.0) * 0.85);
    (left, right)
}

/// Blows taken and landed, skills going off, level-ups.
fn combat_feel(
    mut ds: ResMut<DualSense>,
    settings: Res<ControllerSettings>,
    (mut damage, mut leveled, mut used): (
        MessageReader<DamageDealt>,
        MessageReader<LeveledUp>,
        MessageReader<SkillUsed>,
    ),
    player: Single<(Entity, &Health), With<Player>>,
) {
    let (me, health) = *player;
    for hit in damage.read() {
        if hit.target == me && hit.outcome.damage() > 0 {
            let strength = (hit.outcome.damage() as f32 / health.max.max(1) as f32 * 5.0).clamp(0.4, 1.0);
            let wave = ds.waves.thump.clone();
            ds.feel(&wave, strength, 1.0, 1.0, &settings);
        } else if hit.attacker == me {
            let wave = match hit.outcome {
                HitOutcome::Miss => continue,
                HitOutcome::Hit(_) => ds.waves.tap.clone(),
                HitOutcome::Crit(_) => ds.waves.crit.clone(),
            };
            ds.feel(&wave, 0.8, 1.0, 1.0, &settings);
        }
    }
    if leveled.read().any(|l| l.entity == me) {
        let wave = ds.waves.swell.clone();
        ds.feel(&wave, 1.0, 1.0, 1.0, &settings);
    }
    if used.read().any(|u| u.caster == me) {
        let wave = ds.waves.cast.clone();
        ds.feel(&wave, 0.7, 1.0, 1.0, &settings);
    }
}

// ---------------------------------------------------------------- the speaker

/// When the next one-shot of each kind plays, and a small random source of their own (the
/// game's dice stay for the game).
struct Ambience {
    bird: f32,
    wind: f32,
    leaves: f32,
    seed: u32,
}

impl Default for Ambience {
    fn default() -> Self {
        Self {
            bird: 2.0,
            wind: 9.0,
            leaves: 5.0,
            seed: 0x9E37_79B9,
        }
    }
}

impl Ambience {
    fn roll(&mut self, lo: f32, hi: f32) -> f32 {
        self.seed ^= self.seed << 13;
        self.seed ^= self.seed >> 17;
        self.seed ^= self.seed << 5;
        lo + (hi - lo) * (self.seed as f32 / u32::MAX as f32)
    }
}

/// The world close around the character, from the controller's speaker: a stream or a fire
/// nearby, birds and the odd gust outdoors, leaves overhead under trees.
#[allow(clippy::too_many_arguments)]
fn ambience(
    time: Res<Time>,
    ds: Res<DualSense>,
    settings: Res<ControllerSettings>,
    ground: Option<Res<GroundMap>>,
    indoors: Res<Indoors>,
    player: Single<&SimPosition, With<Player>>,
    mut state: Local<Ambience>,
    mut volumes: Local<LoopVolumes>,
) {
    let here = player.current;
    let inside = indoors.room.is_some();
    let near =
        |distance: Option<f32>, reach: f32| distance.map_or(0.0, |d| (1.0 - d / reach).clamp(0.0, 1.0).powf(1.5));
    let (water, fire, canopy) = match &ground {
        Some(g) => (
            if inside {
                0.0
            } else {
                near(g.water_distance(here), 16.0)
            },
            near(g.fire_distance(here), 8.0),
            g.canopy_at(here),
        ),
        None => (0.0, 0.0, 0.0),
    };
    let speaker = settings.speaker;
    volumes.set(
        &ds,
        LoopId::Water,
        ds.speaker.get("water_loop").cloned(),
        Out::Speaker,
        water * 0.7 * speaker,
    );
    volumes.set(
        &ds,
        LoopId::Fire,
        ds.speaker.get("fire_loop").cloned(),
        Out::Speaker,
        fire * 0.8 * speaker,
    );
    if inside || speaker <= 0.0 {
        return;
    }
    let dt = time.delta_secs();
    state.bird -= dt;
    if state.bird <= 0.0 {
        state.bird = state.roll(3.0, 9.0);
        let which = ["bird_1", "bird_2", "bird_3", "bird_4"][(state.roll(0.0, 3.999)) as usize];
        let gain = state.roll(0.35, 0.75) * (0.6 + 0.4 * canopy);
        ds.speak(which, gain, &settings);
    }
    state.wind -= dt;
    if state.wind <= 0.0 {
        state.wind = state.roll(12.0, 26.0);
        let gain = state.roll(0.35, 0.6) * (1.0 - 0.5 * canopy);
        ds.speak("wind", gain, &settings);
    }
    state.leaves -= dt;
    if state.leaves <= 0.0 {
        state.leaves = state.roll(4.0, 10.0);
        if canopy > 0.15 {
            ds.speak("leaves", canopy.min(1.0) * 0.8, &settings);
        }
    }
}

// ---------------------------------------------------------------- lightbar and rumble

/// Seconds the lightbar glows gold after a level up.
const LEVEL_GLOW_SECS: f32 = 1.4;

/// The lightbar shows the player's HP: green when healthy, through yellow, to red; pulsing when
/// low, dim when fallen; gold for a moment on a level up. The middle player LED is lit.
fn lightbar(
    time: Res<Time>,
    ds: Res<DualSense>,
    settings: Res<ControllerSettings>,
    player: Single<(Entity, &Health, Has<Dead>), With<Player>>,
    mut leveled: MessageReader<LeveledUp>,
    mut glow: Local<f32>,
) {
    let (me, health, dead) = *player;
    if leveled.read().any(|l| l.entity == me) {
        *glow = LEVEL_GLOW_SECS;
    }
    *glow = (*glow - time.delta_secs()).max(0.0);
    let color = if !settings.lightbar {
        Vec3::ZERO
    } else if *glow > 0.0 {
        Vec3::new(1.0, 0.75, 0.15) * (0.6 + 0.4 * (time.elapsed_secs() * 10.0).sin().abs())
    } else if dead {
        Vec3::new(0.25, 0.0, 0.0)
    } else {
        hp_color(health.current as f32 / health.max.max(1) as f32, time.elapsed_secs())
    };
    let lightbar = (color * 255.0).round().clamp(Vec3::ZERO, Vec3::splat(255.0));
    if let Ok(mut outputs) = ds.outputs.lock() {
        outputs.lightbar = [lightbar.x as u8, lightbar.y as u8, lightbar.z as u8];
        outputs.player_leds = 0b00100;
    }
}

/// The lightbar's colour for an HP fraction: green, yellow at half, red when nearly out, and a
/// pulse below a quarter.
pub fn hp_color(fraction: f32, seconds: f32) -> Vec3 {
    let (green, yellow, red) = (
        Vec3::new(0.1, 0.9, 0.2),
        Vec3::new(1.0, 0.75, 0.0),
        Vec3::new(1.0, 0.05, 0.0),
    );
    let f = fraction.clamp(0.0, 1.0);
    let color = if f > 0.5 {
        yellow.lerp(green, (f - 0.5) * 2.0)
    } else {
        red.lerp(yellow, f * 2.0)
    };
    if f < 0.25 {
        color * (0.45 + 0.55 * (seconds * std::f32::consts::TAU * 1.5).sin().abs())
    } else {
        color
    }
}

/// Closing the game leaves the controller as it found it: a calm blue lightbar, no rumble. (The
/// output thread sends it within a frame; this waits just long enough.)
fn hand_back_on_exit(mut exits: MessageReader<AppExit>, ds: Res<DualSense>) {
    if exits.read().next().is_none() {
        return;
    }
    if let Ok(mut outputs) = ds.outputs.lock() {
        *outputs = Outputs {
            lightbar: [0, 0, 64],
            player_leds: 0b00100,
            rumble: [0, 0],
        };
    }
    thread::sleep(Duration::from_millis(60));
}

/// Over Bluetooth, the rumble pulses fade out quickly between effects.
fn rumble_fallback(time: Res<Time>, mut ds: ResMut<DualSense>) {
    let fade = time.delta_secs() * 9.0;
    let rumble = ds.rumble.map(|r| (r - fade).max(0.0));
    ds.rumble = rumble;
    let bytes = rumble.map(|r| (r * 255.0).round() as u8);
    if let Ok(mut outputs) = ds.outputs.lock() {
        outputs.rumble = bytes;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_target_on_the_right_ticks_on_the_right() {
        // Camera looking north (yaw 0): +x is screen right.
        let (left, right) = pan(Vec2::new(1.0, 0.0), 0.0);
        assert!(right > left, "{left} {right}");
        let (left, right) = pan(Vec2::new(-1.0, 0.0), 0.0);
        assert!(left > right);
        // Straight ahead: both sides the same.
        let (left, right) = pan(Vec2::new(0.0, -1.0), 0.0);
        assert!((left - right).abs() < 1e-6);
        // Turned half round, east is on the left.
        let (left, right) = pan(Vec2::new(1.0, 0.0), std::f32::consts::PI);
        assert!(left > right);
    }

    #[test]
    fn the_lightbar_runs_from_green_to_red() {
        let full = hp_color(1.0, 0.0);
        let half = hp_color(0.5, 0.0);
        let low = hp_color(0.3, 0.0);
        assert!(full.y > full.x, "green when healthy: {full}");
        assert!(half.x > 0.9 && half.y > 0.5, "yellow at half: {half}");
        assert!(low.x > low.y, "reddening: {low}");
        // Under a quarter it pulses.
        assert_ne!(hp_color(0.1, 0.0), hp_color(0.1, 0.17));
    }
}
