//! The DualSense's own audio device (USB): four channels at 48 kHz. The first pair plays on the
//! controller's speaker (or a headset plugged into it); the second pair drives the left and right
//! haptic actuators. That is how the "HD haptics" work: an effect is a low-frequency waveform
//! played to the actuators.
//!
//! A background thread finds the device (again after it is unplugged) and runs one output
//! stream. The game queues [`Command`]s; the stream's callback mixes whatever is playing.

use std::{
    collections::VecDeque,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU16, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

use bevy::log::{info, warn};
use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};

/// A mono sound and its sample rate.
#[derive(Clone)]
pub struct Sound {
    pub samples: Arc<[f32]>,
    pub rate: u32,
}

impl Sound {
    pub fn new(samples: Vec<f32>, rate: u32) -> Self {
        Self {
            samples: samples.into(),
            rate,
        }
    }
}

/// Where a sound plays.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Out {
    Speaker,
    /// The haptic actuators, with a gain for each side.
    Haptics {
        left: f32,
        right: f32,
    },
}

/// Sounds that play on and on, at a volume the game keeps adjusting.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum LoopId {
    Water,
    Fire,
    GrassRustle,
    GrassHaptic,
}

pub enum Command {
    Play {
        sound: Sound,
        gain: f32,
        out: Out,
    },
    /// Start a loop, or change its volume (it glides there).
    Loop {
        id: LoopId,
        sound: Sound,
        out: Out,
        gain: f32,
    },
}

/// Device names the controller's audio endpoint goes by.
const DEVICE_NAMES: [&str; 2] = ["DualSense", "Wireless Controller"];
/// How long a loop takes to glide to a new volume.
const LOOP_GLIDE_SECS: f32 = 0.25;
/// At most this many one-shots at once (more are dropped).
const MAX_PLAYING: usize = 32;

/// The game's end of the link.
#[derive(Clone)]
pub struct AudioLink {
    queue: Arc<Mutex<VecDeque<Command>>>,
    channels: Arc<AtomicU16>,
}

impl AudioLink {
    /// Starts the background thread.
    pub fn start() -> Self {
        let link = Self {
            queue: Arc::new(Mutex::new(VecDeque::new())),
            channels: Arc::new(AtomicU16::new(0)),
        };
        let (queue, channels) = (link.queue.clone(), link.channels.clone());
        let started = thread::Builder::new()
            .name("dualsense-audio".into())
            .spawn(move || run(queue, channels));
        if let Err(e) = started {
            warn!("DualSense audio thread didn't start: {e}");
        }
        link
    }

    pub fn send(&self, command: Command) {
        if self.channels() == 0 {
            return;
        }
        if let Ok(mut queue) = self.queue.lock()
            && queue.len() < 256
        {
            queue.push_back(command);
        }
    }

    /// The device's channel count: 0 without it, 4 with the haptic channels.
    pub fn channels(&self) -> u16 {
        self.channels.load(Ordering::Relaxed)
    }
}

/// The controller's endpoint. Windows calls it plain "Speakers"; its driver name, and the full
/// name ("Speakers (DualSense Wireless Controller)"), say whose it is.
fn find_device(host: &cpal::Host) -> Option<cpal::Device> {
    host.output_devices().ok()?.find(|device| {
        device.description().is_ok_and(|d| {
            let mut names = std::iter::once(d.name())
                .chain(d.driver())
                .chain(d.extended().iter().map(String::as_str));
            names.any(|name| DEVICE_NAMES.iter().any(|wanted| name.contains(wanted)))
        })
    })
}

/// Keeps a stream to the controller running, rebuilding it whenever the device comes back.
fn run(queue: Arc<Mutex<VecDeque<Command>>>, channels: Arc<AtomicU16>) {
    let host = cpal::default_host();
    loop {
        let Some(device) = find_device(&host) else {
            channels.store(0, Ordering::Relaxed);
            thread::sleep(Duration::from_secs(2));
            continue;
        };
        let failed = Arc::new(AtomicBool::new(false));
        let stream = match open(&device, queue.clone(), failed.clone()) {
            Ok((stream, count)) => {
                info!(
                    "DualSense audio: {count} channels ({})",
                    if count >= 4 {
                        "speaker and HD haptics"
                    } else {
                        "speaker only"
                    }
                );
                channels.store(count, Ordering::Relaxed);
                stream
            }
            Err(e) => {
                warn!("DualSense audio: {e}");
                thread::sleep(Duration::from_secs(5));
                continue;
            }
        };
        // Hold the stream until it fails or the device disappears.
        let mut checked = Instant::now();
        while !failed.load(Ordering::Relaxed) {
            thread::sleep(Duration::from_millis(250));
            if checked.elapsed() > Duration::from_secs(3) {
                checked = Instant::now();
                if find_device(&host).is_none() {
                    break;
                }
            }
        }
        channels.store(0, Ordering::Relaxed);
        drop(stream);
        info!("DualSense audio: device gone");
        if let Ok(mut queue) = queue.lock() {
            queue.clear();
        }
    }
}

fn open(
    device: &cpal::Device,
    queue: Arc<Mutex<VecDeque<Command>>>,
    failed: Arc<AtomicBool>,
) -> Result<(cpal::Stream, u16), String> {
    let supported = device.default_output_config().map_err(|e| e.to_string())?;
    let config = supported.config();
    let stream = match supported.sample_format() {
        cpal::SampleFormat::F32 => build::<f32>(device, &config, queue, failed),
        cpal::SampleFormat::I16 => build::<i16>(device, &config, queue, failed),
        cpal::SampleFormat::I32 => build::<i32>(device, &config, queue, failed),
        other => return Err(format!("unsupported sample format {other:?}")),
    }?;
    stream.play().map_err(|e| e.to_string())?;
    Ok((stream, config.channels))
}

fn build<T>(
    device: &cpal::Device,
    config: &cpal::StreamConfig,
    queue: Arc<Mutex<VecDeque<Command>>>,
    failed: Arc<AtomicBool>,
) -> Result<cpal::Stream, String>
where
    T: cpal::SizedSample + cpal::FromSample<f32>,
{
    let mut mixer = Mixer::new(config.sample_rate, config.channels as usize);
    let mut scratch = Vec::new();
    device
        .build_output_stream::<T, _, _>(
            config,
            move |data: &mut [T], _| {
                mixer.take(&queue);
                scratch.resize(data.len(), 0.0);
                mixer.render(&mut scratch);
                for (out, value) in data.iter_mut().zip(&scratch) {
                    *out = <T as cpal::Sample>::from_sample(*value);
                }
            },
            move |e| {
                warn!("DualSense audio stream: {e}");
                failed.store(true, Ordering::Relaxed);
            },
            None,
        )
        .map_err(|e| e.to_string())
}

struct Playing {
    sound: Sound,
    pos: f64,
    step: f64,
    gain: f32,
    out: Out,
}

struct Looping {
    id: LoopId,
    sound: Sound,
    pos: f64,
    step: f64,
    gain: f32,
    target: f32,
    out: Out,
}

/// Mixes one-shots and loops into the device's channels.
pub struct Mixer {
    rate: u32,
    channels: usize,
    playing: Vec<Playing>,
    loops: Vec<Looping>,
}

impl Mixer {
    pub fn new(rate: u32, channels: usize) -> Self {
        Self {
            rate: rate.max(1),
            channels: channels.max(1),
            playing: Vec::new(),
            loops: Vec::new(),
        }
    }

    /// Takes queued commands, without waiting if the game holds the queue right now.
    fn take(&mut self, queue: &Mutex<VecDeque<Command>>) {
        let Ok(mut queue) = queue.try_lock() else {
            return;
        };
        while let Some(command) = queue.pop_front() {
            self.apply(command);
        }
    }

    pub fn apply(&mut self, command: Command) {
        match command {
            Command::Play { sound, gain, out } => {
                if self.playing.len() < MAX_PLAYING && !sound.samples.is_empty() {
                    let step = sound.rate as f64 / self.rate as f64;
                    self.playing.push(Playing {
                        sound,
                        pos: 0.0,
                        step,
                        gain,
                        out,
                    });
                }
            }
            Command::Loop { id, sound, out, gain } => match self.loops.iter_mut().find(|l| l.id == id) {
                Some(found) => {
                    found.target = gain;
                    found.out = out;
                }
                None if gain > 0.0 && !sound.samples.is_empty() => {
                    let step = sound.rate as f64 / self.rate as f64;
                    self.loops.push(Looping {
                        id,
                        sound,
                        pos: 0.0,
                        step,
                        gain: 0.0,
                        target: gain,
                        out,
                    });
                }
                None => {}
            },
        }
    }

    /// Fills interleaved frames: speaker on channels 1–2, haptics on 3–4.
    pub fn render(&mut self, out: &mut [f32]) {
        let glide = 1.0 / (LOOP_GLIDE_SECS * self.rate as f32);
        for frame in out.chunks_mut(self.channels) {
            let (mut speaker, mut left, mut right) = (0.0f32, 0.0f32, 0.0f32);
            let mut mix = |value: f32, out: Out| match out {
                Out::Speaker => speaker += value,
                Out::Haptics { left: l, right: r } => {
                    left += value * l;
                    right += value * r;
                }
            };
            for p in &mut self.playing {
                let value = sample_at(&p.sound.samples, p.pos, false);
                p.pos += p.step;
                mix(value * p.gain, p.out);
            }
            for l in &mut self.loops {
                l.gain += (l.target - l.gain).clamp(-glide, glide);
                if l.gain > 1e-4 {
                    mix(sample_at(&l.sound.samples, l.pos, true) * l.gain, l.out);
                }
                l.pos = (l.pos + l.step) % l.sound.samples.len() as f64;
            }
            frame.fill(0.0);
            frame[0] = speaker.clamp(-1.0, 1.0);
            if frame.len() > 1 {
                frame[1] = speaker.clamp(-1.0, 1.0);
            }
            if frame.len() >= 4 {
                // The actuators clip harshly: round the peaks off instead.
                frame[2] = left.tanh();
                frame[3] = right.tanh();
            }
        }
        self.playing.retain(|p| p.pos < p.sound.samples.len() as f64);
        self.loops.retain(|l| l.gain > 1e-4 || l.target > 0.0);
    }
}

/// A sample between two stored ones (linear), so sounds play at any device rate.
fn sample_at(samples: &[f32], pos: f64, wrap: bool) -> f32 {
    let len = samples.len();
    if len == 0 {
        return 0.0;
    }
    let i = pos as usize;
    if i >= len && !wrap {
        return 0.0; // a one-shot that has ended (it is dropped after this buffer)
    }
    let frac = (pos - i as f64) as f32;
    let a = samples[i % len];
    let b = if i + 1 < len {
        samples[i + 1]
    } else if wrap {
        samples[0]
    } else {
        0.0
    };
    a + (b - a) * frac
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn speaker_and_haptics_go_to_their_own_channels() {
        let mut mixer = Mixer::new(48_000, 4);
        let ones = Sound::new(vec![0.5; 8], 48_000);
        mixer.apply(Command::Play {
            sound: ones.clone(),
            gain: 1.0,
            out: Out::Speaker,
        });
        mixer.apply(Command::Play {
            sound: ones,
            gain: 1.0,
            out: Out::Haptics { left: 1.0, right: 0.0 },
        });
        let mut out = vec![0.0; 4 * 4];
        mixer.render(&mut out);
        assert_eq!((out[0], out[1]), (0.5, 0.5), "speaker on both of the first pair");
        assert!((out[2] - 0.5f32.tanh()).abs() < 1e-6, "left actuator");
        assert_eq!(out[3], 0.0, "nothing on the right actuator");
    }

    #[test]
    fn one_shots_end_and_loops_glide_and_resample() {
        let mut mixer = Mixer::new(48_000, 2);
        mixer.apply(Command::Play {
            sound: Sound::new(vec![1.0; 3], 24_000),
            gain: 1.0,
            out: Out::Speaker,
        });
        let mut out = vec![0.0; 2 * 10];
        mixer.render(&mut out);
        // Half the device's rate: three samples last six frames.
        assert!(out[2 * 4] > 0.0 && out[2 * 6] == 0.0, "{out:?}");
        assert!(mixer.playing.is_empty());

        let hum = Sound::new(vec![1.0; 100], 48_000);
        mixer.apply(Command::Loop {
            id: LoopId::Water,
            sound: hum.clone(),
            out: Out::Speaker,
            gain: 1.0,
        });
        let mut out = vec![0.0; 2 * 48];
        mixer.render(&mut out);
        assert!(
            out[0] < out[2 * 47] && out[2 * 47] < 0.1,
            "fading in: {} {}",
            out[0],
            out[2 * 47]
        );
        mixer.apply(Command::Loop {
            id: LoopId::Water,
            sound: hum,
            out: Out::Speaker,
            gain: 0.0,
        });
        let mut out = vec![0.0; 2 * 48_000];
        mixer.render(&mut out);
        assert!(mixer.loops.is_empty(), "faded out and dropped");
    }
}
