//! The haptic waveforms: short low-frequency signals for the controller's actuators (see
//! `audio`). They're made here, in code, at 48 kHz.
//!
//! The actuators feel 50–300 Hz best: a low sine reads as a soft thud, a higher one as a crisp
//! tap, filtered noise as texture. Each ground has its own footstep: grass soft and diffuse,
//! dirt a dull thud, stone a sharp click, wood a hollow knock, a rug barely anything.

use std::f32::consts::{PI, TAU};

use crate::level::ground::Ground;

/// Sample rate of every waveform here.
pub const RATE: u32 = 48_000;

fn seconds(n: f32) -> usize {
    (n * RATE as f32) as usize
}

/// Repeatable noise (xorshift), so every run feels the same.
struct Noise(u32);

impl Noise {
    fn next(&mut self) -> f32 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 17;
        self.0 ^= self.0 << 5;
        (self.0 as f32 / u32::MAX as f32) * 2.0 - 1.0
    }
}

/// Noise smoothed by a moving average `width` samples wide (wider: lower and softer).
fn soft_noise(len: usize, width: usize, seed: u32) -> Vec<f32> {
    let mut noise = Noise(seed.max(1));
    let raw: Vec<f32> = (0..len + width).map(|_| noise.next()).collect();
    let mut out = Vec::with_capacity(len);
    let mut sum: f32 = raw[..width].iter().sum();
    for i in 0..len {
        out.push(sum / width as f32 * (width as f32).sqrt());
        sum += raw[i + width] - raw[i];
    }
    out
}

/// A decaying sine: `freq` Hz, falling off at `decay` per second, `length` seconds long.
fn ping(freq: f32, decay: f32, length: f32) -> Vec<f32> {
    (0..seconds(length))
        .map(|i| {
            let t = i as f32 / RATE as f32;
            (TAU * freq * t).sin() * (-decay * t).exp()
        })
        .collect()
}

fn mix(parts: &[(&[f32], f32)]) -> Vec<f32> {
    let len = parts.iter().map(|(p, _)| p.len()).max().unwrap_or(0);
    let mut out = vec![0.0; len];
    for (part, gain) in parts {
        for (o, v) in out.iter_mut().zip(part.iter()) {
            *o += v * gain;
        }
    }
    out
}

fn decayed(mut samples: Vec<f32>, decay: f32) -> Vec<f32> {
    for (i, s) in samples.iter_mut().enumerate() {
        *s *= (-decay * i as f32 / RATE as f32).exp();
    }
    samples
}

/// One footstep on `ground`.
pub fn footstep(ground: Ground) -> Vec<f32> {
    match ground {
        Ground::Grass => {
            let body = ping(85.0, 38.0, 0.08);
            let rustle = decayed(soft_noise(seconds(0.08), 60, 11), 30.0);
            mix(&[(&body, 0.35), (&rustle, 0.3)])
        }
        Ground::Dirt => {
            let body = ping(68.0, 32.0, 0.09);
            let grit = decayed(soft_noise(seconds(0.06), 30, 12), 55.0);
            mix(&[(&body, 0.55), (&grit, 0.12)])
        }
        Ground::Stone => {
            let click = ping(230.0, 110.0, 0.03);
            let tail = ping(115.0, 45.0, 0.05);
            mix(&[(&click, 0.65), (&tail, 0.2)])
        }
        Ground::Wood => {
            let knock = ping(140.0, 42.0, 0.08);
            let ring = ping(285.0, 70.0, 0.05);
            mix(&[(&knock, 0.5), (&ring, 0.22)])
        }
        Ground::Cloth => ping(62.0, 55.0, 0.06).into_iter().map(|v| v * 0.22).collect(),
        Ground::Water => {
            let slosh = soft_noise(seconds(0.16), 90, 13);
            let len = slosh.len() as f32;
            slosh
                .iter()
                .enumerate()
                .map(|(i, v)| v * 0.4 * (PI * i as f32 / len).sin())
                .collect()
        }
    }
}

/// Tall grass brushing past, as a texture to loop (its volume follows how fast you wade).
pub fn grass_texture() -> Vec<f32> {
    let len = seconds(2.0);
    let fine = soft_noise(len, 40, 21);
    // Slow swells, as blades catch and slip off the legs.
    let swell = soft_noise(len, 2400, 22);
    let mut out: Vec<f32> = fine
        .iter()
        .zip(&swell)
        .map(|(f, s)| 0.4 * f * (0.55 + 0.45 * s.abs().min(1.0)))
        .collect();
    // Cross-fade the ends so it loops without a seam.
    let fade = seconds(0.1);
    for i in 0..fade {
        let w = i as f32 / fade as f32;
        let end = len - fade + i;
        out[i] = out[i] * w + out[end] * (1.0 - w);
    }
    out.truncate(len - fade);
    out
}

/// A faint tick: a new target.
pub fn tick() -> Vec<f32> {
    let n = seconds(0.012);
    (0..n)
        .map(|i| {
            let t = i as f32 / RATE as f32;
            let window = (PI * i as f32 / n as f32).sin().powi(2);
            (TAU * 230.0 * t).sin() * window * 0.4
        })
        .collect()
}

/// A blow taken: a heavy thud.
pub fn thump() -> Vec<f32> {
    let low = ping(55.0, 16.0, 0.18);
    let punch = ping(110.0, 40.0, 0.08);
    mix(&[(&low, 0.8), (&punch, 0.35)])
}

/// A blow landed: a short, crisp tap (`crit`: a double tap).
pub fn tap(crit: bool) -> Vec<f32> {
    let one = ping(165.0, 85.0, 0.035);
    if !crit {
        return one.into_iter().map(|v| v * 0.45).collect();
    }
    let mut out = vec![0.0; seconds(0.09)];
    for (start, gain) in [(0, 0.55), (seconds(0.05), 0.7)] {
        for (i, v) in one.iter().enumerate() {
            if let Some(o) = out.get_mut(start + i) {
                *o += v * gain;
            }
        }
    }
    out
}

/// A skill going off: a short rising buzz.
pub fn cast() -> Vec<f32> {
    let n = seconds(0.14);
    let mut phase = 0.0f32;
    (0..n)
        .map(|i| {
            let x = i as f32 / n as f32;
            phase += TAU * (90.0 + 120.0 * x) / RATE as f32;
            phase.sin() * (PI * x).sin() * 0.35
        })
        .collect()
}

/// A level up: a swell rising under the hands.
pub fn swell() -> Vec<f32> {
    let n = seconds(0.9);
    let mut phase = 0.0f32;
    (0..n)
        .map(|i| {
            let x = i as f32 / n as f32;
            phase += TAU * (60.0 + 140.0 * x) / RATE as f32;
            phase.sin() * (PI * x).sin().powf(1.5) * 0.6
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const GROUNDS: [Ground; 6] = [
        Ground::Grass,
        Ground::Dirt,
        Ground::Stone,
        Ground::Wood,
        Ground::Cloth,
        Ground::Water,
    ];

    fn peak(samples: &[f32]) -> f32 {
        samples.iter().fold(0.0f32, |m, v| m.max(v.abs()))
    }

    #[test]
    fn waveforms_are_short_bounded_and_end_quietly() {
        for ground in GROUNDS {
            let step = footstep(ground);
            assert!(!step.is_empty() && step.len() < seconds(0.2), "{ground:?}");
            assert!(peak(&step) <= 1.0, "{ground:?}");
            assert!(step.last().unwrap().abs() < 0.2, "{ground:?} ends abruptly");
        }
        for wave in [tick(), thump(), tap(false), tap(true), cast(), swell(), grass_texture()] {
            assert!(!wave.is_empty() && peak(&wave) <= 1.0);
        }
        // The tick is the faintest thing here.
        assert!(peak(&tick()) < peak(&thump()));
    }

    #[test]
    fn each_ground_feels_different() {
        let steps: Vec<Vec<f32>> = GROUNDS.iter().map(|g| footstep(*g)).collect();
        for (i, a) in steps.iter().enumerate() {
            for b in &steps[i + 1..] {
                assert_ne!(a, b);
            }
        }
        // A rug is softer than stone.
        assert!(peak(&footstep(Ground::Cloth)) < peak(&footstep(Ground::Stone)));
    }
}
