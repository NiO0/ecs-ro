# ECS RO: HD-2D Ragnarok-style prototype (Rust + Bevy)

The goal of this phase is to build a working foundation, not a full game. That means one flat **Test Field** level where every core loop can be exercised and debugged: **movement → targeting → attacking → looting**. It also includes a repeatable pipeline for adding **level models** and **character/mob sprites**.

---

## 1. Key decisions

| Topic | Decision | Why |
|---|---|---|
| Engine | **Bevy 0.19.x**, pinned (latest stable as of 2026-10). | Rust-native ECS. It ships the HD-2D effects we need: PBR lights, shadows, bloom, depth of field, fog, tonemapping and glTF import. |
| World | 3D world, Y-up, ground on the XZ plane. **1 world unit = 1 grid cell = 1 Blender metre.** | Keeps art, collision and gameplay on one scale. |
| Characters | **Pixel-art billboard sprites** (quads facing the camera) with 8-direction animations. | This is the core of the HD-2D look and matches RO's sprite style. |
| Movement | **8-way joystick, continuous movement**, with collision against a **walk grid** (like RO's GAT). | Gives free joystick feel while keeping RO-style cell logic for collision, AI and pathfinding. |
| Camera | Perspective with a narrow FOV and a fixed pitch. **Rotates in 45° steps** (Q/E or shoulder buttons). | With 45° steps, the 8 joystick directions always line up with the 8 grid neighbours and the 8 sprite directions. |
| Simulation vs. visuals | Gameplay state (position, stats, HP, AI) lives in components that **never touch rendering types**. Visuals read that state. | Keeps a later headless server or networking option open, and makes the logic unit-testable. |
| Data | Mobs, items, sprites and levels are **RON files under `assets/`**, loaded as Bevy assets and **hot-reloaded**. | Content can be tuned without recompiling. |
| Collision/physics | **No physics engine** at first. Use grid collision plus circle radius. | Simpler, deterministic and RO-like. Avian can be added later if needed. |

### Crates (versions checked on crates.io: all target Bevy 0.19)

| Crate | Version | Use |
|---|---|---|
| `bevy` | 0.19 | Engine |
| `leafwing-input-manager` | 0.21 | Action-based input: keyboard, gamepad and D-pad mapped to the same actions |
| `virtual_joystick` | 2.8 | *(Optional)* on-screen joystick for touch or mobile |
| `bevy_egui` | 0.40 | Debug panels (pinned to the version `bevy-inspector-egui` uses) |
| `bevy-inspector-egui` | 0.37 | Live entity/component inspector |
| `bevy_common_assets` | 0.17 | Loads RON files as typed assets |
| `pathfinding` | 4.x | A* on the walk grid |
| `serde`, `ron`, `rand` | latest | Data and random rolls |

> **Toolchain (installed in M0):** Rust 1.99 (MSVC), VS 2022 Build Tools, Git.

---

## 2. The HD-2D look: how we get it in Bevy

1. **Pixel-art sprites in a 3D diorama.** Each character is a quad with a lit `StandardMaterial` and `AlphaMode::Mask`. Masking avoids transparency-sorting bugs. Textures use nearest-neighbour sampling (`ImagePlugin::default_nearest()`).
2. **Camera-aligned billboards.** A sprite's rotation copies the camera's rotation, so the pixel art is never skewed. The pivot sits at the feet, so the sprite stands on the ground.
3. **Consistent texel density.** Environment textures and sprites both use **32 px per world unit**, which keeps the pixel grid consistent across the scene.
4. **Tilt-shift depth of field.** Bevy's `DepthOfField` sits on the camera, and its focal distance is set to the player's distance every frame. Gaussian blur is the default; Bokeh is a toggle.
5. **Light and atmosphere:**
   - a directional "sun" with tuned cascaded shadows
   - point lights such as torches and lamp posts
   - bloom
   - tonemapping (AgX or TonyMcMapface) plus `ColorGrading`
   - distance fog
   - *(later)* volumetric fog and SSAO
6. **Blob shadows.** Each character gets a soft round shadow quad, like RO. Sprite-cast shadows are optional, because a camera-aligned quad casts a stretched shadow.
7. **Live tuning.** A debug panel holds every look parameter: FOV, pitch, distance, DoF, light intensities and bloom. Final values get copied into the level's RON.

Starting camera values: vertical FOV 20–30°, pitch 35–45° down, distance 25–35 units, smooth follow.

---

## 3. Project layout

```
ecs RO/
├─ Cargo.toml
├─ .cargo/config.toml            # fast-link settings (rust-lld on Windows)
├─ PLAN.md
├─ assets/
│  ├─ data/
│  │  ├─ mobs.ron                # mob database
│  │  └─ items.ron               # item database
│  ├─ levels/test_field/
│  │  ├─ test_field.level.ron    # gameplay definition (spawns, grid, lighting)
│  │  ├─ test_field.glb          # visual model exported from Blender
│  │  └─ walkmap.png             # OPTIONAL hand-painted walkability override
│  ├─ sprites/
│  │  ├─ debug_arrow/            # generated placeholder (shows direction letters)
│  │  ├─ novice/  slime/  wolf/  dummy/
│  │  │   └─ <name>.sprite.ron + <name>.png
│  ├─ items/icons/*.png
│  ├─ fx/                        # target ring, blob shadow, hit sparks
│  └─ ui/fonts/
├─ tools/
│  └─ gen_placeholders.rs        # generates debug sprite sheets so we can work without art
├─ studio.cmd                    # starts Studio, the tools for making content (§6.3)
├─ art/                          # what content is made from: levels/*.blend, maps/, pieces/, characters/, story/
└─ src/
   ├─ main.rs                    # App setup, plugin registration
   ├─ core/       # AppState (Loading/InGame), config, system-set ordering
   ├─ data/       # MobDb, ItemDb asset types + loaders
   ├─ input/      # action map, 8-way quantization → MoveIntent
   ├─ camera/     # rig: follow, 45° rotate, zoom, DoF focus
   ├─ level/      # level loader, WalkGrid, col_ mesh baking, spawners
   ├─ sprite3d/   # .sprite.ron loader, billboard, animator, direction resolver
   ├─ movement/   # grid collision, sliding, facing, path following
   ├─ combat/     # stats, formulas.rs, targeting, auto-attack, damage, death
   ├─ ai/         # mob brain state machine
   ├─ loot/       # drop rolls, ground items, pickup, inventory
   ├─ ui/         # HUD, target frame, damage numbers, inventory window, message log
   └─ debug/      # egui panels, gizmo overlays, cheat hotkeys
```

Every folder is one Bevy `Plugin`. It starts as a single crate. If compile times grow, it splits into a workspace (`game_sim` with no rendering, `game_client`).

---

## 4. ECS sketch

### Components (gameplay)
```
Player / Mob { id }                      markers
GridAgent { radius, speed }              collision circle + cells-per-second
Facing(Dir8)                             S, SW, W, NW, N, NE, E, SE
MoveIntent(Option<Vec2>)                 from joystick (player) or AI (mob)
Action = Idle | Moving | Chasing(e) | Attacking(e) | PickingUp(e) | Dead
CurrentTarget(Option<Entity>)
Faction = Player | Monster | Neutral;   Targetable
Stats { level, str, agi, vit, int, dex, luk }
Derived { max_hp, atk, def, hit, flee, crit, aspd }    recomputed when Stats change
Health { current, max }
AttackCooldown(Timer)
MobBrain { state, home, aggro: Passive|Aggressive, timers }
Path(VecDeque<IVec2>)
Spawner { mob, count, center, radius, respawn_secs, alive }
GroundItem { item, qty, expires_at }
Inventory { stacks: Vec<ItemStack>, max_weight }
```

### Components (presentation)
```
SpriteAnimator { sheet: Handle<SpriteSheet>, anim, frame, timer }
Billboard;  BlobShadow;  TargetRing;  HpBar;  DamageNumber
```

### Messages (buffered events)
`DamageDealt { src, dst, amount, kind: Hit|Crit|Miss }` · `Died { entity, killer }` · `AnimEvent { entity, kind: AttackHit }` · `ItemPickedUp { who, item, qty }`

### System order (per frame)
```
Input ─► Intent ─► AI ─► Action state machine ─► Movement ─► Combat ─► Death ─► Loot
                                                                         │
                         Presentation (sprite dir/anim, camera, DoF, UI, FX) ◄┘
```
Gameplay runs in `FixedUpdate` (64 Hz) and presentation runs in `Update`. If movement visibly jitters on high-refresh screens, add transform interpolation.

---

## 5. System designs

### 5.1 Input and 8-way movement
- **Actions:** `Move` (dual-axis), `Attack`, `TargetNext`, `TargetPrev`, `ClearTarget`, `Loot`, `CamLeft`, `CamRight`, `Zoom`, `Inventory`, `ToggleAutoLoot`.
- **Bindings:**
  - keyboard: WASD or arrows
  - gamepad: left stick and D-pad
  - touch: optional `virtual_joystick`
- **Quantization:**
  1. If stick length is below the deadzone (0.3), there is no move.
  2. Otherwise compute `angle = atan2(y, x)` and `sector = round(angle / 45°) mod 8`. The result is one of 8 unit vectors.
  3. Keyboard combinations already produce 8 directions.
- **Camera-relative movement:** the world move direction is the input direction rotated by the camera's yaw. Because the camera snaps in 45° steps, the result always lands on a grid-aligned direction.
- **Collision:**
  - Each step, test the circle (`radius ≈ 0.35`) against blocked cells.
  - X and Z are resolved separately, so the player **slides along walls**.
  - Units don't collide with each other, as in RO.
- **Speed:** default 6 cells/s. RO's default is 150 ms per cell, about 6.7 cells/s.
- **Cancelling:** stick input cancels `Chasing`, `Attacking`, `PickingUp` and click-walks, as moving does in RO. The target stays selected.
- **Point and click (RO style):** left-clicking the ground walks there along an A* path; holding the button follows the cursor.
- **One order at a time:** attack, walk, pick up, talk and walking up to use a skill are one component (`PlayerOrder`, `orders.rs`), so a new order replaces the old one. A swing that has started still lands. Falling, respawning and changing level end everything (`drop_everything`).

### 5.2 Sprite direction resolver
- Visual direction = `quantize8(facing_angle − camera_yaw)`, in this order: `S, SW, W, NW, N, NE, E, SE`.
- Sheets can have `One` row (direction-agnostic), `Five` rows (S…N; E-side mirrored by flipping UVs) or `Eight` rows.
- The generated `debug_arrow` placeholder draws the direction letter on every frame. Correctness is checked by rotating the camera and reading the letters.

### 5.3 Walk grid (collision and navigation)
- `WalkGrid { width, height, cell_size, origin, cells: Vec<CellFlags> }`, where `CellFlags` = `WALKABLE`, plus later `SHOOTABLE` (blocks walking but not projectiles, like RO water) and a height value.
- **It is built automatically from the level model:**
  - Every glTF node whose name starts with `col_` is rasterised into blocked cells using its footprint, then hidden.
  - An optional `walkmap.png` (white = walkable, black = blocked) overrides the result.
- **A\***:
  - 8-neighbour search with costs 10 and 14
  - diagonals are allowed only when both orthogonal neighbours are free (no corner cutting)
  - mobs follow waypoints with the same continuous movement as the player

### 5.4 Targeting
**Controller:**
- The **right stick** aims an invisible **45° cone** (±22.5°, 12 cells long) from the player, relative to the camera.
  - The nearest monster touching the cone becomes the target.
  - While aiming, the target sticks as long as it stays inside the cone.
- **L1/R1** cycle back and forth through the monsters in the cone, sorted near to far and wrapping round. After the stick is released they use the last aim direction.
- **A** starts the attack sequence on the target. With no target, it picks the nearest monster in front.
- **B** clears the target.
- While aiming or cycling, a **ring around the player with an arrow** points along the cone. It fades about a second after the last input.
- **L2/R2** rotate the camera.

**Mouse and keyboard:**
- Hovering a monster shows a white ring.
- **Left-click** targets the monster and starts the attack, like RO. Hits are tested against the drawn sprite rectangle.
- **Esc** clears the target.

**Both:**
- The target is dropped when it dies or goes more than 15 cells away.
- The ring under the target is white while choosing (aiming or cycling) and turns red once the attack starts. The target frame shows its name, level and HP.
- The cone is only drawn on the F2 debug overlay.

### 5.5 Auto-attack (RO-style)
- **Starting the loop:** pressing `Attack` with a target starts a **continuous attack loop** until the target dies or the player moves.
- **Out of range:** the action becomes `Chasing`: path to the target and re-path every 0.5 s. Once in range (`range + radii`), it switches to `Attacking`.
- **Attacking:**
  1. Face the target.
  2. Play the `attack` animation.
  3. Apply damage on the animation's **hit frame** (`AnimEvent`).
  4. The next swing comes after `attack_delay`.
- **Formulas** live in a single `combat/formulas.rs`. They are loosely based on pre-renewal RO and every value is tunable:
  - `ATK = STR + (STR/10)² + DEX/5 + LUK/5 + weapon_atk`, with ±10% variance
  - `HIT = level + DEX`, `FLEE = level + AGI`, `hit% = clamp(80 + HIT − FLEE, 5, 95)`
  - `CRIT% = 1 + LUK × 0.3`. A crit always hits, ignores DEF and deals ×1.4.
  - `damage = max(1, atk × (100 − DEF)/100 − VIT/2)`
  - `ASPD = min(190, base_aspd + AGI × 0.4 + DEX × 0.1)`, `attack_delay = (200 − ASPD) / 50` seconds (ASPD 150 gives 1 hit/s; ASPD 190 gives 5 hits/s)
- **Hit reaction:**
  - the `hurt` animation plays
  - a damage number pops (white normal, yellow and larger for crits, "Miss" text)
  - an HP bar appears above the damaged unit
- **Death:**
  - **Mob:** plays `die`, fades out, emits `Died` (which triggers loot), and its spawner respawns it after the delay.
  - **Player:** respawns at the spawn point with 50% HP.

### 5.6 Mob AI (state machine)
```
Idle ──timer──► Wander (random walkable cell within home radius) ──arrived──► Idle
  │ aggressive & player within 9 cells   │ passive & got hit
  └──────────────► Chase ◄───────────────┘
                     │ in range             │ target > 14 cells from the monster, or dead
                     ▼                      ▼
                   Attack ──out of range──► Chase        Return ──► Idle
```
Debug gizmos draw each mob's path, its aggro radius and its current state above its head.

### 5.7 Loot and inventory
- **Drop tables:** each mob's drops are `(item, chance)` pairs, with chance out of 10000 as in RO (7000 = 70%).
- **On `Died`:**
  1. Roll each entry.
  2. Spawn `GroundItem`s on random free cells next to the corpse, with a small pop-arc animation.
  3. Ground items expire after 60 s.
- **Picking up (`Loot` button):**
  - picks up the nearest ground item within 1.5 cells
  - if the nearest item is further away (up to 8 cells), the player walks to it (`PickingUp`) and collects it on arrival
- **Auto-loot toggle:** drops go straight into the inventory.
- **Inventory:**
  - stacks plus a weight limit
  - the UI window is a grid of icons with counts and tooltips
- **Message log** (RO chat-box style): "You got Jellopy × 1", "Inventory is overweight", and similar.

### 5.8 Debug toolkit (this is what makes it a testing level)
| Key | Function |
|---|---|
| F1 | World inspector: edit any component live |
| F2 | Grid overlay: blocked cells, paths, ranges, aggro radii |
| F3 | Look panel: camera, DoF, lights, bloom and fog sliders |
| F4 | Spawn the selected mob at the player |
| F5 | Kill all / heal player / reset level |
| F6 | Toggle post-processing (A/B compare and performance check) |
| F7 | Freeze AI / time scale ×0.25 for inspecting animations |
| F8 | Drop-rate tester: simulate 1000 kills and print item counts |
| F (pad X) | Interact: talk to a nearby NPC, else pick up the nearest item |
| F9 / F10 | Sprite location editor: place the head / weapon on every body frame |
| F11 | Go to the next level in `assets/levels` |

The **Training Dummy** has infinite HP and shows live DPS and hits per second. It is used to verify the ASPD and damage formulas.

### 5.9 Elevation and bridges (design for M10)
RO stores one height per cell corner plus a walk type (its GAT), and has no walk-under bridges. This design starts the same way, then adds multiple floors for real bridges.

**1. Floors and heights**
- Each cell gets a **floor**: a height (the four corner heights, so ramps are smooth) and a type (walkable, blocked, water).
- The simulation stays 2D: `SimPosition` is still `(x, z)`. Height is looked up from the floor, so collision, A* and AI code barely change.
- **Where heights come from:**
  - from Blender, by casting rays straight down onto meshes named **`floor_*`** (ground, ramps, stairs, bridge decks) at each cell corner;
  - or from a `heightmap.png` (one pixel per corner, grey = height), like the walkmap.

  Only `floor_*` meshes count, so tree tops and roofs never become floors.
- **Step rule:** moving to a neighbouring cell is allowed only if the height difference is at most `max_step` (about 0.6 units; set per level). Ramps and stairs therefore work, and cliffs block, straight from the geometry with no extra collision boxes. A* uses the same rule, with a small extra cost for climbing.
- **Everything follows the floor:**
  - units, sprites and blob shadows;
  - target and aim rings, warp portals;
  - drops (landing height), NPCs, spawn points;
  - the camera's focus;
  - `col_` boxes, which block a floor only when they overlap its height span.

  Ranges and the targeting cone stay 2D, like RO.

**2. Several floors per cell (walk over and under)**
- A cell holds a short list of floors instead of one. Each entry has a height, a type and the headroom above it. Example: a stream bed at height 0 and a bridge deck at height 3 in the same cell.
- **Which floor a unit is on:** it keeps a floor index. Stepping into a neighbouring cell picks the floor in that cell within `max_step` of the current height. So you stay on the deck while crossing a bridge, and walk under it on the ground. Bridge ends join the ground the same way.
- **Pathfinding** searches `(cell, floor)` states.
- **Baking:** the downward rays collect every `floor_*` hit per cell. A surface counts as a floor only if there are about 2.5 units of headroom above it.
- **Drawing:** a deck hiding a player walking underneath fades out (M9 occluder fading).
- The data starts as "one floor per cell", so part 1 ships first and part 2 extends it without breaking levels.

### 5.10 Co-op multiplayer (M11)
The model is the one gacha games like Genshin use: everyone plays in their own world, and can open it to friends. One player **hosts**; up to seven **guests** connect straight to the host's game. No server sits in between. In networking terms it is a *listen server*: peer-to-peer from the players' point of view, with the host's game in charge.

**Who decides what**
| | Host's game | Guest's game |
|---|---|---|
| Monsters (AI, HP, death) | runs them | shows them as puppets |
| Hit rolls | rolls every hit | its swing reaching the hit frame asks the host to roll |
| Drops | rolls them; they always land on the ground in co-op | shows them; a pickup asks the host, and the first to ask gets the item |
| Level | picks it; the party moves together | a warp or NPC asks the host to take the party there |
| Own character | moves it | moves it, reports it ~20×/s, keeps its own HP |

**Messages** (`net/protocol.rs`), each a postcard frame over TCP (`net/transport.rs`):
- **Guest → host:** `Hello`, `State`, `Gear`, `Hit`, `Cast`, `Pickup`, `Travel`.
- **Host → guests:** `Welcome` (member number, level, members, then every monster and item), `Refused`, `Joined` / `Left`, `Players` and `Mobs` (~20×/s), `MobSpawned` / `MobDied` / `Gone`, `Damage`, `Cast`, `ItemDropped` / `ItemGranted`, `Notice`, `Exp`, `Gear`, `Level`.

**How it fits the ECS**
- `NetRole` (Offline / Host / Guest) is the switch. `has_authority` (offline or hosting) gates the AI, the spawners and the drop rolls. A guest's `resolve_swings` writes `SwingLanded` instead of rolling.
- Monsters and ground items get a `NetId` from the host, the same number everywhere.
- Other players' characters are `RemotePlayer` puppets with the player's look. On the host they are real targets: monsters chase and hit them, and their swings arrive as a `Swing` that lands at once, so every combat rule applies unchanged.
- A `Puppet` moves towards the last reported position, carried on along the reported velocity, and jumps when more than 3 cells off. Animations travel as an index plus a swing counter, so back-to-back attacks replay.

**What the host checks** (`net/vet.rs`, protocol version 6)
- **Position:** a report with broken numbers, or a cell nobody can stand on, leaves the character where it was.
- **Combat numbers:** guests send what they fight with (`Gear`: stats, skills, buffs, weapon, class), not the results. The host clamps stats and skill levels to what the class can reach and works out ATK, HIT, reach and the rest itself (`host_fighters`).
- **Hits and skills:** a hit must be within the weapon's reach, and a skill must be learned and within its range, plus 4 cells for lag. A guest only says it used a skill: the host times and rolls the strikes.
- **Files:** weapons and levels must be the game's own.
- **Hiding and Shadow Step** travel in `State` (`hidden`), so the host's monsters lose sight of a hidden guest.

**Connecting:** on the same network, use the host PC's address (shown in the P window). Over the internet, use a VPN like Tailscale or ZeroTier, or forward TCP port 7777 on the host's router.

**Known limits:** TCP only, so a lost packet delays the following ones. Some things are still taken on trust: a guest's HP, SP, how fast it moves or attacks, and whether its stat and skill points add up. Play with people you know. Auto-loot pauses in co-op. There is no relay or NAT punching yet.

### 5.12 Weapon types and combat stance (M13)
- **Weapons are items** with a `weapon: Some((kind, atk, sprite, row))` section (see `items/knife.item.ron`).
  - Double-click one in the bag (I) to equip it, and the equipped one (marked "E") to put it away.
  - New characters start with a Knife.
  - The Blacksmith in the Test Field hands out a Sword, a Rod and a Bow.
  - `--weapon <id>` starts a capture with one in hand.
- **Weapon kinds** (`combat::formulas::WeaponKind`, RO pre-renewal):

  | Kind | Base ASPD | vs Small / Medium / Large | Range | ATK from |
  |---|---|---|---|---|
  | Bare hands | 150 | 100 / 100 / 100% | melee | STR |
  | Dagger | 148 | 100 / 75 / 50% | melee | STR |
  | One-handed sword | 143 | 75 / 100 / 75% | melee | STR |
  | Rod | 140 | 100 / 100 / 100% | melee | STR |
  | Bow | 143 | 100 / 100 / 75% | 5 cells | DEX |

  - Monsters have a `size` in their `.mob.ron` (Drops are small, Devilings medium).
  - A bow's arrow flies to the target; the hit lands when it arrives.
  - In RO, Novices can't use bows (Archers only). It's allowed here until job changes exist.
- **Looks:**
  - Each kind has its own body attack animation (`attack`, `attack_sword`, `attack_rod`, `attack_bow`).
  - So each has its own weapon placement in the body's `.weapons.ron`. They start as copies of the dagger's; fine-tune them with F10 while holding that weapon, picking the matching animation.
  - The new sheets (swords, rods, bows) were sliced with `tools/sprite_slicer.py --drop-ink`, which drops the text labels. The inventory icons are cut from them by `tools/make_weapon_icons.py`.
- **Weapon looks:** a weapon item can carry `look: Some((body, head))`, a body and head worn while it is in hand. The character's own look (`BaseLook`) comes back when it's put away.
  - The bow uses this to make its holder an archer: the male Archer body and male heads. The bow images (male row 1 of `archer_bows`) were drawn for that body's bow-drawing attack.
  - In the archer body's sheet, the draw is `attack_bow` (6 frames, the arrow leaves on frame 4); there's also a punch, stance, sit, hurt and death.
  - The bow's placement (`archer_male_body.weapons.ron`) and the head's on leaning frames (`.heads.ron`) were seeded from the pixels: the leading fist, and the top of the torso. Fine-tune them with F10 and F9 while holding the bow.
  - The male Bow row's upright bows are drawn in two halves; `archer Bows.slice.json` merges them.
  - A female Archer sheet would only need its own body file and `look` in `items/bow.item.ron` (back to `female_heads` and bow row 0).
  - Party members holding a bow look like archers to everyone.
- **Combat stance:** fighting puts the player in "stance": engaged, swinging, hitting or being hit. It lasts 5 s (`STANCE_SECS`) after the last of those, then the rest pose relaxes to idle. Party members' stances show through their animation reports.
- **Co-op:**
  - Guests send their stats, skills and weapon (`ToHost::Gear`), so the host rolls their hits with the right weapon and reach (§5.10).
  - The host shares everyone's weapon (`ToGuest::Gear`), so each player sees the others' weapons.

### 5.11 Levels, stats, EXP and Novice skills (M12)
Everything follows RO pre-renewal.

- **EXP:**
  - A monster's `.mob.ron` gives `exp: (base, job)`.
  - Each attacker gets EXP in proportion to the damage they did. With several attackers, each share gets +10% per extra attacker (up to +50%), and anyone who did damage gets at least 1.
  - In co-op the host splits it and sends each guest their share (`ToGuest::Exp`).
- **Levels (`progression/tables.rs`):**
  - RO's base table runs up to level 99; the Novice job table runs up to job level 10.
  - One kill gives at most one level of each kind; the excess stops one point short of the next level.
  - A base level restores HP and SP and gives `floor((level−1)/5)+3` status points. A job level gives one skill point.
  - A level-up shows golden rings, a light flash and a "Level Up!" banner. Party members see each other's level-ups.
- **Stats:**
  - New characters start with 48 status points.
  - Raising a stat now at `x` costs `floor((x−1)/10)+2` points, up to 99. Spend them in the status window (C).
  - The base level is `Stats::level`, so every combat formula already used it.
  - **SP:** `(10 + level)·(1 + INT/100)`. It regenerates every 8 s by 1 + MaxSP/100 + INT/6.
- **Skills (`skills/`):**
  - **Basic Skill** (9 levels, skill points): level 3 lets you sit (Insert / X / pad L3), which doubles HP and SP regeneration. Moving, attacking, looting or talking stands you up.
  - **First Aid** (taught by the Healer, 3 SP): heals 5 HP (green number).
  - **Play Dead** (taught by the Guide, 5 SP): lie still. Monsters drop the chase and can't hit you, and you can't move. Use it again to get up. In co-op it counts as "dead" for the host's monsters.
  - Quest skills come from a new dialogue effect, `Learn("skill_id")`, which `--validate` checks.
- **UI (`ui_style.rs` look):**
  - Info box (top left): name, job, HP, SP, base and job level with EXP %.
  - Status window (C): stats with [+] and cost, ATK / DEF / HIT / FLEE / CRIT / ASPD, status points.
  - Skill window (K): levels, how to learn each skill, [+] and Use.
  - Hotbar (bottom right, keys 1–9 or click): learned active skills fill it automatically.

### 5.13 First classes and their skills (M15)
RO pre-renewal's six first classes, simplified where the game lacks a system (no elements, no zeny, no carts).

- **Classes (`progression/tables.rs`, `Job`):**
  - Each class has RO's HP growth (`HP_JOB_A`: Swordman 0.7 … Mage 0.3), SP per level (Mage 6, Acolyte 5, others 2), the first-class job table up to job level 50, and the weapons it may hold (`Job::can_use`; Novices may try anything).
  - **Max HP** `= (35 + 5·L + Σ_{2..L} round(factor·level))·(1 + VIT/100)`; **max SP** `= (10 + sp_per_level·L)·(1 + INT/100)`; **MATK** `= INT + (INT/7)²` to `INT + (INT/5)²`, plus a rod's ATK.
  - **Changing class:** a Novice at job level 10 with Basic Skill 9 talks to the **Job Master** (Training Area, just west of the spawn; dialogue effect `ChangeJob("mage", "not_ready")`). Job level goes back to 1; a weapon the class can't hold is put away.
  - **Class trial:** the Job Master also lends any class at job level 40, with 39 skill points and its weapon (`TryJob`). Switching again forgets the last class's skills. It is there for testing.
  - **Looks:** Mages and Swordmen wear their own body sheets (`mage_female_body`, `swordman_female_body`); the others keep the Novice's until they have sprites. A bow's archer look still wins. Party members see each other's class (`Gear` carries `job`).
- **Skills (`skills/defs.rs`):** 27 in all; each class has 4–5.
  - Swordman: Sword Mastery, Increase HP Recovery, Bash, Magnum Break (needs Bash 5).
  - Mage: Increase SP Recovery, Fire Bolt, Cold Bolt, Lightning Bolt, Napalm Beat.
  - Archer: Owl's Eye, Vulture's Eye (needs Owl's Eye 3), Double Strafe, Arrow Shower (needs Double Strafe 5).
  - Acolyte: Heal, Divine Protection, Blessing (needs Divine Protection 5), Increase AGI (needs Heal 3).
  - Merchant: Enlarge Weight Limit, Mammonite, Loud Exclamation.
  - Thief: Double Attack, Improve Dodge, Steal, Envenom.
  - Each skill's SP, cast time, after-cast delay, range, area, power and hit count by level are methods on `SkillId`, so the window, the tooltip and the engine read the same numbers.
- **Using a skill (`skills/cast.rs`):**
  1. Checks: learned, active, SP, the after-cast delay, a bow for the Archer's. The target is the current one, else the nearest monster ahead, else the nearest in range. Out of range, the character walks up first.
  2. **Casting:** the cast time counts down with a magic circle underfoot, a bar over the head, and the "cast" pose if the body sheet has one. Moving, a new order or any HP lost breaks it off.
  3. **Going off:** SP is spent and the after-cast delay starts. Self skills act at once: heals, buffs, Play Dead. A blow or a spell becomes one strike per hit, timed to its effect (an arrow's flight, each bolt falling). A blow used mid-fight goes back to attacking.
  4. **Rolling (on the authority):** magic always hits for MATK × power. A blow rolls to hit with ATK × power and never crits; Bash gets +5 HIT per level, Envenom adds 15 per level. Area skills hit every monster in the blast. Steal has a 10% + 6%/level chance at one of the monster's drops, once per monster.
  - **Buffs (`skills/buffs.rs`):** Blessing, Increase AGI (also 25% faster walking) and Loud Exclamation raise stats for a while. Passives change the fight numbers each step: Sword Mastery, Vulture's Eye, Improve Dodge, Divine Protection, Double Attack (dagger swings may strike twice), Owl's Eye. Enlarge Weight Limit raises the carry limit; Increase HP / SP Recovery add to each regeneration tick.
  - **Co-op:** a guest says which skill it used (`Cast`) and the host times and rolls the strikes; everyone sees everyone's skills go off, and stolen items reach the guest's bag.
- **UI and feel:**
  - **Skill window (K):** the Novice's skills and the class's, each with its icon, level, cost now and what raising it needs ("Needs Bash 5."); [+] and Use. It is rebuilt when the class changes.
  - **Hotbar:** icons. Drag a skill from the window onto a slot, between slots to swap, off the bar (or right-click) to clear. A slot darkens while the delay runs and greys out without the SP.
  - **Tooltips** over any skill or buff icon: SP, cast time, delay, area and the description. **Buff bar** beside the info box with the time left. **Status window:** "+N" in green for what buffs and passives add, and MATK.
  - **Effects (`skills/fx.rs`):** falling fire bolts and icicles, lightning columns, blasts, rising rings for heals and buffs, and the skill's name shouted over the caster ("Bash!!"). **Sounds:** casting, each bolt, Bash, Magnum Break, buffs, Steal, and a refusal (`tools/make_audio.py`, made after the old sounds so those stay the same). **Icons:** `tools/make_skill_icons.py`.
- **Dev flags:** `--job mage`, `--job-level 30`, `--base-level 40`, `--stats 1,1,1,40,30,1` (STR, AGI, VIT, INT, DEX, LUK), `--learn all` (or `--learn fire_bolt:10,heal`).

### 5.14 The DualSense (M16)
The pad's buttons and sticks come through Bevy's gamepad input (gilrs sees it as "PS5 Controller"). Everything else the controller can do, the game drives itself (`dualsense/`), on two background threads that find it again after it's unplugged.

- **Controls (`input.rs`):**
  - Left stick moves, right stick aims, L1/R1 cycle targets.
  - Cross attacks, Circle clears, Square talks and loots, Triangle opens the bag.
  - The D-pad turns the camera (left / right) and zooms it (up / down); in a conversation it picks a reply.
  - **Cross hotbar:** hold L2 and press the D-pad (up, right, down, left) for skills 1–4, or the face buttons (Triangle, Circle, Cross, Square) for 5–8; R2 + Triangle is 9. The longer chord wins, so L2 + Cross doesn't also attack.
  - Options opens the skills, Create the status; L3 sits, R3 toggles auto-loot.
  - **Prompts:** the game knows a Sony pad from its vendor id (`PadStyle`) and whether the pad or the keyboard was used last (`LastInput`). The help line, the dialogue hints and the hotbar name the right buttons; with the pad in hand, each hotbar slot shows its button pair as glyphs (`tools/make_pad_glyphs.py`) and lights up while L2 is held.
- **Ground and surroundings (`level/ground.rs`):** baked with the level from its surfaces' material names.
  - Each cell's ground is the highest near-flat surface just above its floor: grass, dirt, stone, wood, cloth (rugs and mats) or water.
  - Also per cell: how thick the tall grass is (`sway_grass_*` blades) and how much tree crown is overhead (leaf and pine materials, `*crown*` nodes).
  - Where the water and the fires are.
  - The Test Field builds its map from its ground patches and trees.
- **HD haptics (USB):** the controller's audio device has four channels; the last two drive the actuators, so effects are low-frequency waveforms (`dualsense/haptics.rs`, made in code at 48 kHz).
  - **Footsteps:** one every 2 cells walked, on alternating sides, in the ground's own feel: soft grass, dull dirt, a sharp click on stone, a hollow knock on wood, barely anything on a rug.
  - **Tall grass:** a rustling texture under the palms while wading, as strong as the grass is thick and the walk is fast.
  - **New target:** a faint 12 ms tick, louder on the side of the screen the target is on.
  - **Combat:** a thud when hit (heavier for bigger blows), a tap when landing a blow (two for a crit), a buzz as a skill goes off, a swell on a level up.
- **Speaker (USB):** the first two channels, with sounds from `tools/make_audio.py controller`.
  - A stream nearby, louder as you get close.
  - A fire's crackle: the inn's hearth and candles.
  - Birdsong every few seconds outdoors, louder under trees.
  - A gust of wind now and then, quieter under trees.
  - Leaves overhead under the canopy.
  - Tall grass swishing past.
- **Lightbar and LEDs:** the lightbar shows HP (green, yellow at half, red, pulsing under a quarter, dim when fallen) and glows gold on a level up. The middle player LED is lit. Closing the game hands back a calm blue.
- **Bluetooth:** no audio device, so the haptics fall back to the classic rumble (light motor for short effects, heavy for long ones).
- **Settings:** F3 → Controller has the connection status, Haptics and Speaker volumes, and the lightbar switch. `--mute` silences the speaker; `--pad-prompts` shows the pad's prompts in scripted captures.

### 5.15 Saving
The game keeps the player's character and settings in text files (RON), in `%APPDATA%\ecs_ro` on Windows (`save/`):

- **`characters/<name>.ron`:** name, hairstyle, level and stats, class, job level, EXP and points, HP and SP, skills, hotbar, bag, weapon, auto-loot, Monster Notes, and the level and cell the character stood on. Buffs, monsters and items on the ground aren't saved.
- **`settings.ron`:** volumes, controller, graphics quality, frame limit and vsync, and the co-op port and address last typed. It holds only what the player changed, so a better default in a later version still reaches everyone else. The rest of the look (bloom, light, fog) belongs to the game and isn't saved.
- **When:** every 10 seconds if something changed, on a level-up, and when the game closes. Writing happens on its own thread.
- **Files that last:**
  - Items and skills are stored by file and key, so adding or reordering them changes nothing. Fields a file lacks take a new character's values. `VERSION` goes up only when an existing field changes its meaning.
  - A file is written beside the old one and then takes its place. A good file is copied to `<name>.backup.ron` when it's read.
  - A damaged file is renamed (`<name>.damaged-<time>.ron`) and the backup used. A file from a newer version, or with a class this one lacks, is left alone and the player is told that nothing will be saved.
  - Items and skills this version doesn't have stay in the file.
- **Falling:** closing the game while down brings the character back at the level's spawn point with half its HP.
- **Co-op:** a guest's character is saved on the guest's own PC as usual, but its place stays the last one in its own world.
- **Flags:** `--character <name>` plays another character (a new name makes a new one), `--save-dir <folder>` keeps the files elsewhere, `--no-save` starts fresh and writes nothing. One character can be open in one copy of the game at a time: a second copy says so and doesn't save.
- **Test runs:** `--screenshot` and the character flags (`--job`, `--stats`, ...) neither read nor write saves unless a `--save-dir` is given, so they always start the same and never touch the player's character.
- **Class trial:** the Job Master's trial now lasts like everything else, so his text warns that it replaces the class you have.

### 5.16 Story: cast, quests and conditions
`src/story/` reads who is in the story (`assets/story/<id>.cast.ron`) and its quests (`<id>.quest.ron`). Dialogues can ask for conditions (`when`) and change the story with effects. The formats and their exact rules are in `tools/studio/DESIGN.md` §5.

- **Journal:** the player's flags and quest steps, saved with the character. The quest log is on **J**; notices tell of a new step.
- **Quests move on by themselves** for defeating, gathering and reaching; talking moves them on from a dialogue. They can't be repeated.
- **Co-op:** everyone has a journal of their own. A kill counts for whoever hurt the monster.
- **To look at a conversation:** `--talk Guide`, `--quest "<id>:<step>"`, `--flags "a,b"`. Such runs are never saved.

### 5.17 What each class wears
`assets/looks.ron` names a body sheet and a head sheet for every class (`src/looks.rs`), so a new body needs no code. `head: None` is for bodies drawn with their own head. A weapon's own look (the bow's archer) still wins.

---

## 6. Content pipeline

### 6.1 Adding a level
A level is a folder `assets/levels/<name>/` with a `<name>.level.ron` and, usually, a `<name>.glb` from Blender. No code changes are needed: walk into a warp that points at it, press **F11** to cycle through every level, or start with `cargo dev -- --level levels/<name>/<name>.level.ron` (add `--at x,z` to start on a given cell).

**Blender is the level editor** (`tools/blender/ro_level_tools`, the *RO Level Tools* add-on, Blender 4.2+; installed by linking that folder into Blender's `extensions/user_default/`, so it updates with the repo). Its tab is in the 3D view's sidebar (**N > RO Level**):
- **Open Level** brings an existing level into a new scene: its `.glb` as the scenery, its `.level.ron` as markers (comments included). **New Level** starts one with a grass floor and a player spawn. Keep one level per `.blend`, saved as `art/levels/<id>.blend` (**Save to art/levels**); levels opened into the same file get `.001` name suffixes (harmless).
- **Place** puts markers on the cell under the 3D cursor: the player spawn, monster spawners and NPCs (shown as their sprites, facing their way, heads and hair included), warps, lamps (point lights: watts × 683 = lumens) and interiors (wire boxes: footprint = the room's cells, height = how high it's lit; **Cut Away Selected** adds the walls and roof that fade inside). The overlay draws the walk grid's edge, each spawner's area, warp and NPC cells, facings and lamp ranges, with labels.
- **Selected** edits the active marker's settings (with drop-downs of the monsters, sprites, dialogues, levels and music in `assets/`), or says what the game reads a mesh as (floor, collision, tall grass, ground type, sway, cut-away) with buttons to mark it **Floor** / **Collision**, and **Grass Sway** (a `sway_` material and the Sway UV map: each vertex's height above its blade's base). **Tools > Pixel-Sharp Textures** sets every image to Closest.
- **Export Level** writes `assets/levels/<id>/<id>.glb` (renderable objects only: markers are hidden from rendering) and `<id>.level.ron` (only what changed). Saving the `.blend` exports too. **Play** exports and runs `cargo run --features dev -- --level … --at <3D cursor cell>`; while the game runs, every export rebuilds the level in place. **Check Level** runs `--validate`.
- Tests: `py tools/blender/tests/test_pure.py` (the RON reader/writer and sprite pictures, no Blender) and `blender --background --factory-startup --python tools/blender/tests/blender_e2e.py` (opens the three levels, exports them again and compares, builds a new level). `tools/blender/tests/ui_check.py` screenshots the panels and overlay in a real window.

**Blender conventions**
1. **Scale and axes.** 1 m = 1 cell. Model with Z up as usual; the glTF exporter (+Y Up) turns Blender's +Y (north in the top view) into the game's north (−Z). Cell (x, z) covers [x, x+1) × [z, z+1), so put walls on whole metres.
2. **Textures.** 32 px per metre. Set image interpolation to **Closest** so the export uses nearest filtering (pixel art must not blur).
3. **Floors.** Name walkable surfaces `floor_<anything>`: the ground, ramps, stairs, plateaus, walkway decks. Each cell corner takes the height of the highest floor above it, so these meshes are what units stand on. Neighbouring cells within the level's `max_step` (default 0.6) connect, like ramps and stairs. Bigger height differences are cliffs and block, with no collision needed. Don't name tree tops or roofs `floor_`.
4. **Collision.** Add simple boxes named `col_<anything>` where the player must not walk; any rotation and scale work, and parenting is followed. A cell is blocked when its centre lies inside a box seen from above *and* the box reaches into the space just above that cell's floor. So a pond collider at ground level doesn't block a walkway passing over it. Colliders are hidden in game, so visual meshes can be any shape. Or paint a `walkmap.png` instead (one pixel per cell, top-left = the grid's north-west cell, dark = blocked); it replaces the `col_` boxes.
5. **Export** as **glTF Binary (.glb)** next to the level file. Lights in the scene come along; extra lamps can go in the RON.
6. **Buildings you can walk into** (Octopath-style; see `interiors` below):
   - **Walls:** stand them on the ring of cells around the room's floor, blocked with `col_` boxes. Leave a door cell open.
   - **Cut-away names:** give the roof and the walls between the camera and the room a shared name prefix, such as `inn_roof*` and `inn_front*` when the camera looks north. They fade away while the player is inside.
   - **One viewpoint:** the camera indoors never turns, so model the room for that one view. The cut-away walls' insides and the backs of furniture are never seen.
   - **Light sources** (fire, candle flames, windows) look best with an unlit material (`KHR_materials_unlit`). Put the real lights in the RON's `lamps`, including a soft fill near the cut-away side, so faces turned to the camera aren't black.

**`<name>.level.ron`** (see `levels/meadow/meadow.level.ron`):
```ron
(
    name: "Meadow",
    source: Gltf("meadow.glb"),            // the scenery, exported from Blender
    grid: (min: (-36, -24), size: (72, 48)),
    max_step: 0.6,                          // highest walkable step between neighbouring cells
    walkmap: None,                          // or Some("walkmap.png")
    player_spawn: (-30, 2),
    spawners: [
        (mob: "drops", count: 5, center: (-14, 9), radius: 7, respawn_secs: 6.0),   // assets/mobs/drops.mob.ron
    ],
    warps: [
        (cell: (-33, 2), to: "levels/test_field/test_field.level.ron", spawn: (26, 3)),
    ],
    lamps: [
        (position: (-32.6, 4.25, 5.4), color: (1.0, 0.8, 0.55), intensity: 60000.0, range: 12.0, shadows: false),
    ],
    npcs: [
        // role (optional): a bubble over the head saying what they do: Talk, Shop, Heal, Inn, Warp, Smith,
        // Quest, Guard, Weapons.
        // guard (optional): posted here, fighting monsters within `watch` cells of the post and giving up
        // `leash` cells out (defaults: watch 7, leash 12, atk (30, 45), attack_delay 1.2, speed 5).
        // (name: "Guard", sprite: "sprites/guard.sprite.ron", cell: (-2, 65), facing: S, dialogue: "guard",
        //  role: Some(Guard), guard: Some((watch: 7.0, leash: 12.0))),
        (name: "Ranger", sprite: "sprites/gm_female_body.sprite.ron", head: Some("sprites/female_heads.sprite.ron"),
         hair: 5, cell: (-26, -3), facing: SE, dialogue: "ranger", role: Some(Talk)),
    ],
    interiors: [                            // buildings you can walk into (see levels/training_area)
        (
            name: "Wayside Inn",
            area: (min: (-11, 24), size: (7, 5)),   // the room's floor cells
            cutaway: ["inn_roof", "inn_front"],     // glb name prefixes that fade away indoors
            camera: (yaw: 0.0, pitch: 38.0, view_height: 8.5, follow: 0.2),  // the fixed view (degrees)
            height: 3.2,                            // how high the lit room reaches
            sun: 0.12, ambient: 0.6,                // daylight indoors, as a share of outdoors
        ),
    ],
)
```
`--validate` checks that each interior's area is inside the grid, and that every `cutaway` prefix names something in the glb.
Saving the `.level.ron`, its walkmap or its `.glb` rebuilds the level in place (`cargo dev`); a change that lands mid-rebuild (the add-on writes the `.glb`, then the `.level.ron`) gets a rebuild of its own, and the curved-world material and mesh copies are made again for reloaded assets. The sun, ambient light, fog and post-processing come from the F3 look settings.

**Where the game looks for `assets/`** (`asset_folder.rs`): in `BEVY_ASSET_ROOT` if it's set, in the project when Cargo starts it, else beside the program or in the nearest folder above it. So `target/release/ecs_ro.exe` can be started by itself. To run the game away from the project, put `assets/` next to the `.exe`; without it only the interface shows.

**Checking content.** `cargo dev -- --validate` checks every sprite, monster, item and level file under `assets/`: it must parse, and every file it refers to must exist. Examples: a missing image or frame, a `hit_frame` past the end, an unknown drop item, a spawner outside the grid, a walkmap of the wrong size, a warp to a missing level. `cargo test` runs the same check.

**The three levels are built by scripts in Blender** (`tools/levels`):
```
blender --background --factory-startup --python tools/levels/build.py -- [test_field|meadow|training_area ...]
```
- **What it does:** paints the shared textures (`art/textures/*.png`), models the level from its script (`tools/levels/<id>.py`), checks that every warp, NPC and monster ground can be reached, saves `art/levels/<id>.blend` and exports `<id>.glb`. The `.level.ron` is only read. A level takes 30-60 seconds; with no level named it builds all three.
- **One pixel size everywhere:** every texture has 32 px per unit, like the characters, and every face is mapped by its size in the world, so nothing is stretched or shrunk. The colours come from shared ramps (`paint.py`), and vertex colours add soft shading at the foot of things.
- **The parts:** `textures.py` paints, `kit.py` models (houses, walls, towers, trees, stalls, bridges, the inn...), `ground.py` shapes and paints the ground as one picture per level (`art/textures/<id>_ground.png`), and `level.py` puts it together: `place`, `tree`, `grove`, `woods`, `lake`, `bridge`.
- **Editing by hand:** open `art/levels/<id>.blend` and use the add-on. From then on the `.blend` is the source: don't build that level with the script again, it would replace both files.
- **Tall things stand north of open ground:** the camera looks north, so `grove` never puts a tree where its crown would hang between the camera and a road.

**What the game reads from names** (all optional, besides `floor_` and `col_`):

| Name | Meaning |
|---|---|
| object `floor_*` | walkable ground; never fades |
| object `cliff*`, `water*` | the land's rock and water; never fades either |
| object `col_*` | blocks the cells under it; hidden |
| material `sway_*` | waves in the wind; casts no shadow |
| material `*_cut` | has see-through parts and is seen from both sides (leaf cards, banners) |
| material `leaf_*`, `pine*` | lit as one soft mass: no shadow from its own crown, only from things 5 units or more towards the sun. Its volume comes from the mesh: normals rounded over each clump and the whole crown, and shade colours darker below and between clumps (`kit.crown`) |
| material `water*` | the surface of water, drawn by `water.rs` whatever its texture: see-through over its bed, so model the bed under it (it looks deep from about 1.5 units). The second UV map says how the current runs (x, z in units per second), and vertex colours without red say where it foams. Without them it is a calm pool |
| material `waterfall*` | falling water; runs down. The texture is 128 px tall |
| material `grass_tall` in its name | tall grass to hide in |

An object made of several materials fades as one when it hides the player.

(`tools/make_meadow_level.py` and `tools/make_training_area_level.py` wrote the first versions of those two levels. They're superseded and refuse to run, since they'd overwrite the new `.glb`.)

### 6.2a Ripped RO sheets (what the project uses now)
1. Put the PNG in `assets/sprites/`. Frames can be packed irregularly on a transparent background.
2. Run `python tools/sprite_slicer.py assets/sprites/<sheet>.png`. It writes:
   - `<sheet>.frames.ron`: every frame's rectangle and horizontal centre of mass
   - `<sheet>.preview.png`: every frame boxed and labelled `row.col`, with a pixel ruler

   Long straight lines (boxes drawn on the sheet) are ignored. If frames come out wrong, add `<sheet>.slice.json` and re-run:
   - `"ignore"` rectangles drop labels, credits and logos
   - `"merge"` rectangles join scattered pieces (gibs, effects) into one frame

   See the Drops sheet's `.slice.json`.
3. Write `<name>.sprite.ron` that maps animations to strips `(row, first_col, count)` per view:
   - `Five` = S, SW, W, NW, N
   - `Two` = front diagonal, back diagonal
   - `One` or `Eight` also work
   - the east side is mirrored automatically

   See `gm_female_body.sprite.ron` and `female_heads.sprite.ron`.
4. **Bodies** use `pivot: Feet` and a `head_anchor`. **Heads** use `pivot: FromTop(px)`, and a head layer's `row_offset` picks the hairstyle. **Weapons** use `pivot: Center` (see `thief_daggers.sprite.ron`); which weapon image shows on which body frame, and where, is keyed in `<body>.weapons.ron` with the F10 weapon editor.

### 6.2 Adding a character or mob sprite
1. **Draw a sheet.** All frames share one size, such as 64×64.
   - **Rows:** each animation takes one row per direction, in the order `S, SW, W, NW, N` (5 rows; the east side is mirrored automatically) or all 8.
   - **Columns:** the animation's frames.
2. **Write `<name>.sprite.ron`** next to the PNG:
   ```ron
   (
     image: "slime.png",
     frame_size: (64, 64),
     pixels_per_unit: 32,          // 64 px tall → 2 cells tall
     pivot: (32, 60),              // feet position inside the frame (px)
     directions: Five,             // One | Five | Eight
     shadow_radius: 0.4,
     animations: {
       "idle":   (row: 0,  frames: 4, fps: 6,  looping: true),
       "walk":   (row: 5,  frames: 6, fps: 10, looping: true),
       "attack": (row: 10, frames: 5, fps: 12, looping: false, hit_frame: 3),
       "hurt":   (row: 15, frames: 2, fps: 8,  looping: false),
       "die":    (row: 20, frames: 4, fps: 8,  looping: false),
     },
   )
   ```
3. **Reference it** from a mob entry in `assets/data/mobs.ron`:
   ```ron
   {
     "slime": (
       name: "Slime", sprite: "sprites/slime/slime.sprite.ron",
       level: 1, hp: 50, atk: (7, 10), def: 0, aspd: 140, move_speed: 2.5,
       stats: (str: 1, agi: 1, vit: 1, int: 0, dex: 6, luk: 30),
       attack_range: 1.0, aggro: Passive, exp: (base: 2, job: 1),
       drops: [ (item: "jellopy", chance: 7000), (item: "apple", chance: 1500) ],
     ),
   }
   ```
4. **Validation.** A sprite validator logs warnings for:
   - a frame count larger than the sheet
   - a missing animation (each animation falls back to `idle`)
   - a `hit_frame` past the last frame

*Later:* import Aseprite files directly using tags such as `walk_S`. Add **layered characters** like RO's body + head + headgear + weapon as stacked billboards that share one animator.

> **About assets:** RO's original sprites, maps and data belong to Gravity. They're fine for private experiments, but anything you distribute needs original or licensed art. The plan works fully with generated placeholders and your own or CC0 art (Kenney, OpenGameArt).

### 6.3 Studio: maps, story and characters without code
`studio.cmd` opens three tools in the browser: the **Map Builder**, the **Story** editor and the **Character Creator**. It needs Node 20 and nothing else, and listens on this computer only. How to use it: `tools/studio/README.md`; how it's built: `tools/studio/DESIGN.md`.

- **Two ways to a level.** A map made in the Map Builder is kept in `art/maps/<id>.map.json` and built into `assets/levels/<id>/` whenever it's saved. The levels made in Blender (§6.1) stay as they are: Studio can change who and what stands in them, not their ground, and never builds over them.
- **Its pieces** are the same models the Blender levels use, exported from `tools/levels/kit.py` by `tools/levels/export_kit.py`. After a change in `kit.py`, run that script again.
- **Own pieces:** every Blender file in `art/pieces/` becomes a piece by itself. A map can also be opened in Blender, as a copy.
- **Raised paths, ramps, built edges and waterfalls** lie over the map's ground and never change it (`tools/studio/lib/map/RAISED.md`). The Blender levels' `ground.py` has the new ramps too, but those levels show them only after they are built again.
- **One size for people:** `SPRITE_SCALE` stands in `src/sprite3d/mod.rs`, `tools/studio/lib/sprite.js` and `tools/blender/ro_level_tools/catalog.py`. Change all three; `scale.test.mjs` compares them.
- **Tests:** `node --test "tools/studio/tests/**/*.test.mjs"`.

---

## 7. The Test Field (64 × 64, a walled little town)

```
 ┌───────────────────── cliffs and woods ─────────────────────┐
 │  DEVILING DEN (aggressive ×2)              SLIME MEADOW    │
 │   aggro / chase / player death             (passive ×6)    │
 │                        TOWN HALL            target / loot  │
 │        SMITHY                      HEALER'S                │
 │                        fountain     HOUSE        SHOP      │
 │  PRACTICE YARD         ✦ SPAWN                             │
 │  crates, pillars,   round square,   stalls     EAST GATE → │ Meadow
 │  1-cell corridor,   lamps, NPCs                            │
 │  ruined walls                       vegetable garden       │
 │  straw dummies            │         pond, well, cottage    │
 │  ORCHARD                  │                                │
 └────────────────────── SOUTH GATE ──────────────────────────┘
                       Training Area
```
It started as a flat 48 × 48 field built in code. Since 2026-12-24 it's a Blender level like the others (`tools/levels/test_field.py`), with the same zones to test each system.

---

## 8. Milestones

Each milestone ends in a runnable build and has a clear "done when" check.

**Status (2026-10-07):** M0 ✅ M1 ✅ M2 ✅ M3 ✅ M4 ✅ M5 ✅ M6 ✅ M7 ✅ M8 ✅ M9 ✅ M10 ✅ (raised floors; walk-under bridges deferred) M11 ✅ (co-op, tested with two copies on one PC) M12 ✅ (levels, stats, EXP, Novice skills) M13 ✅ (weapon types, combat stance) + Training Area level + frame pacing + interiors (keyboard and mouse verified; gamepad and D-pad are mapped but untested without a controller).
- **The three levels, rebuilt (2026-12-24, `tools/levels`, §6.1):** new scenery and textures in the spirit of the classic Ragnarok Online maps, all original.
  - **Test Field:** a walled town: a round cobbled square with a fountain, a town hall, a smithy, a healer's house, a shop and a cottage, market stalls, a garden, a pond, an orchard, a practice yard among ruins.
  - **Meadow:** nearly four times as big (72 × 48). A road over a stream, a pond under a waterfall, a raised walkway from a hill to Sandra's plateau, the Ranger's camp, ruins with the Deviling.
  - **Training Area:** the same layout. A river ravine with the sloping bridge, a castle gatehouse, statues along the castle road, a terrace with an old tower, a camp, an archery range, the weapon yard with a forge, and the Wayside Inn rebuilt inside and out.
  - **Textures:** about 75, all 32 px per unit like the characters. They replace every texture the old levels had.
  - **The game:** water moves, buildings fade as one when they hide the player, cliffs and ground never fade, and the default light comes from behind the camera's left shoulder with brighter shade. Names of people beyond the view are hidden. The code that built the first Test Field is gone (`level/test_field.rs`, `level/geometry.rs`).
  - **Off-screen scenery is skipped:** Bevy can't tell what's off screen on the bent world, so every mesh of a level used to be drawn every frame. `world_curve::skip_unseen` checks where things are drawn: at the Training Area's south gate 1443 of 2153 meshes are kept, at the castle 510.
  - **Frame times** (dev build, no vsync, 1600 × 900, Ryzen 7 5700X and RX 6700 XT; the old levels in the same build in brackets): Training Area south gate 15.7 ms (12.3), castle 12.2 ms (10.7), Meadow 11.2 ms (11.5), Test Field 13.7 ms. The processor is the limit, not the graphics card. At the south gate the slowest 1% of frames take 18 ms, so a frame can be missed at 60 Hz. What has sunk behind the horizon is still drawn there: skipping it is the next thing to try.
- **Blender level editor (2026-10-18, `tools/blender/ro_level_tools`, §6.1):** a Blender add-on places the gameplay on the scenery (spawners, NPCs as their sprites, warps, lamps, interiors, the player spawn) and exports the `.glb` and `.level.ron`; Play starts the game at the 3D cursor (`--at x,z`) and a running game rebuilds the level on every export. Round-trip tested on all three levels (same walk-grid bake, same look, comments kept). Hot reload fixed for reloaded `.glb`s (stale curved-material and mesh copies).
- **Combat feel (2026-10-17, `combat/juice.rs`):**
  - **Swings always land:** a swing that has started now resolves as a hit or a miss at its hit frame, wherever the target has got to (as in RO). Before, a target that stepped out of reach just shrugged it off with nothing shown. Covered by a test.
  - **Hit stop:** attacker and target freeze on impact, the target trembling.
    - Plain blows 35–75 ms (shorter for fast attackers), skills 90 ms, crits 120 ms, killing blows 150 ms.
    - Blows the player takes, and blows between others, are lighter.
    - The attacker is held on its strike frame.
  - **Flash and recoil:** the target flashes white (the player red), is knocked back and squashes, then settles. The attacker leans into the blow. A miss makes the target sway aside.
  - **Sparks:** glowing embers and a flash burst from the point of impact; golden and bigger on crits and kills.
  - **Camera:** trauma-based screen shake on blows the player lands or takes (more for crits, kills and big hits), and a quick zoom punch on crits.
  - **Numbers, bars, sound:**
    - Damage numbers burst out big and snap to size; crits shudder.
    - HP bars keep a pale trail of the HP just lost, which drains after a moment.
    - Every hit has a low impact thump under the weapon sound, heavier on crits and kills.
  - F3 → Combat feel scales the hit stop, shake and recoil and switches the flash and sparks.
- **DualSense, M16 (2026-10-17, §5.14, `dualsense/`, `level/ground.rs`):**
  - **Verified on the real controller (USB):**
    - The game finds it over HID and opens its 4-channel audio device (speaker and HD haptics). Bevy sees it as "PS5 Controller", so the prompts switch to PlayStation names.
    - Scripted walks log footsteps that follow the ground (the stone plaza, grass, dirt paths, a mat) and the grass texture rising and falling while wading.
    - Target ticks are panned to the target's side; the stream fades in near the river; birds sing.
    - Ground map of the Training Area: 8,982 grass, 898 dirt, 740 water, 239 wood, 17 cloth and 4 stone cells; 1,054 grassy and 2,086 tree-covered cells; 2 fires.
    - The hotbar shows the L2 / R2 button pairs; 113 unit tests pass.
  - **Not verifiable here:** how the haptics and speaker actually feel and sound, and Bluetooth (the controller was on USB).
- **First classes and skills, M15 (2026-10-13, §5.13, `skills/`, `progression/`):**
  - **Verified with scripted runs:**
    - A level-30 Mage casts Fire Bolt: the cast circle, the cast bar and the raised-arms pose, then the bolt, the shout and the damage.
    - A Swordman walks up and Bashes (248 damage), then Magnum Break's ring and blast.
    - An Acolyte's Blessing and Increase AGI: the buff bar, and the green "+N" with MATK in the status window. A skill used during the after-cast delay is refused.
    - The Job Master's trial turns a Novice into a Swordman or Mage, with the new body, weapon and skill list, and the "Job Level Up!" effect.
    - 103 unit tests pass; `--validate` is clean.
  - **Class looks:** the Mage and Swordman sheets (`mage_female_body`, `swordman_female_body`) have every animation mapped. Their per-frame head and weapon placement (F9 / F10) still needs keying: until then heads use the default neck point, and weapons don't show while they attack.
- **Audio, M14 (2026-10-12, `audio.rs`, `tools/make_audio.py`):**
  - **Music:** four original, synthesized loops in the spirit of RO's soundtrack (none of RO's melodies):
    - "Morning Drill" (Training Area): D major; flute and oboe over piano, pizzicato bass and a light beat.
    - "Little Town Waltz" (Test Field): F major, 3/4; accordion over oom-pah-pah, a glockenspiel the second time round.
    - "Wind over the Meadow" (Meadow): G major, 6/8; oboe and flute over harp.
    - "Hearthside" (the inn, indoors): B-flat major; a music box over guitar and a warm pad.
  - **Effects:** hits by weapon (dagger, sword, rod, arrow, fist, monster), crit, miss, the bow's twang, a monster dying, heal, Play Dead, level-up, pickup.
  - **How they're made:** `tools/make_audio.py` is a small numpy synthesizer: additive instruments, drums and a circular-convolution reverb, so the loops have no seam.
  - **Format:** plain 16-bit WAV at 32 kHz, because this Bevy build only decodes OGG and there was no OGG encoder at hand. `audio.rs` reads WAV itself: an asset loader, plus a `Decodable` that hands rodio the samples. No Bevy rebuild or new crate was needed. About 29 MB of music.
  - **Music in play:** a level's `music` outdoors and its `indoor_music` inside any of its buildings, in the `.level.ron`, checked by `--validate`. One track serves every building of a map, so moving between buildings never restarts it; leaving `indoor_music` out keeps the outdoor music playing indoors. A change of track crossfades over 1.2 s: on warps, and at a building's door.
  - **Effects in play:** they listen to `DamageDealt`, arrows leaving the bow, `Dying`, `Healed`, Play Dead, `LeveledUp` and loot messages, so no gameplay code knows about sound. Quieter with distance (silent past 22 cells), ±5% pitch, and the same sound can't restart within 40 ms. Guards fight sword-style, so they clang.
  - **Volumes:** master, music and effects in F3 → Audio. `--mute` silences everything, for scripted captures.
  - **Verified:** the levels and loop seams were checked numerically (about −15 dBFS, no clipping). In the game: the Training Area music starts, switches to "Hearthside" inside the inn, and the audio device reports both playing.
- **A sharp zone in the depth of field, and quieter monster names (2026-10-11):**
  - **Why:** Bevy's depth of field is physically based. With the tiny aperture that gives the tilt-shift look, blur started a unit or two either side of the focus, so monsters, NPCs, walls and room edges right next to the player went soft.
  - **Sharp zone:** our copy of Bevy's shader (`assets/shaders/depth_of_field.wgsl`), registered in place of Bevy's (`look.rs`), changes only the circle of confusion. Everything within `dof_sharp_zone` (default 5 units) of the focal plane, in view depth read from the depth map, is fully sharp. Beyond it the blur grows as before, measured from the zone's edge.
  - **How the setting gets there:** the zone travels in `DepthOfField::max_depth`, a field this game didn't use. There's a slider in F3 → Post-processing.
  - **Verified:** the same view at zone 0 and zone 5. The Weapon Master, her rack and the inn roof turn crisp; the tower tops right in front of the camera and the far meadow still blur.
  - **Monster names:** a monster further than 10 cells from the player shows no name, unless the mouse is over it or it's the target. NPC and player names are unchanged.
- **Guards, the Weapon Master and outdoor-only monsters (2026-10-11):**
  - **Guards** (`npc/guard.rs`):
    - A level NPC can be posted as a guard (`guard:` in the NPC entry, §6.1). A monster that comes within `watch` cells of the post gets chased (A*) and fought, with the same swings, hits and damage numbers as everyone else.
    - The guard goes back to its post and faces its post direction once the monster is dead or more than `leash` cells from the post. Talking to a guard makes it stand still.
    - Guards earn no EXP, and don't reduce anyone's share: only player damage counts.
    - Monsters don't fight back against guards yet; that's the factions step, Phase 20 in the Rust guide.
    - Only the host (or an offline game) runs guards; on a co-op guest they stay on their posts.
    - **Sprite:** the Prontera guard sheet (`guard.sprite.ron`), with the five standing directions, front and back walk, a halberd thrust (hits on frame 4), hurt and kneel.
  - **Training Area guards:** two stand in the south gateway either side of the warp, and two in front of the castle gate. A monster lured to a gate gets a halberd. Verified: a Drops spawned beside the south gate was killed with one thrust (33 damage), and both guards walked back to their posts.
  - **Weapon Master and weapon yard:**
    - **The yard:** a dirt yard across the road from the inn, with a rack holding a dagger, a sword, a halberd, a rod and a bow, plus two straw dummies (decoration). The meadow's Drops wander through it.
    - **Her menu:** each weapon puts that weapon straight in your hand (the new `Equip` dialogue effect), says which RO classes fight with it (Thief, Swordman, Mage/Acolyte, Archer), and how it fares against each monster size. The bow makes you an Archer.
    - Verified by a scripted run: talk, pick the bow, and the player is holding it with the Archer look.
  - **Role bubbles:** two new roles, Guard (a shield) and Weapons (a sword).
  - **The inn faces the road:**
    - **Built in its own frame:** it's modelled facing south and placed as one `inn` node turned 90°, so its door opens east onto the road, with a path out to it.
    - **Indoors:** the camera looks in from the road (yaw 90). The room's lamps, the counter and the Innkeeper moved with the building.
  - **Monsters stay out of buildings:**
    - **The outdoor grid:** each level also builds an `OutdoorGrid`, a copy of the walk grid with every room, its wall ring and its doorways blocked.
    - **What uses it:** monster spawning, wandering, chasing, F4 debug spawns, and the movement of anything marked `StaysOutdoors` (every monster).
    - **Chasing:** a monster whose target ducks into a building gives up and walks home.
    - **Verified:** five monsters spawned at the inn door never went in, and F4 pressed inside spawned none.
- **Training Area (2026-10-08):** a third level (`levels/training_area/`), after RO's training ground. `tools/levels/training_area.py` builds it (since 2026-12-24; the notes below describe the first version, whose layout it keeps).
  - **Scale (2026-10-11):** the map was built at half the characters' scale: walls shorter than a character, trees one character tall. It is now laid out at 40 × 68 and built twice as big (`S = 2` in the generator), so the world is 80 × 136 cells. Trees are 2–3 characters tall, the gate towers and inn walls rise well above the player, the road and bridge are 6 cells wide, and the plateau cliff is 3 units high. Textures keep 32 px per unit. Grass is only 1.3× bigger, with twice the tufts. Walls keep one-cell collision, and lamps got 4× the intensity and twice the range.
  - **Layout (design units; ×2 in the world):** a walled meadow to the south (gate, warp back to the Test Field), a river ravine across the middle that only the sloping plank bridge crosses (0 → 1.5 in 0.3 steps), and a plateau to the north with a castle gatehouse (round towers, a keep, warp on to the Meadow). Forest of pines and autumn trees down both sides, two hills, boulders, bushes.
  - **Content:** Drops on both banks, a Deviling on the plateau, an Instructor NPC at the south gate. The Test Field (cell 0, 20), the Meadow (east end) and the Warp Agent link to it.
  - **Pixel density:** every texture is 32 px per unit, the characters' `pixels_per_unit`, nearest-filtered, with world-scaled UVs on every face. Trees, rocks and bushes come in a few baked sizes rather than node scales, so no surface stretches its pixels.
  - **Grass (Zelda style):** tall tufts of curved, pointed blades in lush patches and short square-topped cards scattered wider, merged into one mesh per 8 × 8 cells. Materials named `sway_*` wave in the wind in `world_curve.wgsl`: each vertex moves by its height above the blade's base (second UV map) squared, with rolling gusts and a quicker flutter. Grass casts no shadow and never fades as an occluder; both sides of a blade are lit like the ground.
- **Interiors (2026-10-11, `interior.rs`), Octopath Traveler style:** walk through a door and the view settles on the room at a fixed angle.
  - **What changes indoors:**
    - the roof and the walls between the camera and the room fade away;
    - the world outside dims to a faint glimpse that fades to black within 9 units;
    - the curved world straightens into a flat diorama;
    - the light becomes the room's own lamps (sun 12%, ambient 60%).
  - **Coming out** brings the outdoor camera angle, the controls and the light back. Each change blends over 0.45 s, and the camera turns the short way.
  - **Data:** rooms are declared in the `.level.ron` (`interiors`, §6.1), so a room is modelled for one viewpoint only.
  - **How it's drawn:** the darkening is a `RoomShade` box in every curved material's fragment shader, so sprites and monsters outside darken too. Cut-away meshes each get their own see-through material copy, and are hidden once fully faded (no draw, no shadow). Occluder fading leaves them alone.
  - **Units elsewhere are `Shrouded`:** another room, or inside while the player is out. They show no name, HP bar or role bubble, and their NPCs can't be clicked through walls.
  - **NPC roles:** key NPCs carry a `role` (Talk, Shop, Heal, Inn, Warp, Smith, Quest). They show it in a bobbing pixel-art speech bubble when the player is within 9 cells and in the same place. `tools/make_npc_role_icons.py` draws the bubbles. Every existing NPC has a role now.
  - **Any orientation:** the indoor camera's `yaw` sets which way the room is viewed: 0 = from the south, looking north; 90 = from the east, looking west; 180 = from the north; −90 = from the west. The 45° steps in between view a room from a corner. Cut away whichever walls face the camera. Tested by viewing the inn from the east with its east wall cut away.
  - **Held directions survive the camera jump:** movement is relative to the camera. Holding a direction while the view jumps to or from a building's fixed angle keeps you walking the same way on the ground until you change or release it (`player::move_yaw`), so you don't veer off when a side door turns the view. Turning the camera outdoors still steers as before.
  - **Room lamps:** a lamp standing inside a room shines only while the view is in that room, fading with it, and is off outdoors. It no longer lights the ground through the walls. Outdoors it costs nothing: the inn's four lamps had been adding about 2 ms to the main 3D pass near the spawn.
  - **Doorways:** walking straight at a wall right beside an opening (up to 0.45 off-centre) eases you into it, so one-cell doors work with the keyboard and stick.
  - **The Wayside Inn (Training Area):** west of the path by the south gate.
    - **Outside:** a plaster and timber house with a tile roof, chimney, windows, sign and door mat.
    - **Inside:** fireplace, counter with shelves of bottles, a round table with a candle, two beds, a rug, barrels and a painting.
    - **The Innkeeper** (Inn role) rests you to full HP and SP.
  - **Verified with scripted runs:**
    - walking in from the spawn (the doorway assist lined the player up);
    - the view settling inside;
    - talking to the Innkeeper over the counter;
    - walking back out, with the roof, light and camera restored.
- **Frame pacing (2026-10-08, `pacing.rs`):** every frame on screen for the same time at any limit. F3 → Frame pacing sets the limit (display rate, 30, 45, 60, 72, 90, 120, 144) and vsync (Auto / On / Off); `--fps 45` and `--vsync on|off|auto` do the same from the command line.
  - **Plan:** with vsync a display can only show frames for whole refreshes, so Auto keeps vsync for limits that divide the refresh rate (30 or 60 on 60 Hz, 72 on 144 Hz) and turns it off for the rest (even timing; tearing unless the screen has FreeSync/G-Sync). Limits above the refresh rate are held to it by vsync. F3 explains the choice for the current display.
  - **Limiter:** runs in the render world after the frame's GPU work is submitted and right before it's presented: an OS sleep, then a spin for the last 1.5 ms. With vsync it presents just after a vblank, read from Windows' compositor clock (`DwmGetCompositionTimingInfo`, declared by hand with `raw-dylib`), so every frame catches the same refresh.
  - **Even game time:** each frame's time is snapped to a whole number of refreshes (or exactly 1/limit), the leftover carried and paid back a tenth per frame, so CPU-side jitter never reaches the motion and a 59.94 Hz screen doesn't drift. Real hitches are kept as measured. Bevy's clock takes it through `TimeUpdateStrategy::ManualDuration`.
  - **Fixed step:** the simulation runs at 60 Hz (was Bevy's default 64), interpolated as before.
  - **Measuring:** F3 shows a graph of the last 600 frames and the share on time; the capture log prints `Frame pacing (...)` with the average, slowest 1%, worst, on-time share and late frames.
  - **Measured on the 59.94 Hz laptop screen (Training Area):** 30 FPS 100% on time (slowest 1% 33.37 ms, also while walking), 45 FPS 99.8% (vsync off), 60 FPS 78–81% with about 40 of 600 frames shown twice. The frame costs about 14.5 ms here, too close to the 16.7 ms deadline; with bloom and vignette off and depth of field capped at 8 px, 60 FPS is 98% on time with no late frames. 72 and 120 need a faster screen and GPU: this one tops out around 65–70 FPS.
- **M13 (§5.12), verified with scripted runs:**
  - **Sword:** swings about every 1.1 s (the knife about every second), shows the sword in the attack frames, and hits a small slime for 22 (75% size penalty).
  - **Bow:** the player stops 5 cells away and the arrow flies across. The hit (20, DEX-based) lands when it arrives.
  - **Stance:** it holds 2 s after the kill and is back to idle by 7 s.
  - **Co-op:** the host rolled a bow guest's arrow at bow strength from range.
- **M12 (§5.11), verified with scripted runs:**
  - Three slimes gave base level 2 (+3 status points, max HP 42 → 47, HIT and FLEE +1), then job level 2 (+1 skill point), with the effect, the log lines and both windows updating.
  - The Healer taught First Aid: key 1 healed 5 HP for 3 SP.
  - The Guide taught Play Dead: two attacking Devilings stopped and wandered off until the player got up.
  - Without Basic Skill 3, X explains that sitting needs it.
  - In co-op, a slime the host and a guest both hit paid them by damage share (+3/+2 to the host for 11 damage, +2/+1 to the guest for 8).
  - Levels, stats, skills and the bag are saved since (§5.15).
- **M11 (co-op, §5.10):**
  - **Starting a session:** press P for the co-op window: your name, "Open my world" (port 7777) or "Join" (address), the party list with HP, and Leave. From the command line: `--host [port]`, `--join <address[:port]>`, `--name <name>`.
  - **Verified with two copies on one PC:**
    - The guest loads the host's level and sees the host's slimes where the host has them.
    - Its swings are rolled by the host (Hit 7, Miss, Hit 8…). The slime fights back, the guest takes the damage, and the slime dies on both screens.
    - Asking the host for the drop gave "You got Jellopy x 1".
    - Stepping on the warp took both players to the Meadow.
    - Both run at 60 FPS.
  - **Network systems run in `PreUpdate`,** so whatever they spawn or despawn is settled before the game's systems run.
  - **Two copies by hand:** run `cargo dev -- --host` in one terminal and `cargo dev -- --join 127.0.0.1 --name Two` in another.
  - **Windows Firewall** asks to allow the game the first time it hosts; allow it on private networks.
- **Visual polish (2026-10-07):**
  - **Anti-aliasing:** F3 → Quality offers Off / FXAA / SMAA / MSAA 2× / MSAA 4×, plus **MSAA 2× / 4× + SGSSAA** for high-end machines; the default is SMAA High. At 1600×900 on the integrated GPU SMAA costs +1.2 ms (FXAA +1.3, MSAA 2× +3.5, MSAA 4× +6.6). It smooths geometry edges as well as MSAA 4× and leaves pixel-art sprites sharp; FXAA softens them slightly.
  - **SGSSAA (sparse-grid supersampling):** world materials have their own fragment shader (`assets/shaders/world_curve_fragment.wgsl`, Bevy's PBR forward shader). A `SAMPLE_SHADING` variant reads `sample_index`, which makes the GPU shade every MSAA sample. That smooths alpha-cut sprite outlines and texture detail too, not just geometry edges. It costs about as much as rendering the scene 2 or 4 times: at a close zoom on the integrated GPU, 27 ms (2×) and 36 ms (4×), against 16 ms with SMAA.
  - **Less edge distortion:** the lens is now 12° (was 22°). Zoom is the visible world height around the player, so a narrower lens moves the camera back and keeps the framing; walls near the screen edges lean much less. Fog is measured beyond the player, so a distant camera doesn't fog the scene. A fully undistorted orthographic camera was ruled out because Bevy's depth of field (the tilt-shift look) needs perspective.
  - **Water** (`water.rs`, `assets/shaders/water.wgsl`):
    - It is drawn after everything solid and looks the finished picture up: through the surface at the bed, and off the surface at what stands behind it, for the reflections. Solid materials leave their distance in the picture's alpha channel for this, so it needs no depth prepass and no second camera.
    - Everything is worked out per texel (1/32 unit) and 12 times a second: depth in dithered steps, a web of light on the bed, foam at the shore and round posts and rocks, strands carried by the current, ripples and rings where it is calm, sparkles in the sun.
    - Only what is on screen can be mirrored; the rest mirrors the sky. F3 → Quality → Water reflections turns the mirroring off.
    - Cost, with the Training Area's river filling the view at 2000 × 1125 on a Radeon RX 6700 XT: 0.7 ms of GPU time, 0.4 ms without reflections, plus one copy of the picture (not measured on an integrated GPU).
    - The levels' scripts give it its current and foam: `lake(..., flow=, churn=)` with `current`, `splash` and `flows` from `ground.py`; `kit.waterfall` models the falls.
  - **Curved world** (`world_curve.rs`, `assets/shaders/world_curve.wgsl`):
    - **Look:** the ground bends down along the view, away from the point the camera looks at, by `strength · d²` (`world_curve` in F3 → Camera; default 0.006, 0 = flat).
    - **How it's drawn:** only the drawn position bends. Lighting, shadows, collision and the simulation stay flat, so shadows line up. Every world `StandardMaterial` is swapped for a curved twin; animated overlays (target and hover rings, aim arrow, click marker) opt out with `Flat`.
    - **Mesh detail:** big meshes are split into triangles with edges of at most 2 units so they bend smoothly. That includes Blender levels, with no extra modelling needed.
    - **UI and clicks:** names, HP bars, damage numbers, mouse picking and point-and-click use the same bend maths on the CPU.
    - **Cost:** no measurable frame time.
- **Point-and-click movement (2026-10-07):**
  - **Walking:** left-click the ground to walk there along an A* path, like RO. That includes up ramps and across the walkway; clicks land on the floor at its height. Holding the button keeps walking towards the cursor (re-planned every 0.15 s). A small ring marks the destination.
  - **Clicking blocked cells:** a click on a blocked cell walks to the nearest open cell within 2 cells.
  - **Priority:** monsters (attack), NPCs (talk) and items (pick up) under the cursor take the click first.
  - **Cancelling:** keys or the stick cancel a click-walk, and so do new attack, pickup or talk orders.
  - **Test tooling:** scripted captures take a `ground:x;z@frame` pad step.
- **Camera control (2026-10-07):**
  - Dragging with the right mouse button turns the view (left/right) and tilts it (mouse up lowers the camera angle, down raises it, 15°–75°). A drag never starts over a UI panel.
  - Q/E (pad L2/R2) turn to the next 45° step from any angle.
  - Movement and aiming stay relative to the camera.
  - The sun's shadow map refits to the visible ground as the angle changes.
  - Test tooling: scripted captures take `--pitch <deg>` and a `rdrag:dx;dy@from-to` pad step.
- **M10 (elevation, part 1 of §5.9):**
  - **Heights:** each cell's floor has four corner heights, baked from the glb's `floor_*` meshes, the highest surface above each corner. Units, drops and warps stand on the floor; the camera and occlusion follow.
  - **Step rule:** a step between neighbouring cells needs their shared edge (or corner) heights within `max_step` (0.6, set per level). Ramps work and cliffs block, both in movement and in A*, which adds a small cost for climbing.
  - **Collision:** `col_` boxes block only floors they overlap in height, so the pond collider blocks the water but not the walkway above it.
  - **Debug:** F2 draws cells at their floor height and cliff edges in yellow.
  - **Meadow:** a 2-high plateau (north-east) with rocky cliff sides, a dirt ramp up from the path, and a raised plank walkway over the pond with a ramp at its far end. Sandra, an angel NPC who can bless (heal), stands on the plateau. Her body and wings are joined by `tools/compose_sandra.py`.
  - Walk-under bridges (several floors per cell, part 2 of §5.9) are deferred: raised walkways cover the current needs.
- **Content and AI with M10:**
  - **Monsters:** the Deviling replaced the Angry Drops as the aggressive monster in both levels. Its bat wings are a separate layer and aren't attached yet.
  - **NPC bodies:** the Guide is a Rune Knight and the Healer a Priest (female class bodies with the female heads).
  - **Chasing:** monsters chase until the player is more than 14 cells from *them*, not from their spawn point. Then they walk home.
  - **Test tooling:** scripted `--walk` durations count game time (1/60 s), not frames, so routes repeat exactly.
- **M9 (world polish):**
  - Occluder fading: meshes between the camera and the player's feet, middle or head fade to 40% (0.2 s) and come back afterwards. Several objects in a row (a roof, a wall and a tree) share the 40%, so the player shows as well through all of them as through one. Flat meshes are ignored. Each faded mesh gets its own see-through material copy while fading.
  - NPCs from a level's `npcs` list (name, body/head sprites, hairstyle, cell, facing, dialogue id). Click one to walk over and talk, or press Interact (F / pad X) within 2.5 cells; Interact loots when nobody is near.
  - RO-style dialogue (`assets/npcs/<id>.dialogue.ron`): nodes with lines, `Next` / `Menu` / `End`, and effects `Heal`, `Give(item, qty)`, `Warp(level, cell)` (later `Learn(skill)` and `Equip(weapon)`: give the weapon if the player has none and put it in hand). Enter / Space / pad A confirm, up/down choose, Esc / pad B close. Movement, attacks and looting wait while a conversation is open. The two face each other; the NPC turns back afterwards.
  - Test Field: Guide, Healer and Warp Agent. Meadow: a Ranger who gives a Jellopy. `--validate` checks dialogue links, items, warp levels and NPC placement.
- **M8:**
  - Levels are `.level.ron` files (§6.1): a Blender `.glb`, the grid, the player spawn, spawners, warps and lamps. The Test Field's spawners moved out of code into `levels/test_field/test_field.level.ron`.
  - `col_*` boxes (any rotation) are baked into the walk grid and hidden; a `walkmap.png` can replace them.
  - A second level, the Meadow (`levels/meadow/`), loaded from a `.glb`. RO-style warp portals link the two levels behind a fade; F11 cycles levels; `--level` starts in one; saving a level's files rebuilds it.
  - Monsters and ground items belong to their level and are cleared when it is left.
  - `--validate` and `cargo test` check every content file (§6.1).
  - Headless tests run the real loot systems without a window: a kill drops loot next to the corpse; auto-loot fills the bag or leaves heavy items; a pickup order collects or walks.
  - The sprite location editor got F10 for the weapon, thumbnails, mouse dragging and rounded saves.
- **M7:**
  - Items are `assets/items/<id>.item.ron` (name, 24×24 icon, weight); monsters list `drops: [(item: "jellopy", chance: 7000)]` (out of 10000).
  - Drops pop out of the corpse in an arc onto nearby walkable cells and vanish after 60 s (blinking for the last 5).
  - Pick up by clicking an item (walks over), or F / pad X for the nearest one within 8 cells; hovering shows its name. Moving or attacking cancels the walk.
  - Auto-loot (L, or the button in the inventory) puts drops straight into the bag.
  - Inventory (I / pad Y): stacks, RO weight limit (2000 + 30 × STR), icons at exactly 2× with nearest sampling, tooltips.
  - Message log (bottom left) for pickups and warnings; F8 simulates 1000 kills per monster and compares with the drop rates.
- **M6:**
  - RO pre-renewal formulas (ATK/DEF/HIT/FLEE/crit/ASPD); swings land on the attack hit frame.
  - Passive monsters retaliate; chasers spread onto free cells around their target.
  - Death and respawn for monsters (via spawner) and player (3 s, half HP), plus HP regen.
  - What made the player's own blow strong is named over its number, up to two words, each in its own colour: EXPOSED!, AMBUSH!, BACK!, WEAK!, HIGH GROUND, and RESISTED for an element the monster shrugs off (`EdgeFlags::labels`).
  - RO-style damage numbers from the bitmap font `ui/damage_font.png` (0–9, K, M): they rise from the top of the target, arc over, fall, shrink and fade. Plus HP bars and name labels under units.
  - Movement is locked until an attack animation finishes.
  - Per-frame head and weapon placement in `<body>.heads.ron` / `<body>.weapons.ron`, edited in-game with the sprite location editor: F9 for the head, F10 for the weapon (drag with the mouse or nudge with the arrows; image thumbnails to pick from). The female Dagger shows on the attack frames.
- **M5:** targeting as designed in §5.4.
  - Right-stick 45° cone, L1/R1 cycling, A to attack.
  - Mouse: hover highlight, click to target and attack.
  - Attack order paths into melee range and switches to the stance animation.
  - Target ring and target frame (name, level, HP).
  - Camera rotation moved to L2/R2 on the controller.
  - `--pad` scripted controller and mouse input for automated tests.
- **M4:**
  - `.mob.ron` monster definitions; Drops is level 1 with 10 HP.
  - Spawners with respawn delays.
  - A* pathing (8-way, no corner cutting).
  - Idle/wander AI; aggressive monsters chase, then give up and walk home (since M10 the leash is measured from the monster, not its home).
  - Death animation and despawn.
  - Debug keys: F4 spawn, F5 kill all, F7 freeze AI, and AI paths on F2.
  - "Angry Drops" (data only) stands in for wolves until wolf sprites exist.
- **M2:** RO body and head sheets, layered billboards, 5/2-view mirroring, idle/walk animation, blob shadows, and the H key cycling 19 hairstyles.
- **M3:** leafwing actions, 8-way snapping, camera-relative movement, fixed-step simulation with interpolation, walk grid with wall sliding, and the F2 overlay.
- **Scale decision:** a character is ~3 cells tall, matching RO, so RO's cell-based ranges and speeds carry over unchanged. Props are sized to match.
  - **Changed 2026-12-24, a first step:** the world was too small for the characters, so people, monsters and dropped items are drawn at 60% (`SPRITE_SCALE` in `src/sprite3d/mod.rs`): a person is about 2 cells tall. Cells, ranges, speeds, collision and the levels are as before. The sprites now have about 53 px per unit, the ground's textures still 32.
  - **Changed 2026-12-25:** 75% instead of 60%: a person is about 2.5 cells tall, and the sprites have about 43 px per unit. What stands in the inns was made for people of 3.3 cells and is 75% of that now too.
- **Still open:**
  - Head keys for the remaining animations (sit, stance, cast poses) via the F9 editor.
  - Auto-loot also catches drops from F5 debug kills anywhere on the map (only the player kills monsters otherwise).
- **Performance (profiled 2026-10-07, Ryzen 5 5500U / Radeon Vega 7):** the game is limited by the GPU's per-pixel work, not by objects or the CPU. Frame time scales with window size (9.9 ms at 800×450, 16 ms at 1600×900, about 20 ms at 1920×1080 before tuning), and a release build is no faster than `cargo dev`.
  - Approximate cost of each feature (1080p): post-processing about 4–5 ms (bloom about 1.6–2.7, depth of field about 1.8, vignette about 0.6–1.5), sun shadows about 3 ms with 2 cascades, lighting with overdraw about 5 ms, tonemapping plus the final copy about 2 ms.
  - Fix: the sun's single shadow cascade is fitted to the visible ground and follows the zoom (`look::fit_sun_shadows`). 1080p went from about 20 ms to 14.2 ms (about 70 FPS). A depth prepass measured no gain; it stays a switch, off.
  - Further options in F3 → Quality: cascades 1–4, sun shadows, soft or hard edges, depth prepass, MSAA, shadow map size. Turning bloom and vignette off and capping DoF at 8 px gives 11.5 ms (about 87 FPS) at 1080p.
- **Tooling added for verification:** `cargo dev -- --screenshot <png>` runs the game, saves a capture after N frames, logs the average frame time and exits. Every launch rolls different dice and logs its seed; add `--seed <number>` to repeat a run. `--look "(field: value)"` overrides any look setting. `--profile` adds GPU time per render pass and scene counts to the log, averaged over 300 frames; `--no-vsync` uncaps the frame rate; `--size 1920x1080` sets the window size.

| # | Milestone | Done when… |
|---|---|---|
| **M0** | **Setup.** Install Rust (rustup + MSVC build tools), `cargo new`, Bevy 0.19, fast-compile config (`opt-level` for deps, `dynamic_linking` in dev, `rust-lld`), `git init`. | A window opens; an incremental rebuild takes about 5 s or less. |
| **M1** | **Diorama and look.** Procedural Test Field, camera rig (follow, 45° snap rotate, zoom), sun with shadows, lamp-post point light, bloom, tonemapping, DoF tilt-shift, F3 look panel, F6 toggle. | A screenshot reads as a tilt-shift diorama; all look values are tunable live. |
| **M2** | **Sprite system.** `.sprite.ron` asset loader, billboard, animator, direction resolver with mirroring, blob shadow, `gen_placeholders` tool, hot reload. | Placeholder letters stay correct while the camera rotates through all 8 angles; editing `fps` in the RON updates live. |
| **M3** | **Input and movement.** Leafwing action map (keyboard, gamepad, D-pad), 8-way quantization, camera-relative movement, `WalkGrid` from `col_` boxes, wall sliding, idle/walk switching, F2 grid overlay. | The player walks in 8 directions with keyboard and gamepad, slides along walls, can't cut the diagonal gap, and the sprite faces the right way. |
| **M4** | **Mobs and AI.** Mob and item DB assets, spawners, brain state machine, A* paths, respawn, F4/F7 debug keys. | Slimes wander inside their area, wolves notice and chase you around obstacles, and paths are drawn. |
| **M5** | **Targeting.** Auto-acquire, cycle, click/tap, auto-clear, target ring, candidate hint, target frame UI. | Tab and the shoulder buttons cycle in a predictable order; the target clears on death or distance. |
| **M6** | **Combat.** Stats and derived stats, `formulas.rs`, chase-to-range, attack loop, hit-frame damage, miss/crit, damage numbers, HP bars, hurt/die animations, retaliation, player death and respawn, dummy DPS readout, unit tests for the formulas. | You can kill a slime and die to wolves; the dummy's hits per second match the ASPD formula. |
| **M7** | **Looting and inventory.** Drop rolls, ground items with pop arc, walk-to pickup, auto-loot, inventory and weight, inventory UI, message log, F8 drop simulator. | After killing slimes, inventory counts match drop rates within noise (checked with F8). |
| **M8** | **Pipeline hardening.** glTF level loader with `col_` baking and `walkmap.png` override, level RON, sprite validator, a second test level for switching levels, Blender conventions doc, headless integration tests (e.g. "kill mob → loot spawns"). | A new level or mob can be added with **no code changes**: only files in `assets/`. |
| **M9** | **World polish.** Occluder fading, NPCs with RO-style dialogue (menus, heal / give / warp effects), NPCs in both levels. | Walls and trees never hide the player; every NPC can be talked to with mouse, keyboard or pad. |
| **M10** | **Elevation** (§5.9, part 1). Per-cell floor heights baked from `floor_*` meshes, a step rule that makes ramps walkable and cliffs blocking, everything placed at floor height, height-aware `col_` boxes. (Part 2, several floors per cell for walk-under bridges, is deferred.) | The Meadow has a plateau with a ramp and cliffs you can't climb, and a raised walkway over the pond; the player, monsters, paths, drops and warps all follow the floor. |
| **M13** | **Weapon types and combat stance** (§5.12). Dagger, sword, rod and bow items with RO's speed, size and range rules, equipping from the bag, a per-weapon attack animation and placement, arrows, a stance that times out to idle, weapons shown in co-op. | Each weapon fights and looks different; a bow kills from range with a visible arrow; after a fight the player stays on guard for 5 s, then relaxes. |
| **M12** | **Levels, stats, EXP and Novice skills** (§5.11). Base and job levels with RO's EXP tables, damage-shared kill EXP (also across co-op), status points and the status window, SP, Basic Skill / First Aid / Play Dead, skill window and hotbar, info box, level-up effect. | Killing slimes levels you up with the effect; points raise stats in C; Basic Skill 3 lets you sit; First Aid heals and Play Dead makes Devilings give up; a co-op guest earns its share. |
| **M11** | **Co-op** (§5.10). Host-run sessions for up to 8 players over TCP: P window and `--host` / `--join`, remote players, puppet monsters and items on guests, host-rolled hits, ask-the-host pickups, the party travelling together. | Two copies of the game on one PC: the guest sees the host's world, fights its monsters (the host rolls the hits), picks up drops, and both see each other move and fight. |

### After the basis (not in scope yet)
- Layered character sprites and equipment visuals
- Body sheets for the Archer, Acolyte, Merchant and Thief; head and weapon placement (F9 / F10) on the Mage and Swordman sheets
- Elements, MDEF, skills on party members (Heal, Blessing), second classes
- Audio
- Co-op over the internet without a VPN or port forwarding (a relay, or Steam networking), UDP for positions, loot priority for the top damage dealer

---

## 9. Risks and mitigations
- **Bevy breaking changes every ~4 months.** Pin `0.19.x` and upgrade deliberately at milestone boundaries. Third-party crates usually lag 2–6 weeks.
- **Transparency sorting and shadows on billboards.** Use alpha *mask*, not blend, and use blob shadows by default.
- **DoF and post-processing cost** on low-end or mobile hardware. Everything is behind toggles, with Gaussian DoF as the default.
- **Joystick targeting feels worse than mouse clicks.** Auto-acquire scoring plus a visible "next target" hint. Tune it in M5 using the dummy and slime groups.

## 10. Open questions
1. **Platform.** Is this PC-only (keyboard/gamepad), or is mobile planned, meaning the "8-way joystick" is on screen? The plan supports both through the input layer, but mobile lowers the post-processing budget.
2. **Single-player or eventually online?** *Decided (2026-10-07):* each player has their own world and can open it to up to 7 friends (host-run co-op, §5.10). There is no dedicated server.
3. **Camera.** *Decided (2026-10-07):* rotation is free with the right mouse button, like RO, and Q/E and L2/R2 still turn in 45° steps.
