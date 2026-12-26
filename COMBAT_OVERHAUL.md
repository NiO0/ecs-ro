# Combat overhaul: review and proposal

**Status (2026-12-26): a proposal. Nothing in here is built yet.** It reviews the combat of v0.1.0 (branch `ro-levels`) and suggests how to make fights satisfying and engaging. When a part is built, move what it became into `PLAN.md` (§5.4–5.6, §5.13) and tick it off here.

The numbers under "today" come from the code, and from a simulation that uses the same formulas as `src/combat/formulas.rs`. The numbers under "proposed" are starting values. The fight lengths in §4.8 were simulated the same way, but nothing has been playtested, and all of it is meant to be tuned.

---

## 1. In short

The effects are already good: hit stop, shake, recoil, sparks, damage numbers, warnings on the ground. Fights still feel flat, because **they end before anything can happen, and the player has almost nothing to do in them.**

The proposal keeps Ragnarok's auto-attack as the baseline and lets good timing earn more on top:

> **chain hits → break the monster's balance → punish it while it's exposed → earn SP for the next skill**, while **dodging** what it does in return.

## 2. What works and stays

- **RO's stats and formulas:** STR, AGI, DEX, ASPD, weapon sizes, elements.
- **Click a monster and the character fights it.** Nobody has to press anything more than today.
- **The player's started swings always land.**
- **Combat feel** (`combat/juice.rs`, `combat/feedback.rs`): hit stop, flash, recoil, sparks, shake, numbers.
- **Position matters** (`combat/tactics.rs`): from behind, high ground, ambush, exposed.
- **Warned special attacks** (`mobs/ai.rs`, `mobs/tells.rs`): wind-up, strike, then exposed. This is the best mechanic in the game, and the overhaul builds on it.

## 3. What holds it back

| # | Problem | Evidence |
|---|---|---|
| 1 | **Fights are too short** | See the table below. |
| 2 | **Click once, then watch** | One `AttackOrder` swings until the target dies. The keyboard has no attack key: `Action::Attack` is only on the pad. |
| 3 | **Normal hits can't be avoided** | `resolve_swings` lands every started swing wherever the target has got to, monsters' swings included. Only the Thief has an escape move (Back Slide). |
| 4 | **Specials rarely happen in melee** | A Deviling lunges from 2.5–5.5 cells, but melee is within 1.45 (1.75 once engaged), and after hopping back it circles at 2.2. It mostly lunges only as it first comes in. |
| 5 | **Hits don't interrupt** | The flinch is only an animation. The monster's swing or wind-up carries on. |
| 6 | **Skills are too rare** | A level 20 Swordman (INT 1) has SP for 6 Bashes, then waits 64 s for each one, or 32 s sitting. |
| 7 | **Key presses get lost** | A skill pressed during the after-cast delay is refused, not remembered (`use_skills`). |
| 8 | **Hit stop is only half applied** | It holds movement and the animation, but not `Swing::until_hit`, `AttackCooldown`, dashes or the monster's timers. `juice.rs` has to jump the attacker to its hit frame to hide that. |
| 9 | **Misses feel bad** | A Novice's swing at a Deviling misses 23% of the time, and then nothing happens for a second. |
| 10 | **Magic is slow and fragile** | A level 10 bolt takes 7 s to cast. A step, or the loss of a single HP, breaks it off. |

**How long fights last today** (simulated, 40,000 fights each):

| Character | Against | Swings to kill | Killed in one swing | Time to kill the player |
|---|---|---|---|---|
| Novice level 1, knife | Drops | 1.2 | 84% | 38 s |
| Novice level 1, knife | Deviling | 2.6 | 2% | 14 s |
| Swordman level 20, sword | either | 1.05 | 95% | over 12 min |
| Thief level 20, knife | either | 1.05 | 95% | over 3 min |

The game has only these two monsters so far (levels 1 and 3), so a level 20 character has nothing of its own level to fight. New monsters are the answer to that, not more HP on these two.

## 4. The proposal

### 4.1 Attack chain

Three swings that build up, then start over:

| Swing | Damage | Break (§4.3) | Notes |
|---|---|---|---|
| 1, light | 80% | 1 | |
| 2, light | 90% | 1 | |
| 3, heavy | 150% | 3 | Pushes the target back a little; the biggest hit stop of the three |

- **Auto-attack goes through the chain by itself**, at the ASPD rhythm of today. The average is 107% of a plain swing.
- **Timing pays:** pressing attack in the short window after a hit starts the next swing at once instead of waiting out the pause.
- **Recovery can be cut short:** once the blow has landed, moving or dodging ends the rest of the swing. Today the player stands still for the whole animation, about half a second.
- **A small step in:** a swing carries the attacker up to 0.4 cells towards the target, so chains don't fall just short.
- The chain starts over after 1.5 s without a swing.
- No new sprites: the heavy swing uses the same frames, held a moment longer in the wind-up and then faster.

### 4.2 Dodge

Every class gets a quick step in the direction of movement (away from the target when standing still).

| | Starting value |
|---|---|
| Distance and time | 2.5 cells in 0.2 s |
| Safe time | 0.18 s, up to 0.28 s with AGI |
| Charges | 2, each back after 1.5 s |
| Cost | none |

- It uses the `Dash` that lunges and Back Slide already use.
- **Perfect dodge:** a blow that would have landed during the safe time gives 10% of max SP and makes the next hit a crit, with a short slow-down of the picture.
- **Monsters' normal swings can be stepped out of:** at the hit frame the swing whiffs if the target is more than 0.4 cells beyond reach. Their attacks already take 0.3–0.4 s to reach the hit frame, which is enough to see coming.
- Back Slide stays special: twice as far, and into the grass.

### 4.3 Break

Each monster has a balance bar under its HP bar. Blows wear it down, and it fills up again after 4 s without a hit.

- **Light 1, heavy 3, most skills 3.** During a monster's wind-up everything counts double, so hitting into an attack is a real choice against dodging it.
- **Broken:** its attack is cancelled and it's **Exposed**, exactly as after a special today: stars, extra damage, every blow a crit.
- **Heavy blows interrupt** a small monster's normal swing even without a break.
- A new `break_at` in the `.mob.ron`: 5 for Drops, 10 for a Deviling.

### 4.4 SP comes from fighting

| Source | SP |
|---|---|
| Light hit | 4% of max SP |
| Heavy hit | 6% |
| Perfect dodge | 10% |

- Fractions are carried over, so small SP pools gain too. For the level 20 Swordman it's a Bash every 3 to 4 swings instead of every 64 s.
- **Each skill gets its own cooldown** in place of one long shared delay. A short shared delay (0.3 s) stays. To begin with: Bash 4 s, Magnum Break 8 s, Double Strafe 3 s, Mammonite 4 s, Envenom 3 s, Back Stab 5 s.
- **Presses are remembered:** a skill, attack or dodge pressed up to 0.25 s too early goes off as soon as it can.

### 4.5 Misses and grazes

- **A player's miss becomes a graze:** half damage, no crit, no break. HIT still matters, but no swing is wasted.
- **Monsters still miss outright** by the player's FLEE, so AGI characters keep what they have.
- **Special attacks ignore FLEE:** they are avoided by moving or dodging, not by a roll.

### 4.6 Magic

- **Cast time:** 0.4 s + 0.12 s per level. A level 10 bolt takes 1.6 s instead of 7 s.
- **Walking while casting,** at 40% speed.
- **Only heavy blows and special attacks interrupt.** A normal hit adds 0.2 s to the cast.
- **Needs care:** a level 10 bolt is ten hits of full MATK. At 1.6 s that's far too strong as it is, so the power per bolt has to come down with it.

### 4.7 Monsters in groups

- **Two attack at a time.** The others circle and wait for their turn, so a group is busy but fair.
- **A special for close range:** the Deviling gets a sweep around itself (a new `SpecialKind`), so it's dangerous in melee as well.
- **Special ranges start at 0** for monsters that should use theirs up close.

### 4.8 Longer fights

| Monster | HP today | Proposed | What it's for |
|---|---|---|---|
| Drops | 10 | 55 | Falls to the third hit of a Novice's chain, in about 2.4 s |
| Deviling | 22 | 160 | About 7.5 s when its balance is broken and the opening used, about 11.7 s with auto-attack alone; it needs about 14 s to kill a level 1 Novice |

- Fewer kills a minute means EXP and drops per kill have to go up to match.
- The Deviling's lunge can hit harder (power 1.7 → 2.5) once everyone can dodge it.

### 4.9 A role for each class

To be worked out once §4.1–4.4 feel right:

| Class | Idea |
|---|---|
| Swordman | Breaks the fastest; Bash as the finisher |
| Thief | Gets behind and dodges; perfect dodges lead into Back Stab |
| Archer | Stronger at the right distance; the heavy shot pushes back |
| Mage | Elements break weak monsters fast |
| Acolyte | Heals and blesses by fighting, not only by standing back |
| Merchant | Slow, very heavy third hit |

### 4.10 Controls

| Action | Keyboard | Controller | Today |
|---|---|---|---|
| Dodge | Space | Circle (B) | Space is free outside conversations; Circle clears the target |
| Attack / next in the chain | R, or click | Cross (A) | No key on the keyboard |
| Clear the target | Esc | R2 + Circle | Moves from Circle |

L2 + Circle stays hotbar skill 6. The dodge must be off during conversations, where Space confirms.

## 5. Build order

Each step ends in a build that can be played, as in `PLAN.md` §8.

- [ ] **Step 1: foundations.**
  Hit stop on every fight timer; remembered key presses; an attack key; specials that work up close.
  *Done when:* the jump to the hit frame in `juice.rs` is no longer needed, no skill press within 0.25 s is lost, and a Deviling uses a special on a player standing next to it.
- [ ] **Step 2: the core.**
  Chain, dodge, avoidable monster swings, grazes, the new HP values.
  *Done when:* a level 1 Novice can beat a Deviling without being hit, by dodging, and auto-attack alone still wins. **Playtest here before going on:** if this isn't fun, the rest won't fix it.
- [ ] **Step 3: depth.**
  Break bar, SP from hits, cooldowns for each skill.
  *Done when:* a fight has a rhythm of building up, breaking and punishing, and skills are part of every fight.
- [ ] **Step 4: variety.**
  Magic, groups taking turns, the sweep, a role for each class, more monsters.

Steps 1–3 need no new sprites.

## 6. Where it touches the code

| Part | Files |
|---|---|
| Chain, swings, grazes | `src/combat/mod.rs` (`start_swings`, `resolve_swings`, `land_hit`), `src/combat/formulas.rs` |
| Hit stop on timers | `src/movement/mod.rs` (`HitStop`, `run_dashes`), `src/combat/mod.rs`, `src/mobs/ai.rs` |
| Dodge | `src/movement/mod.rs` (`Dash`), `src/player.rs`, `src/input.rs`, `src/orders.rs` |
| Break | `src/mobs/mod.rs` (`MobDef`), `src/mobs/ai.rs` (`expose`), `src/combat/feedback.rs` |
| SP, cooldowns, remembered presses | `src/skills/defs.rs`, `src/skills/cast.rs`, `src/skills/ui.rs` |
| Monster numbers | `assets/mobs/*.mob.ron` |
| Co-op | `src/net/protocol.rs`, `host.rs`, `guest.rs`, `vet.rs` |

**Tests to add:** a monster's swing whiffs when its target has stepped away; a dodge avoids a blow only during its safe time; the chain goes on, starts over and pays for timing; a break cancels a wind-up; hit stop doesn't change how long a fight takes in a way the player can't see; a remembered press goes off once.

## 7. Risks

- **Co-op.** The host rolls every hit, so a guest's dodge has to reach it, with some allowance for lag. Suggested: the guest's own game decides whether it dodged, and the host checks that it could have (charges, time). This changes the messages, so the protocol's `VERSION` goes up.
- **Damage that multiplies.** Back, ambush and high ground already make 2.9× together (1.6 × 1.5 × 1.2), before Back Stab's own 3.4–7.4×. Suggested: add the bonuses together instead, with a cap of about 2.5×.
- **Too busy for RO players.** Auto-attack alone has to stay good enough for normal monsters. Timing should make fights quicker and safer, not be needed.
- **Too much freezing.** Chains land more blows, so hit stop on light hits may have to be shorter than today's 35–75 ms.
- **Old expectations.** The tests and Monster Notes that count on short fights (one-hit kills, for example) need another look.

## 8. Open questions

1. Should the dodge be free, or cost a little SP?
2. Should a timed attack be only faster, or also hit harder?
3. Is a graze right for every weapon, or should bows still miss?
4. Should an old save keep its HP and SP as they are, or is a fresh balance fine at this stage?
