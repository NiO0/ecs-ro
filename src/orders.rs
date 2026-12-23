//! What the player has been told to do: attack a monster, walk to a spot, pick something up, talk
//! to someone, or walk up to use a skill. It's one component, so there is only ever one order: a
//! new one replaces the old one, whatever it was.
//!
//! The systems that carry an order out each look for their own kind: `player::player_move_intent`
//! (attacks, and the move stick, which cancels any order), `click_move`, `loot`, `npc` and
//! `skills::cast`.

use bevy::prelude::*;

use crate::click_move::MoveOrder;
use crate::combat::{AttackOrder, Engaged, Swing};
use crate::loot::PickupOrder;
use crate::mobs::ai::Leaping;
use crate::movement::Dash;
use crate::npc::TalkOrder;
use crate::skills::{Casting, PlayingDead, Sitting, SkillOrder};
use crate::sprite3d::RestAnimation;
use crate::stealth::{Hiding, ShadowGrace};

/// The player's current order (none: standing by, or steered with the stick).
#[derive(Component, Debug)]
pub enum PlayerOrder {
    Attack(AttackOrder),
    Walk(MoveOrder),
    PickUp(PickupOrder),
    Talk(TalkOrder),
    Skill(SkillOrder),
}

impl PlayerOrder {
    /// Whether it sends the player somewhere other than into a fight.
    pub fn leaves_the_fight(&self) -> bool {
        matches!(
            self,
            PlayerOrder::Walk(_) | PlayerOrder::PickUp(_) | PlayerOrder::Talk(_)
        )
    }
}

/// Gives the player a new order in place of the old one. A swing already started still lands.
pub fn give_order(player: &mut EntityCommands, order: PlayerOrder) {
    player.remove::<Engaged>().insert(order);
}

/// Cancels the player's order, if any. A swing already started still lands.
pub fn cancel_order(player: &mut EntityCommands) {
    player.remove::<(PlayerOrder, Engaged)>();
}

/// Ends everything the player was in the middle of: falling, respawning and arriving in a level
/// start from nothing.
pub fn drop_everything(player: &mut EntityCommands) {
    player.remove::<(
        (PlayerOrder, Engaged, Swing, RestAnimation),
        (Casting, Sitting, PlayingDead),
        (Hiding, ShadowGrace),
        (Dash, Leaping),
    )>();
}
