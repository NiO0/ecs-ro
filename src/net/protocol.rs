//! The co-op wire protocol: every message the host and its guests exchange. Each message travels
//! as one postcard frame over TCP (see [`super::transport`]).
//!
//! Positions are plain arrays, so the wire format doesn't depend on engine types.

use serde::{Deserialize, Serialize};

use crate::combat::tactics::EdgeFlags;
use crate::combat::{HitOutcome, Stats};
use crate::progression::tables::Job;
use crate::skills::SkillId;
use crate::skills::buffs::BuffKind;

/// Bumped whenever a message changes; a guest must match the host.
pub const VERSION: u32 = 6;
pub const DEFAULT_PORT: u16 = 7777;
/// The host plus up to seven guests.
pub const MAX_PARTY: usize = 8;

/// A party member's number in the session: the host is 0, guests get 1 to 7.
pub type PeerId = u8;

/// Who someone is: what the others need to show them.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct MemberInfo {
    pub peer: PeerId,
    pub name: String,
    /// Hairstyle (row block of the head sheet).
    pub hair: u32,
    pub stats: Stats,
    /// The weapon in hand (asset path of its `.item.ron`), if any.
    pub weapon: Option<String>,
    /// Their class (it sets their look).
    pub job: Job,
}

/// What a character's sprite is doing.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq)]
pub struct AnimSync {
    /// Index into [`super::ANIMS`].
    pub name: u8,
    /// Playback rate (attacks speed up at high ASPD).
    pub speed: f32,
    /// How many swings the character has started (wrapping): a change means a new attack,
    /// even when the last one never visibly ended.
    pub swings: u8,
}

/// A player character's state, sent about 20 times a second.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
pub struct PlayerState {
    pub pos: [f32; 2],
    /// Cells per second, so the others can keep it moving between updates.
    pub vel: [f32; 2],
    pub facing: u8,
    pub anim: AnimSync,
    pub hp: i32,
    pub max_hp: i32,
    /// Fallen, or playing dead: monsters leave them alone.
    pub dead: bool,
    /// Unseen: hiding, or just out of the shadows (Shadow Step). Tall grass isn't in it: every
    /// game sees for itself who stands in some.
    pub hidden: bool,
    /// Base and job level (a rise shows the level-up effect).
    pub level: u8,
    pub job_level: u8,
}

/// A monster's state, sent about 20 times a second.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
pub struct MobState {
    pub id: u32,
    pub pos: [f32; 2],
    pub vel: [f32; 2],
    pub facing: u8,
    pub anim: AnimSync,
    pub hp: i32,
    pub tell: MobTell,
}

/// A monster's special attack as the guests see it (the warning, the stars: see `mobs::tells`).
#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq)]
pub enum MobTell {
    #[default]
    None,
    /// Winding up a lunge (or a leap) at `to`, `remaining` of `total` seconds to go.
    Windup {
        leap: bool,
        to: [f32; 2],
        total: f32,
        remaining: f32,
    },
    Exposed,
}

/// A monster appearing: its kind (asset path of its `.mob.ron`) and where it is.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct MobSpawn {
    pub def: String,
    pub max_hp: i32,
    pub state: MobState,
}

/// An item landing on the ground (asset path of its `.item.ron`), popping from `from` to `to`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ItemDrop {
    pub id: u32,
    pub item: String,
    pub qty: u32,
    pub from: [f32; 3],
    pub to: [f32; 3],
    /// Seconds before it vanishes.
    pub expires_in: f32,
}

/// One side of a hit.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub enum Unit {
    Mob(u32),
    Player(PeerId),
}

/// What a guest's character fights with. The host works out its combat numbers from this.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Loadout {
    /// Before buffs and passive skills.
    pub stats: Stats,
    /// The skills learned, with their levels.
    pub skills: Vec<(SkillId, u8)>,
    pub buffs: Vec<(BuffKind, u8)>,
    pub weapon: Option<String>,
    pub job: Job,
}

/// Guest to host.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub enum ToHost {
    /// The first message on a new connection.
    Hello {
        version: u32,
        name: String,
        hair: u32,
        stats: Stats,
        weapon: Option<String>,
        job: Job,
    },
    State(PlayerState),
    /// My stats, skills, buffs, weapon or class changed: roll my hits with this, and show this
    /// weapon and class.
    Gear(Loadout),
    /// My swing at this monster reached its hit frame: roll it.
    Hit {
        mob: u32,
    },
    /// I used a skill (on this monster, or around `at`): show the others, and roll its strikes
    /// as they land.
    Cast {
        skill: SkillId,
        level: u8,
        mob: Option<u32>,
        at: [f32; 2],
    },
    /// I'm next to this ground item: may I have it?
    Pickup {
        item: u32,
    },
    /// I used a warp (or an NPC) to this level: take the party there.
    Travel {
        level: String,
        spawn: Option<[i32; 2]>,
    },
}

/// Host to guests.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub enum ToGuest {
    /// You're in: your number, the level to load and who else is here (host included).
    /// Every monster and ground item follows as `MobSpawned` / `ItemDropped`.
    Welcome {
        you: PeerId,
        level: String,
        members: Vec<MemberInfo>,
    },
    Refused {
        reason: String,
    },
    Joined(MemberInfo),
    Left(PeerId),
    Players(Vec<(PeerId, PlayerState)>),
    /// The party moves to another level.
    Level {
        path: String,
        spawn: Option<[i32; 2]>,
    },
    MobSpawned(MobSpawn),
    Mobs(Vec<MobState>),
    MobDied(u32),
    /// A monster or ground item is gone.
    Gone(u32),
    Damage {
        attacker: Unit,
        target: Unit,
        outcome: HitOutcome,
        skill: Option<SkillId>,
        edge: EdgeFlags,
    },
    /// Someone used a skill (its effect and sound).
    Cast {
        caster: Unit,
        skill: SkillId,
        level: u8,
        mob: Option<u32>,
        at: [f32; 2],
    },
    ItemDropped(ItemDrop),
    /// The item you asked for is yours.
    ItemGranted {
        item: String,
        qty: u32,
    },
    /// Something for your message log: why your Steal came to nothing.
    Notice {
        text: String,
    },
    /// Your share of a kill's EXP.
    Exp {
        base: u64,
        job: u64,
    },
    /// A member took another weapon in hand (or put theirs away), or changed class.
    Gear {
        peer: PeerId,
        weapon: Option<String>,
        job: Job,
    },
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn messages_survive_the_round_trip() {
        let stats = Stats {
            level: 3,
            str: 5,
            agi: 7,
            vit: 2,
            int: 1,
            dex: 4,
            luk: 9,
        };
        let state = MobState {
            id: 41,
            pos: [1.5, -3.25],
            vel: [0.0, 2.0],
            facing: 6,
            anim: AnimSync {
                name: 3,
                speed: 1.5,
                swings: 255,
            },
            hp: 12,
            tell: MobTell::Windup {
                leap: true,
                to: [2.0, 3.5],
                total: 0.6,
                remaining: 0.25,
            },
        };
        let to_guest = [
            ToGuest::Welcome {
                you: 2,
                level: "levels/meadow/meadow.level.ron".into(),
                members: vec![MemberInfo {
                    peer: 0,
                    name: "Host".into(),
                    hair: 3,
                    stats,
                    weapon: Some("items/knife.item.ron".into()),
                    job: Job::Mage,
                }],
            },
            ToGuest::Mobs(vec![state, state]),
            ToGuest::Damage {
                attacker: Unit::Player(1),
                target: Unit::Mob(41),
                outcome: HitOutcome::Crit(17),
                skill: Some(SkillId::Bash),
                edge: EdgeFlags(EdgeFlags::BACK | EdgeFlags::WEAK),
            },
            ToGuest::Cast {
                caster: Unit::Player(2),
                skill: SkillId::FireBolt,
                level: 10,
                mob: Some(41),
                at: [3.0, -1.5],
            },
            ToGuest::Level {
                path: "levels/test_field/test_field.level.ron".into(),
                spawn: Some([-4, 7]),
            },
        ];
        for message in to_guest {
            let bytes = postcard::to_allocvec(&message).unwrap();
            assert_eq!(postcard::from_bytes::<ToGuest>(&bytes).unwrap(), message);
        }
        let hello = ToHost::Hello {
            version: VERSION,
            name: "Guest".into(),
            hair: 1,
            stats,
            weapon: None,
            job: Job::Novice,
        };
        let gear = ToHost::Gear(Loadout {
            stats,
            skills: vec![(SkillId::BasicSkill, 9), (SkillId::Blessing, 3)],
            buffs: vec![(BuffKind::Blessing, 3)],
            weapon: Some("items/rod.item.ron".into()),
            job: Job::Acolyte,
        });
        for message in [hello, gear] {
            let bytes = postcard::to_allocvec(&message).unwrap();
            assert_eq!(postcard::from_bytes::<ToHost>(&bytes).unwrap(), message);
        }
    }

    #[test]
    fn a_state_update_is_small() {
        let state = MobState {
            id: 1000,
            pos: [10.0, 10.0],
            vel: [0.0, 0.0],
            facing: 0,
            anim: AnimSync::default(),
            hp: 50,
            tell: MobTell::None,
        };
        // 30 monsters, 20 times a second, to 7 guests stays well under a megabit.
        let bytes = postcard::to_allocvec(&state).unwrap().len();
        assert!(bytes <= 32, "{bytes} bytes");
    }
}
