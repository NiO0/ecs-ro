//! Which direction a unit is seen from, and which sheet strip shows it.

use serde::Deserialize;

use crate::movement::Dir8;
use bevy::math::Vec2;

/// How many directions an animation was drawn in. Missing directions are mirrored.
#[derive(Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub enum Views {
    /// One strip for every direction.
    One,
    /// Front diagonal (SW) and back diagonal (NW); the east side is mirrored.
    Two,
    /// S, SW, W, NW, N; the east side is mirrored (RO's usual layout).
    Five,
    /// S, SW, W, NW, N, NE, E, SE.
    Eight,
}

impl Views {
    pub fn strip_count(self) -> usize {
        match self {
            Views::One => 1,
            Views::Two => 2,
            Views::Five => 5,
            Views::Eight => 8,
        }
    }

    /// The strip that shows a unit seen as `view`, and whether to mirror it horizontally.
    pub fn strip(self, view: Dir8) -> (usize, bool) {
        use Dir8::*;
        match self {
            Views::One => (0, false),
            Views::Two => match view {
                S | SW | W => (0, false),
                SE | E => (0, true),
                NW | N => (1, false),
                NE => (1, true),
            },
            Views::Five => match view {
                S => (0, false),
                SW => (1, false),
                W => (2, false),
                NW => (3, false),
                N => (4, false),
                NE => (3, true),
                E => (2, true),
                SE => (1, true),
            },
            Views::Eight => (view as usize, false),
        }
    }

    /// The direction the chosen strip actually depicts, so attached layers (heads) can match it.
    pub fn shown(self, view: Dir8) -> Dir8 {
        use Dir8::*;
        match self {
            Views::Two => match view {
                S | SW | W => SW,
                SE | E => SE,
                NW | N => NW,
                NE => NE,
            },
            _ => view,
        }
    }
}

/// How a unit facing `facing` looks from a camera at `camera_yaw`: N = seen from behind,
/// S = facing the camera, E = facing screen-right.
pub fn view_direction(facing: Dir8, camera_yaw: f32) -> Dir8 {
    let v = facing.to_vec();
    let right = Vec2::new(camera_yaw.cos(), -camera_yaw.sin());
    let away = Vec2::new(-camera_yaw.sin(), -camera_yaw.cos());
    Dir8::from_vec(Vec2::new(v.dot(right), -v.dot(away))).unwrap_or(facing)
}

#[cfg(test)]
mod tests {
    use std::f32::consts::{FRAC_PI_2, FRAC_PI_4};

    use super::*;

    #[test]
    fn default_camera_sees_world_directions() {
        for dir in Dir8::ALL {
            assert_eq!(view_direction(dir, 0.0), dir);
        }
    }

    #[test]
    fn rotated_camera_shifts_the_view() {
        // Camera orbited a quarter turn: it now looks west, so north is screen-right.
        assert_eq!(view_direction(Dir8::N, FRAC_PI_2), Dir8::E);
        assert_eq!(view_direction(Dir8::W, FRAC_PI_2), Dir8::N);
        // Camera one 45° step round to the south-east: a unit facing south now faces down-left.
        assert_eq!(view_direction(Dir8::S, FRAC_PI_4), Dir8::SW);
    }

    #[test]
    fn five_views_mirror_the_east_side() {
        assert_eq!(Views::Five.strip(Dir8::E), (2, true));
        assert_eq!(Views::Five.strip(Dir8::NE), (3, true));
        assert_eq!(Views::Five.strip(Dir8::N), (4, false));
    }

    #[test]
    fn two_views_split_front_and_back() {
        assert_eq!(Views::Two.strip(Dir8::S), (0, false));
        assert_eq!(Views::Two.strip(Dir8::E), (0, true));
        assert_eq!(Views::Two.strip(Dir8::N), (1, false));
        assert_eq!(Views::Two.shown(Dir8::W), Dir8::SW);
        assert_eq!(Views::Two.shown(Dir8::NE), Dir8::NE);
    }
}
