//! Sound (PLAN.md M14; Phase 16 of the Rust guide): music for every level, and a room's own
//! music indoors, crossfading on warps and doors; and effects for hits, misses, the bow,
//! monsters dying, skills, level-ups and pickups.
//!
//! - **Files:** made by `tools/make_audio.py` (synthesized; original pieces in the spirit of
//!   RO's soundtrack) and stored as plain 16-bit WAV under `assets/audio/`.
//! - **Our own audio format:** Bevy's decoders in this build cover OGG only, so [`Wav`] is an
//!   audio asset of our own. A loader reads the samples, and `Decodable` hands them to Bevy's
//!   mixer one by one.
//! - **Music:** the level's `music` outdoors, and its `indoor_music` inside any of its
//!   buildings (one track for all of them; without it the outdoor music carries on). Changing
//!   track fades the old one out and the new one in.
//! - **Effects:** they listen to what already happens (`DamageDealt`, arrows leaving the bow,
//!   monsters dying, `Healed`, Play Dead, `LeveledUp`, loot messages, casts starting, skills
//!   going off or failing), so gameplay code knows nothing about sound. A skill's strike sounds
//!   like the skill (a bolt, Bash) rather than the weapon. They're quieter the further they are from the player, vary their
//!   pitch a little, and one sound can't stack many times in the same instant.
//! - **Volumes:** master, music and effects in F3 → Audio. `--mute` silences everything, for
//!   scripted captures.

use std::{num::NonZero, sync::Arc, time::Duration};

use bevy::{
    asset::{AssetLoader, LoadContext, io::Reader},
    audio::{
        AddAudioSource, AudioSink, AudioSinkPlayback, ChannelCount, Decodable, GlobalVolume, Sample, SampleRate,
        Source, Volume,
    },
    ecs::error::BevyError,
    platform::collections::HashMap,
    prelude::*,
};

use crate::combat::{Combatant, DamageDealt, Healed, Health, HitOutcome, arrows::Arrow, formulas::WeaponKind};
use crate::interior::Indoors;
use crate::level::{CurrentLevel, def::LevelDef};
use crate::message_log::LogMessage;
use crate::mobs::{Dying, Mob};
use crate::movement::SimPosition;
use crate::player::Player;
use crate::progression::effects::LeveledUp;
use crate::rng::GameRng;
use crate::skills::{Casting, PlayingDead, SkillFailed, SkillId, SkillUsed};

pub struct SoundPlugin;

impl Plugin for SoundPlugin {
    fn build(&self, app: &mut App) {
        app.add_audio_source::<Wav>()
            .init_asset_loader::<WavLoader>()
            .init_resource::<AudioSettings>()
            .init_resource::<Sounds>()
            .init_resource::<Music>()
            .add_systems(
                Update,
                (
                    apply_master_volume,
                    choose_music,
                    fade_music,
                    (
                        hit_sounds,
                        bow_sounds,
                        death_sounds,
                        skill_sounds,
                        cast_sounds,
                        pickup_sounds,
                    ),
                )
                    .chain(),
            );
        if std::env::args().any(|a| a == "--mute") {
            app.world_mut().resource_mut::<AudioSettings>().master = 0.0;
        }
    }
}

// ---------------------------------------------------------------- the WAV asset

/// A sound read from a 16-bit PCM WAV file.
#[derive(Asset, TypePath, Clone)]
pub struct Wav {
    /// Interleaved samples (left, right, left, ... for stereo).
    samples: Arc<[i16]>,
    channels: ChannelCount,
    rate: SampleRate,
}

impl Wav {
    /// The sound folded to one channel, as -1..1 floats, and its sample rate (for the
    /// controller's speaker, see `dualsense`).
    pub fn mono(&self) -> (Vec<f32>, u32) {
        let channels = usize::from(self.channels.get());
        let samples = self
            .samples
            .chunks(channels)
            .map(|frame| frame.iter().map(|&s| f32::from(s) / 32768.0).sum::<f32>() / channels as f32)
            .collect();
        (samples, self.rate.get())
    }
}

/// Reads the `fmt ` and `data` chunks of a RIFF/WAVE file; only 16-bit PCM.
pub fn parse_wav(bytes: &[u8]) -> Result<Wav, String> {
    if bytes.len() < 12 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        return Err("not a RIFF/WAVE file".into());
    }
    let (mut format, mut data) = (None, None);
    let mut at = 12;
    while at + 8 <= bytes.len() {
        let id = &bytes[at..at + 4];
        let len = u32::from_le_bytes([bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7]]) as usize;
        let body = bytes
            .get(at + 8..at + 8 + len)
            .ok_or("a chunk runs past the end of the file")?;
        match id {
            b"fmt " => format = Some(body),
            b"data" => data = Some(body),
            _ => {}
        }
        // Chunks are padded to an even length.
        at += 8 + len + (len & 1);
    }
    let format = format.filter(|f| f.len() >= 16).ok_or("no fmt chunk")?;
    let data = data.ok_or("no data chunk")?;
    let u16_at = |i: usize| u16::from_le_bytes([format[i], format[i + 1]]);
    let (tag, channels, bits) = (u16_at(0), u16_at(2), u16_at(14));
    let rate = u32::from_le_bytes([format[4], format[5], format[6], format[7]]);
    if tag != 1 || bits != 16 {
        return Err(format!("only 16-bit PCM is supported (format {tag}, {bits} bits)"));
    }
    let samples = data.chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]])).collect();
    Ok(Wav {
        samples,
        channels: NonZero::new(channels).ok_or("no channels")?,
        rate: NonZero::new(rate).ok_or("a sample rate of 0")?,
    })
}

#[derive(Default, TypePath)]
pub struct WavLoader;

impl AssetLoader for WavLoader {
    type Asset = Wav;
    type Settings = ();
    type Error = BevyError;

    async fn load(&self, reader: &mut dyn Reader, _: &(), context: &mut LoadContext<'_>) -> Result<Wav, BevyError> {
        let mut bytes = Vec::new();
        reader.read_to_end(&mut bytes).await?;
        Ok(parse_wav(&bytes).map_err(|e| format!("{}: {e}", context.path()))?)
    }

    fn extensions(&self) -> &[&str] {
        &["wav"]
    }
}

/// Plays a [`Wav`]: its samples one at a time, as floats.
pub struct WavDecoder {
    sound: Wav,
    at: usize,
}

impl Iterator for WavDecoder {
    type Item = Sample;

    fn next(&mut self) -> Option<Sample> {
        let sample = *self.sound.samples.get(self.at)?;
        self.at += 1;
        Some(sample as Sample / 32768.0)
    }

    fn size_hint(&self) -> (usize, Option<usize>) {
        let left = self.sound.samples.len() - self.at;
        (left, Some(left))
    }
}

impl Source for WavDecoder {
    /// The format never changes partway through.
    fn current_span_len(&self) -> Option<usize> {
        None
    }

    fn channels(&self) -> ChannelCount {
        self.sound.channels
    }

    fn sample_rate(&self) -> SampleRate {
        self.sound.rate
    }

    fn total_duration(&self) -> Option<Duration> {
        let frames = self.sound.samples.len() as f64 / f64::from(self.sound.channels.get());
        Some(Duration::from_secs_f64(frames / f64::from(self.sound.rate.get())))
    }
}

impl Decodable for Wav {
    type Decoder = WavDecoder;

    fn decoder(&self) -> WavDecoder {
        WavDecoder {
            sound: self.clone(),
            at: 0,
        }
    }
}

// ---------------------------------------------------------------- volumes

/// Volume levels, 0..1 (F3 → Audio).
#[derive(Resource, Clone, Copy, PartialEq, Debug)]
pub struct AudioSettings {
    pub master: f32,
    pub music: f32,
    pub effects: f32,
}

impl Default for AudioSettings {
    fn default() -> Self {
        Self {
            master: 0.8,
            music: 0.55,
            effects: 0.8,
        }
    }
}

fn apply_master_volume(settings: Res<AudioSettings>, mut global: ResMut<GlobalVolume>) {
    if settings.is_changed() {
        global.volume = Volume::Linear(settings.master);
    }
}

// ---------------------------------------------------------------- music

/// How long a change of track takes to fade over.
const MUSIC_FADE_SECS: f32 = 1.2;

/// The track playing (an asset path), if any.
#[derive(Resource, Default)]
struct Music {
    current: Option<String>,
}

/// A music player, fading towards `target` (0 = silent, then gone; 1 = full).
#[derive(Component)]
struct MusicTrack {
    level: f32,
    target: f32,
    /// The audio device has started it (its sink exists).
    started: bool,
}

/// Picks the track: the level's indoor music inside any of its buildings, otherwise its music.
fn choose_music(
    mut commands: Commands,
    mut music: ResMut<Music>,
    asset_server: Res<AssetServer>,
    current: Res<CurrentLevel>,
    levels: Res<Assets<LevelDef>>,
    indoors: Res<Indoors>,
    mut tracks: Query<&mut MusicTrack>,
) {
    let Some(level) = current.shown.as_ref().and_then(|handle| levels.get(handle)) else {
        return;
    };
    let inside = indoors.room.is_some();
    let wanted = if inside { level.indoor_music.clone() } else { None }.or_else(|| level.music.clone());
    if wanted == music.current {
        return;
    }
    for mut track in &mut tracks {
        track.target = 0.0;
    }
    if let Some(path) = &wanted {
        info!("Music: {path}");
        commands.spawn((
            Name::new(format!("Music: {path}")),
            MusicTrack {
                level: 0.0,
                target: 1.0,
                started: false,
            },
            AudioPlayer::<Wav>(asset_server.load(path.clone())),
            PlaybackSettings::LOOP.with_volume(Volume::Linear(0.0)),
        ));
    }
    music.current = wanted;
}

/// Fades music players in and out (once their sink exists), and removes the silent ones.
fn fade_music(
    mut commands: Commands,
    time: Res<Time>,
    settings: Res<AudioSettings>,
    mut tracks: Query<(Entity, &mut MusicTrack, Option<&mut AudioSink>, &Name)>,
) {
    let step = time.delta_secs() / MUSIC_FADE_SECS;
    for (entity, mut track, sink, name) in &mut tracks {
        track.level = if track.target > track.level {
            (track.level + step).min(track.target)
        } else {
            (track.level - step).max(track.target)
        };
        if track.level <= 0.0 && track.target <= 0.0 {
            commands.entity(entity).despawn();
            continue;
        }
        if let Some(mut sink) = sink {
            if !track.started {
                track.started = true;
                info!("{name} is playing");
            }
            sink.set_volume(Volume::Linear(track.level * settings.music));
        }
    }
}

// ---------------------------------------------------------------- effects

/// Effects fade out with distance from the player and are silent beyond this (cells).
const HEARING_RANGE: f32 = 22.0;
/// The same effect can't start again within this many seconds (a crowd hitting at once).
const REPEAT_GAP: f32 = 0.04;

const EFFECTS: [&str; 26] = [
    "hit_dagger",
    "hit_sword",
    "hit_rod",
    "hit_punch",
    "hit_monster",
    "hit_arrow",
    "crit",
    "miss",
    "bow_shot",
    "monster_die",
    "heal",
    "play_dead",
    "level_up",
    "pickup",
    "cast",
    "fire_bolt",
    "cold_bolt",
    "lightning_bolt",
    "napalm_beat",
    "bash",
    "magnum_break",
    "buff",
    "steal",
    "skill_fail",
    "impact",
    "impact_heavy",
];

/// Every effect, loaded once at startup.
#[derive(Resource)]
struct Sounds {
    handles: HashMap<&'static str, Handle<Wav>>,
    /// When each effect last started (game seconds).
    last: HashMap<&'static str, f32>,
}

impl FromWorld for Sounds {
    fn from_world(world: &mut World) -> Self {
        let asset_server = world.resource::<AssetServer>();
        let handles = EFFECTS
            .iter()
            .map(|&name| (name, asset_server.load(format!("audio/sfx/{name}.wav"))))
            .collect();
        Self {
            handles,
            last: HashMap::default(),
        }
    }
}

/// Plays an effect heard from `at` (`None` = right at the player), at `loudness`.
fn play(
    commands: &mut Commands,
    sounds: &mut Sounds,
    rng: &mut GameRng,
    time: &Time,
    settings: &AudioSettings,
    listener: Option<Vec2>,
    name: &'static str,
    at: Option<Vec2>,
    loudness: f32,
) {
    let distance = match (at, listener) {
        (Some(at), Some(listener)) => at.distance(listener),
        _ => 0.0,
    };
    let volume = loudness * settings.effects * (1.0 - distance / HEARING_RANGE).clamp(0.0, 1.0);
    let now = time.elapsed_secs();
    if volume < 0.03 || sounds.last.get(name).is_some_and(|&t| now - t < REPEAT_GAP) {
        return;
    }
    let Some(handle) = sounds.handles.get(name).cloned() else {
        return;
    };
    sounds.last.insert(name, now);
    commands.spawn((
        Name::new(format!("Sound: {name}")),
        AudioPlayer(handle),
        PlaybackSettings::DESPAWN
            .with_volume(Volume::Linear(volume))
            .with_speed(rng.range_f32(0.95, 1.05)),
    ));
}

/// What a landed (or missed) swing or skill strike sounds like.
fn hit_sound(outcome: HitOutcome, weapon: WeaponKind, by_monster: bool, skill: Option<SkillId>) -> &'static str {
    let by_skill = match skill {
        Some(SkillId::FireBolt) => Some("fire_bolt"),
        Some(SkillId::ColdBolt) => Some("cold_bolt"),
        Some(SkillId::LightningBolt) => Some("lightning_bolt"),
        Some(SkillId::NapalmBeat) => Some("napalm_beat"),
        Some(SkillId::Bash | SkillId::Mammonite) => Some("bash"),
        _ => None,
    };
    match (outcome, by_skill) {
        (HitOutcome::Miss, _) => "miss",
        (_, Some(sound)) => sound,
        _ if by_monster => "hit_monster",
        _ => match weapon {
            WeaponKind::Dagger => "hit_dagger",
            WeaponKind::Sword => "hit_sword",
            WeaponKind::Rod => "hit_rod",
            WeaponKind::Bow => "hit_arrow",
            WeaponKind::Unarmed => "hit_punch",
        },
    }
}

#[allow(clippy::too_many_arguments)]
fn hit_sounds(
    mut commands: Commands,
    mut sounds: ResMut<Sounds>,
    mut rng: ResMut<GameRng>,
    time: Res<Time>,
    settings: Res<AudioSettings>,
    mut hits: MessageReader<DamageDealt>,
    fighters: Query<(&Combatant, Has<Mob>)>,
    positions: Query<&SimPosition>,
    healths: Query<&Health>,
    player: Option<Single<&SimPosition, With<Player>>>,
) {
    let listener = player.map(|p| p.current);
    for hit in hits.read() {
        let (weapon, by_monster) = fighters
            .get(hit.attacker)
            .map_or((WeaponKind::Unarmed, false), |(c, m)| (c.weapon, m));
        let at = positions.get(hit.target).ok().map(|p| p.current);
        let sound = hit_sound(hit.outcome, weapon, by_monster, hit.skill);
        play(
            &mut commands,
            &mut sounds,
            &mut rng,
            &time,
            &settings,
            listener,
            sound,
            at,
            1.0,
        );
        if hit.outcome == HitOutcome::Miss {
            continue;
        }
        // The body of the blow under the weapon's sound: heavier for a crit or a killing blow.
        let kill = healths.get(hit.target).is_ok_and(|h| h.current <= 0);
        let heavy = kill || matches!(hit.outcome, HitOutcome::Crit(_));
        let (body, loudness) = if heavy { ("impact_heavy", 0.9) } else { ("impact", 0.55) };
        play(
            &mut commands,
            &mut sounds,
            &mut rng,
            &time,
            &settings,
            listener,
            body,
            at,
            loudness,
        );
        if matches!(hit.outcome, HitOutcome::Crit(_)) {
            play(
                &mut commands,
                &mut sounds,
                &mut rng,
                &time,
                &settings,
                listener,
                "crit",
                at,
                0.9,
            );
        }
    }
}

/// The bow's twang, when an arrow leaves it.
#[derive(Component)]
struct Twanged;

#[allow(clippy::too_many_arguments)]
fn bow_sounds(
    mut commands: Commands,
    mut sounds: ResMut<Sounds>,
    mut rng: ResMut<GameRng>,
    time: Res<Time>,
    settings: Res<AudioSettings>,
    arrows: Query<(Entity, &Arrow), Without<Twanged>>,
    positions: Query<&SimPosition>,
    player: Option<Single<&SimPosition, With<Player>>>,
) {
    let listener = player.map(|p| p.current);
    for (entity, arrow) in &arrows {
        if arrow.released() {
            let at = positions.get(arrow.shooter()).ok().map(|p| p.current);
            play(
                &mut commands,
                &mut sounds,
                &mut rng,
                &time,
                &settings,
                listener,
                "bow_shot",
                at,
                0.9,
            );
            commands.entity(entity).try_insert(Twanged);
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn death_sounds(
    mut commands: Commands,
    mut sounds: ResMut<Sounds>,
    mut rng: ResMut<GameRng>,
    time: Res<Time>,
    settings: Res<AudioSettings>,
    dying: Query<&SimPosition, (Added<Dying>, With<Mob>)>,
    player: Option<Single<&SimPosition, With<Player>>>,
) {
    let listener = player.map(|p| p.current);
    for pos in &dying {
        play(
            &mut commands,
            &mut sounds,
            &mut rng,
            &time,
            &settings,
            listener,
            "monster_die",
            Some(pos.current),
            0.9,
        );
    }
}

/// Healing (First Aid, a healer, the inn), Play Dead, and level-ups: this player's own.
#[allow(clippy::too_many_arguments)]
fn skill_sounds(
    mut commands: Commands,
    mut sounds: ResMut<Sounds>,
    mut rng: ResMut<GameRng>,
    time: Res<Time>,
    settings: Res<AudioSettings>,
    mut healed: MessageReader<Healed>,
    mut leveled: MessageReader<LeveledUp>,
    player: Option<Single<(Entity, Has<PlayingDead>, Ref<SimPosition>), With<Player>>>,
    mut was_dead: Local<bool>,
) {
    let Some(player) = player else {
        return;
    };
    let (me, playing_dead, _) = *player;
    if healed.read().any(|h| h.target == me) {
        play(
            &mut commands,
            &mut sounds,
            &mut rng,
            &time,
            &settings,
            None,
            "heal",
            None,
            0.8,
        );
    }
    if leveled.read().any(|l| l.entity == me) {
        play(
            &mut commands,
            &mut sounds,
            &mut rng,
            &time,
            &settings,
            None,
            "level_up",
            None,
            0.9,
        );
    }
    if playing_dead && !*was_dead {
        play(
            &mut commands,
            &mut sounds,
            &mut rng,
            &time,
            &settings,
            None,
            "play_dead",
            None,
            0.8,
        );
    }
    *was_dead = playing_dead;
}

/// A cast starting (anyone's), skills going off that have no hit of their own to be heard by
/// (buffs, Magnum Break's blast, a theft), and this player's skill being refused.
#[allow(clippy::too_many_arguments)]
fn cast_sounds(
    mut commands: Commands,
    mut sounds: ResMut<Sounds>,
    mut rng: ResMut<GameRng>,
    time: Res<Time>,
    settings: Res<AudioSettings>,
    (mut used, mut failed): (MessageReader<SkillUsed>, MessageReader<SkillFailed>),
    started: Query<(&SimPosition, &Casting), Added<Casting>>,
    positions: Query<&SimPosition>,
    player: Option<Single<&SimPosition, With<Player>>>,
) {
    let listener = player.map(|p| p.current);
    for (pos, cast) in &started {
        if cast.total > 0.0 {
            play(
                &mut commands,
                &mut sounds,
                &mut rng,
                &time,
                &settings,
                listener,
                "cast",
                Some(pos.current),
                0.7,
            );
        }
    }
    for skill in used.read() {
        let sound = match skill.skill {
            SkillId::Blessing | SkillId::IncreaseAgi | SkillId::LoudExclamation => "buff",
            SkillId::MagnumBreak => "magnum_break",
            SkillId::Steal => "steal",
            _ => continue,
        };
        let at = positions.get(skill.caster).ok().map(|p| p.current);
        play(
            &mut commands,
            &mut sounds,
            &mut rng,
            &time,
            &settings,
            listener,
            sound,
            at,
            0.9,
        );
    }
    if failed.read().count() > 0 {
        play(
            &mut commands,
            &mut sounds,
            &mut rng,
            &time,
            &settings,
            None,
            "skill_fail",
            None,
            0.6,
        );
    }
}

/// Anything going into the bag (the log's "You got ...").
#[allow(clippy::too_many_arguments)]
fn pickup_sounds(
    mut commands: Commands,
    mut sounds: ResMut<Sounds>,
    mut rng: ResMut<GameRng>,
    time: Res<Time>,
    settings: Res<AudioSettings>,
    mut log: MessageReader<LogMessage>,
) {
    if log.read().any(|m| m.text.starts_with("You got")) {
        play(
            &mut commands,
            &mut sounds,
            &mut rng,
            &time,
            &settings,
            None,
            "pickup",
            None,
            0.7,
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn wav(channels: u16, rate: u32, samples: &[i16]) -> Vec<u8> {
        let data: Vec<u8> = samples.iter().flat_map(|s| s.to_le_bytes()).collect();
        let mut out = Vec::new();
        out.extend(b"RIFF");
        out.extend((36 + data.len() as u32).to_le_bytes());
        out.extend(b"WAVEfmt ");
        out.extend(16u32.to_le_bytes());
        out.extend(1u16.to_le_bytes());
        out.extend(channels.to_le_bytes());
        out.extend(rate.to_le_bytes());
        out.extend((rate * u32::from(channels) * 2).to_le_bytes());
        out.extend((channels * 2).to_le_bytes());
        out.extend(16u16.to_le_bytes());
        out.extend(b"data");
        out.extend((data.len() as u32).to_le_bytes());
        out.extend(data);
        out
    }

    #[test]
    fn reads_16_bit_pcm_and_plays_it_back() {
        let sound = parse_wav(&wav(2, 32000, &[0, 16384, -32768, 32767])).unwrap();
        assert_eq!((sound.channels.get(), sound.rate.get()), (2, 32000));
        let decoder = sound.decoder();
        assert_eq!(decoder.total_duration(), Some(Duration::from_secs_f64(2.0 / 32000.0)));
        let samples: Vec<Sample> = decoder.collect();
        assert_eq!(samples, vec![0.0, 0.5, -1.0, 32767.0 / 32768.0]);
    }

    #[test]
    fn rejects_what_it_cannot_read() {
        assert!(parse_wav(b"not a wav file at all").is_err());
        let mut eight_bit = wav(1, 8000, &[0, 0]);
        eight_bit[34] = 8; // bits per sample
        assert!(parse_wav(&eight_bit).is_err());
    }

    #[test]
    fn hits_sound_like_their_weapon() {
        assert_eq!(
            hit_sound(HitOutcome::Hit(5), WeaponKind::Sword, false, None),
            "hit_sword"
        );
        assert_eq!(
            hit_sound(HitOutcome::Crit(9), WeaponKind::Dagger, false, None),
            "hit_dagger"
        );
        assert_eq!(
            hit_sound(HitOutcome::Miss, WeaponKind::Bow, false, Some(SkillId::DoubleStrafe)),
            "miss"
        );
        assert_eq!(
            hit_sound(HitOutcome::Hit(3), WeaponKind::Unarmed, true, None),
            "hit_monster"
        );
        // A spell sounds like the spell, whatever is in hand.
        assert_eq!(
            hit_sound(HitOutcome::Hit(40), WeaponKind::Rod, false, Some(SkillId::FireBolt)),
            "fire_bolt"
        );
    }
}
