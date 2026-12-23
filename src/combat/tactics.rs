//! Where and when a blow lands changes how hard it lands:
//!
//! - **From behind** (the target's three rear directions): the monster's back multiplier
//!   (`back` in its `.mob.ron`; 1.25 unless it says otherwise), and the blow can't miss.
//! - **From higher ground** (standing two thirds of a cell or more above the target): +20%
//!   damage and +15 HIT.
//! - **Out of cover** (an ambush, see `stealth`): +50%, and it can't miss.
//! - **Into an exposed monster** (left open by its own special attack, see `mobs::ai`): its
//!   exposed multiplier, and every blow is a critical one.
//! - **With an element**: RO's element table (see [`super::element`]).
//!
//! Together they're the blow's [`Edge`]. Each one the player lands is shown on the damage number
//! and, the first time, noted about the monster (see `bestiary`).

use bevy::prelude::*;
use serde::{Deserialize, Serialize};

use super::HitOutcome;
use crate::movement::Dir8;

/// How much higher (world units) an attacker must stand for the high-ground bonus.
pub const HIGH_GROUND_STEP: f32 = 0.75;
pub const HIGH_GROUND_BONUS: f32 = 1.2;
pub const HIGH_GROUND_HIT: i32 = 15;
pub const AMBUSH_BONUS: f32 = 1.5;
/// A monster's back multiplier when its `.mob.ron` doesn't give one.
pub const DEFAULT_BACK: f32 = 1.25;

/// What the position and the moment add to a blow.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Edge {
    /// The element table's multiplier (1 for a Neutral blow on most monsters).
    pub element: f32,
    /// The target's back multiplier, when struck from behind and its back is a weak point.
    pub back: Option<f32>,
    /// Struck from behind at all (for the notes, see `bestiary`).
    pub behind: bool,
    pub high_ground: bool,
    pub ambush: bool,
    /// The target's exposed multiplier, while it's exposed.
    pub exposed: Option<f32>,
}

impl Default for Edge {
    fn default() -> Self {
        Self {
            element: 1.0,
            back: None,
            behind: false,
            high_ground: false,
            ambush: false,
            exposed: None,
        }
    }
}

impl Edge {
    pub fn multiplier(&self) -> f32 {
        self.element
            * self.back.unwrap_or(1.0)
            * if self.high_ground { HIGH_GROUND_BONUS } else { 1.0 }
            * if self.ambush { AMBUSH_BONUS } else { 1.0 }
            * self.exposed.unwrap_or(1.0)
    }

    /// From behind, out of cover or into an exposed monster, a blow can't miss.
    pub fn sure_hit(&self) -> bool {
        self.back.is_some() || self.ambush || self.exposed.is_some()
    }

    pub fn hit_bonus(&self) -> i32 {
        if self.high_ground { HIGH_GROUND_HIT } else { 0 }
    }

    pub fn flags(&self) -> EdgeFlags {
        let mut bits = 0;
        if self.element >= 1.25 {
            bits |= EdgeFlags::WEAK;
        } else if self.element < 1.0 {
            bits |= EdgeFlags::RESIST;
        }
        if self.back.is_some() {
            bits |= EdgeFlags::BACK;
        }
        if self.behind {
            bits |= EdgeFlags::BEHIND;
        }
        if self.high_ground {
            bits |= EdgeFlags::HIGH;
        }
        if self.ambush {
            bits |= EdgeFlags::AMBUSH;
        }
        if self.exposed.is_some() {
            bits |= EdgeFlags::EXPOSED;
        }
        EdgeFlags(bits)
    }

    /// The edge on an outcome already rolled: an exposed target is struck critically for
    /// `crit_damage`, a sure hit that rolled a miss lands for `hit_damage`, and the damage takes
    /// the multiplier.
    pub fn apply(
        &self,
        outcome: HitOutcome,
        hit_damage: impl FnOnce() -> i32,
        crit_damage: impl FnOnce() -> i32,
    ) -> HitOutcome {
        let outcome = if self.exposed.is_some() && !matches!(outcome, HitOutcome::Crit(_)) {
            HitOutcome::Crit(crit_damage())
        } else if outcome == HitOutcome::Miss && self.sure_hit() {
            HitOutcome::Hit(hit_damage())
        } else {
            outcome
        };
        let scale = |d: i32| (d as f32 * self.multiplier()).round() as i32;
        match outcome {
            HitOutcome::Miss => HitOutcome::Miss,
            HitOutcome::Hit(d) => HitOutcome::Hit(scale(d)),
            HitOutcome::Crit(d) => HitOutcome::Crit(scale(d)),
        }
    }
}

/// Which edges a blow had, as bits (on the damage number, in co-op messages, in the notes).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub struct EdgeFlags(pub u8);

impl EdgeFlags {
    pub const WEAK: u8 = 1;
    pub const RESIST: u8 = 2;
    pub const BACK: u8 = 4;
    pub const HIGH: u8 = 8;
    pub const AMBUSH: u8 = 16;
    pub const EXPOSED: u8 = 32;
    /// Struck from behind, weak back or not (no label of its own).
    pub const BEHIND: u8 = 64;

    pub fn has(self, bit: u8) -> bool {
        self.0 & bit != 0
    }

    /// The words for the edges, strongest first, to show over the damage number (nothing does yet).
    #[cfg_attr(not(test), expect(dead_code, reason = "damage numbers don't show the words yet"))]
    pub fn labels(self) -> Vec<&'static str> {
        [
            (Self::EXPOSED, "EXPOSED!"),
            (Self::AMBUSH, "AMBUSH!"),
            (Self::BACK, "BACK!"),
            (Self::WEAK, "WEAK!"),
            (Self::HIGH, "HIGH GROUND"),
            (Self::RESIST, "RESISTED"),
        ]
        .into_iter()
        .filter(|(bit, _)| self.has(*bit))
        .map(|(_, label)| label)
        .collect()
    }
}

/// Whether `attacker` stands behind a unit at `target` that faces `facing`: in its three rear
/// directions (more than 112.5° from where it looks).
pub fn is_behind(target: Vec2, facing: Dir8, attacker: Vec2) -> bool {
    let to = (attacker - target).normalize_or_zero();
    to != Vec2::ZERO && to.dot(facing.to_vec()) < 112.5f32.to_radians().cos()
}

/// Whether an attacker at `attacker_height` has the high ground on a target at `target_height`.
pub fn high_ground(attacker_height: f32, target_height: f32) -> bool {
    attacker_height - target_height >= HIGH_GROUND_STEP
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn behind_means_the_three_rear_directions() {
        // Facing north (-z): anything south of it is behind.
        let at = Vec2::ZERO;
        assert!(is_behind(at, Dir8::N, Vec2::new(0.0, 2.0)));
        assert!(is_behind(at, Dir8::N, Vec2::new(1.5, 1.5)));
        assert!(
            !is_behind(at, Dir8::N, Vec2::new(2.0, 0.0)),
            "beside is a flank, not the back"
        );
        assert!(!is_behind(at, Dir8::N, Vec2::new(0.0, -2.0)));
        assert!(!is_behind(at, Dir8::N, at));
    }

    #[test]
    fn edges_multiply_and_make_blows_land() {
        let back = Edge {
            back: Some(1.6),
            ..default()
        };
        assert!((back.multiplier() - 1.6).abs() < 1e-6);
        assert!(back.sure_hit());
        // A sure hit turns a miss into a hit, then scales it.
        assert_eq!(back.apply(HitOutcome::Miss, || 10, || 99), HitOutcome::Hit(16));
        // An exposed target is struck critically.
        let exposed = Edge {
            exposed: Some(2.0),
            ..default()
        };
        assert_eq!(exposed.apply(HitOutcome::Hit(10), || 10, || 30), HitOutcome::Crit(60));
        // Elements and the rest stack.
        let all = Edge {
            element: 1.5,
            back: Some(1.25),
            behind: true,
            high_ground: true,
            ambush: true,
            exposed: None,
        };
        assert!((all.multiplier() - 1.5 * 1.25 * 1.2 * 1.5).abs() < 1e-5);
        assert_eq!(all.flags().labels(), vec!["AMBUSH!", "BACK!", "WEAK!", "HIGH GROUND"]);
        // A resisted element can still miss, and shows as resisted.
        let resisted = Edge {
            element: 0.5,
            ..default()
        };
        assert_eq!(resisted.apply(HitOutcome::Miss, || 10, || 30), HitOutcome::Miss);
        assert!(resisted.flags().has(EdgeFlags::RESIST));
        assert!(high_ground(2.0, 1.0) && !high_ground(1.2, 1.0));
    }
}
