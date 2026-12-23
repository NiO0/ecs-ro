//! Elements, as in RO: every monster has one, and attacks carry one (a weapon swing is Neutral,
//! a spell its own). How much damage an attack's element does to a defender's is RO's
//! (pre-renewal, level 1) element table. Finding a monster's weak element is one of the things
//! the monster notes record (see `bestiary`).

use bevy::prelude::*;
use serde::{Deserialize, Serialize};

#[derive(Reflect, Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub enum Element {
    #[default]
    Neutral,
    Water,
    Earth,
    Fire,
    Wind,
    Poison,
    Holy,
    Shadow,
    Ghost,
    Undead,
}

/// Damage percent for an attack of the row's element on a defender of the column's element, in
/// [`Element`] order. RO's level-1 table; its negative entries (which heal) are 0 here.
#[rustfmt::skip]
const TABLE: [[u16; 10]; 10] = [
    //        Neu  Wat  Ear  Fir  Win  Poi  Hol  Sha  Gho  Und
    /* Neu */ [100, 100, 100, 100, 100, 100, 100, 100,  25, 100],
    /* Wat */ [100,  25, 100, 150,  50, 100,  75, 100, 100, 100],
    /* Ear */ [100, 100,  25,  50, 150, 100,  75, 100, 100, 100],
    /* Fir */ [100,  50, 150,  25, 100, 100,  75, 100, 100, 125],
    /* Win */ [100, 175,  50, 100,  25, 100,  75, 100, 100, 100],
    /* Poi */ [100, 100, 125, 125, 125,   0,  75,  50, 100,   0],
    /* Hol */ [100, 100, 100, 100, 100, 100,   0, 125, 100, 150],
    /* Sha */ [100, 100, 100, 100, 100,  50, 125,   0, 100,   0],
    /* Gho */ [ 25, 100, 100, 100, 100, 100,  75,  75, 125, 100],
    /* Und */ [100, 100, 100, 100, 100,  50, 100,   0, 100,   0],
];

impl Element {
    #[cfg(test)]
    const ALL: [Element; 10] = [
        Element::Neutral,
        Element::Water,
        Element::Earth,
        Element::Fire,
        Element::Wind,
        Element::Poison,
        Element::Holy,
        Element::Shadow,
        Element::Ghost,
        Element::Undead,
    ];

    pub fn name(self) -> &'static str {
        match self {
            Element::Neutral => "Neutral",
            Element::Water => "Water",
            Element::Earth => "Earth",
            Element::Fire => "Fire",
            Element::Wind => "Wind",
            Element::Poison => "Poison",
            Element::Holy => "Holy",
            Element::Shadow => "Shadow",
            Element::Ghost => "Ghost",
            Element::Undead => "Undead",
        }
    }

    /// The damage multiplier for an attack of this element on a defender of `defender`'s.
    pub fn against(self, defender: Element) -> f32 {
        f32::from(TABLE[self as usize][defender as usize]) / 100.0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_table_matches_ro() {
        assert_eq!(Element::Water.against(Element::Fire), 1.5);
        assert_eq!(Element::Fire.against(Element::Earth), 1.5);
        assert_eq!(Element::Wind.against(Element::Water), 1.75);
        assert_eq!(Element::Holy.against(Element::Shadow), 1.25);
        assert_eq!(Element::Fire.against(Element::Fire), 0.25);
        assert_eq!(Element::Neutral.against(Element::Ghost), 0.25);
        assert_eq!(Element::Neutral.against(Element::Shadow), 1.0);
        for (i, e) in Element::ALL.iter().enumerate() {
            assert_eq!(*e as usize, i);
        }
    }
}
