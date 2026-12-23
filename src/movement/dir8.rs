use std::f32::consts::{FRAC_1_SQRT_2, FRAC_PI_4};

use bevy::prelude::*;
use serde::Deserialize;

/// The eight movement/facing directions, in RO's sprite-row order (S first, clockwise on screen).
/// Ground vectors are `(x, z)` with north = −Z.
#[derive(Reflect, Deserialize, Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum Dir8 {
    #[default]
    S,
    SW,
    W,
    NW,
    N,
    NE,
    E,
    SE,
}

impl Dir8 {
    pub const ALL: [Dir8; 8] = [
        Dir8::S,
        Dir8::SW,
        Dir8::W,
        Dir8::NW,
        Dir8::N,
        Dir8::NE,
        Dir8::E,
        Dir8::SE,
    ];

    /// Unit ground vector `(x, z)`.
    pub fn to_vec(self) -> Vec2 {
        let d = FRAC_1_SQRT_2;
        match self {
            Dir8::S => Vec2::new(0.0, 1.0),
            Dir8::SW => Vec2::new(-d, d),
            Dir8::W => Vec2::new(-1.0, 0.0),
            Dir8::NW => Vec2::new(-d, -d),
            Dir8::N => Vec2::new(0.0, -1.0),
            Dir8::NE => Vec2::new(d, -d),
            Dir8::E => Vec2::new(1.0, 0.0),
            Dir8::SE => Vec2::new(d, d),
        }
    }

    /// One 45° step from this direction towards `goal` (the shorter way round), or `goal` itself.
    pub fn turn_toward(self, goal: Dir8) -> Dir8 {
        let (from, to) = (self as i32, goal as i32);
        let diff = (to - from).rem_euclid(8);
        let step = match diff {
            0 => 0,
            1..=4 => 1,
            _ => -1,
        };
        Self::ALL[(from + step).rem_euclid(8) as usize]
    }

    /// How many 45° steps apart two directions are (0..=4).
    pub fn steps_to(self, other: Dir8) -> i32 {
        let diff = (other as i32 - self as i32).rem_euclid(8);
        diff.min(8 - diff)
    }

    /// Nearest direction to a ground vector `(x, z)`, or `None` for a zero vector.
    pub fn from_vec(v: Vec2) -> Option<Dir8> {
        if v.length_squared() < 1e-8 {
            return None;
        }
        // Angle measured from S (+Z) towards W (−X), matching the enum order.
        let angle = (-v.x).atan2(v.y);
        let index = (angle / FRAC_PI_4).round() as i32;
        Some(Self::ALL[index.rem_euclid(8) as usize])
    }
}

/// Snaps an analog stick vector to the nearest of 8 directions (unit length),
/// or `None` inside the deadzone.
pub fn snap_8(stick: Vec2, deadzone: f32) -> Option<Vec2> {
    if stick.length() < deadzone {
        return None;
    }
    let angle = (stick.y.atan2(stick.x) / FRAC_PI_4).round() * FRAC_PI_4;
    Some(Vec2::from_angle(angle))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vectors_round_trip() {
        for dir in Dir8::ALL {
            assert_eq!(Dir8::from_vec(dir.to_vec()), Some(dir));
            assert_eq!(Dir8::from_vec(dir.to_vec() * 0.01), Some(dir));
        }
        assert_eq!(Dir8::from_vec(Vec2::ZERO), None);
    }

    #[test]
    fn north_is_negative_z() {
        assert_eq!(Dir8::from_vec(Vec2::new(0.0, -3.0)), Some(Dir8::N));
        assert_eq!(Dir8::from_vec(Vec2::new(2.0, 0.1)), Some(Dir8::E));
        assert_eq!(Dir8::from_vec(Vec2::new(-1.0, 1.1)), Some(Dir8::SW));
    }

    #[test]
    fn snap_8_respects_deadzone_and_sectors() {
        assert_eq!(snap_8(Vec2::new(0.1, 0.1), 0.3), None);
        let up = snap_8(Vec2::new(0.2, 0.9), 0.3).unwrap();
        assert!(up.distance(Vec2::Y) < 1e-5);
        let diagonal = snap_8(Vec2::new(0.7, 0.6), 0.3).unwrap();
        assert!(diagonal.distance(Vec2::new(FRAC_1_SQRT_2, FRAC_1_SQRT_2)) < 1e-5);
    }
}
