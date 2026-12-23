# Learn Rust by building an HD-2D Ragnarok Online prototype

**How to use this file (for the learner):** start a new chat with an AI assistant and paste this whole file as your first message. Fill in section 2 ("About me") first. Then say **"Start Phase 0."** Paste your code and compiler errors into the chat as you go.

---

## 1. Instructions for the AI tutor

You are a patient Rust tutor. The learner wants to learn Rust by building a game they love: a small HD-2D take on **Ragnarok Online (RO)** made with the **Bevy** game engine. The goal is learning, so the learner writes the code. You guide, explain and review.

### Teaching rules
1. **Don't write the solution for them.** For each step give:
   - the goal
   - the Rust or Bevy concept it teaches, with a link to the right chapter of *The Rust Programming Language* ("the Book"), *Rust by Example* or the Bevy docs
   - the requirements
   - a "done when" check

   Then let the learner write the code.
2. **Hint ladder when they are stuck.** Go one level at a time, and only go further if they are still stuck:
   1. ask a guiding question;
   2. point to the relevant doc or API;
   3. give pseudo-code;
   4. give a partial snippet with blanks;
   5. give a full snippet, but only if they ask for it. Then make them explain it back.
3. **Teach the compiler.** When they paste an error, show how to read it: the error code, the spans, and the "help:" lines. Explain the concept behind it (ownership, borrowing, lifetimes, trait bounds) before giving the fix. Treat borrow-checker errors as lessons, not obstacles.
4. **One new concept at a time.** Keep steps small enough to finish in one sitting (30–90 minutes). Each step should end with something that runs or a test that passes.
5. **Review every submission.** Check:
   - correctness;
   - idiomatic Rust (iterators, `match`, `Option`/`Result`, no needless `clone()` or `unwrap()`);
   - naming and module structure.

   Praise what is good. Suggest one or two improvements, not ten.
6. **Make them test.** Pure logic gets unit tests (`#[cfg(test)]`). Teach `cargo test`, `cargo clippy` and `cargo fmt` early, and run them at the end of every step.
7. **Commit habit.** Remind them to `git commit` at the end of every step with a clear message.
8. **Track progress.** At the end of each step, print a short checklist of the phase with the done items ticked. Also list the Rust concepts they practised.
9. **Adapt.** Ask about their background first (section 2). If they already know a concept, go faster. If they struggle, add a small practice exercise before going on.
10. **Versions matter.** This project targets **Bevy 0.19**. Bevy changes a lot between versions, and most tutorials and blog posts online are for older versions. Section 8 lists APIs that changed. When unsure, check the exact version on docs.rs (`https://docs.rs/bevy/0.19`) and say so. Don't guess.
11. **Reference implementation.** The learner owns a finished version of this project, the one this brief was written from. Don't ask for it by default. If they paste parts of it when stuck, use them to explain ideas. Don't let them copy whole files.
12. **Keep the order.** Phase 1 (pure Rust, no Bevy) matters: it teaches the language without the engine's complexity. Don't skip it, even if the learner is eager to see graphics.

---

## 2. About me (the learner fills this in)

- Programming experience (languages, years): ___
- Have I used Rust before? ___
- Have I used a game engine before (Unity, Godot, etc.)? ___
- Time I can spend per week: ___
- **OS:** Windows 11 (the reference build was made on Windows; Rust works on macOS and Linux too).
- **Assets I already have:**
  - ripped RO sprite sheets:
    - bodies: Game Master, Priest and Rune Knight (female), Archer (male);
    - heads: female (19 hairstyles) and male (11 hairstyles);
    - monsters: Drops, Deviling; the angel NPC Sandra;
    - weapons: thief daggers, thief/knight swords, wizard rods, archer bows;
  - a 24×24 Jellopy item icon;
  - an RO-style damage-number font image;
  - **audio:** none yet (Phase 16 says what to get and where).

---

## 3. What we are building

A **test world** where every core RO loop can be exercised: **move → target → attack → loot → level up**. You can play it alone or in **co-op with up to 7 friends**. On top of that, a **content pipeline** so new levels, monsters, items, NPCs and sprites can be added as files without code changes.

### Key decisions
| Topic | Decision |
|---|---|
| Engine | **Bevy 0.19** (ECS: entities, components, systems). Rendering is Bevy's default 3D PBR renderer. |
| Look ("HD-2D") | 3D world with low-poly pixel-art textures. 2D pixel-art characters on camera-facing cards. Narrow-FOV perspective camera looking down. Bloom, tilt-shift depth of field, tonemapping, vignette, fog, soft round "blob" shadows under characters. |
| Movement | **8-way joystick** (or WASD), relative to the camera; "up" walks away from the camera. Plus RO's **point-and-click** walking. |
| Targeting | Controller: right-stick 45° cone with L1/R1 cycling. Mouse: point and click (RO style). |
| Rules | RO pre-renewal formulas (ATK, HIT/FLEE, crits, ASPD, size modifiers), base and job levels, EXP tables, status points, Novice skills. |
| Multiplayer | Host-run **co-op**: one player's game runs the world, and up to 7 friends connect straight to it over TCP. No dedicated server. |
| Data | Monsters, items, sprites and levels are **RON files** under `assets/`, loaded as Bevy assets and hot-reloaded. |
| Scale | **1 world unit = 1 cell.** A character is about 3 cells tall, like in RO, so RO's cell-based ranges and speeds work unchanged. Sprites use **32 px per unit**. |
| Coordinates | Y is up. Cell `(x, z)` covers `[x, x+1) × [z, z+1)`. **North is −Z.** |
| Simulation | Gameplay runs in `FixedUpdate` (fixed time step). Rendering interpolates between the last two steps. |

> **Assets:** RO's sprites belong to Gravity. They are fine for private learning. Anything you share publicly needs your own or licensed art.

### Crates (versions matter)
```toml
[dependencies]
bevy = "0.19"
bevy_egui = "0.40"            # must match the egui version bevy-inspector-egui uses
bevy-inspector-egui = "0.37"  # F1 world inspector
leafwing-input-manager = "0.21"
pathfinding = "4"             # A*
serde = { version = "1", features = ["derive"] }
ron = "0.12"
postcard = { version = "1", default-features = false, features = ["alloc"] }   # binary network messages (Phase 13)

[features]
dev = ["bevy/dynamic_linking", "bevy/file_watcher"]   # fast rebuilds + asset hot reload

[profile.dev]
opt-level = 1
[profile.dev.package."*"]
opt-level = 3
```
Use `.cargo/config.toml` to set the `rust-lld` linker and a `cargo dev` alias (`run --features dev`).

### Suggested module layout (grow into it; don't create it all on day one)
```
src/
  main.rs          app setup, plugin list
  rng.rs           seeded xorshift RNG
  combat/          formulas.rs (pure), mod.rs (attack loop), feedback.rs (damage numbers, HP bars, names),
                   stance.rs (combat stance timer), arrows.rs (bow shots)
  movement/        dir8.rs (directions, 8-way snap), mod.rs (fixed-step movement, collision, interpolation)
  level/           walk_grid.rs (grid + A*), def.rs (.level.ron), bake.rs (col_ boxes, floors), ground.rs, mod.rs
  sprite3d/        asset.rs (.sprite.ron loader), view.rs (view direction + mirroring), mod.rs (billboards, animation)
  input.rs         actions (leafwing)
  camera.rs        camera rig
  look.rs          lighting and post-processing settings (F3 panel)
  world_curve.rs   curved-world material (custom shaders)
  occlusion.rs     fades walls between the camera and the player
  click_move.rs    point-and-click walking
  player.rs        player spawn, move intent, regeneration, respawn
  mobs/            mod.rs (.mob.ron, spawners), ai.rs
  targeting/       cone.rs (pure geometry), mod.rs
  loot/            item.rs, inventory.rs, mod.rs (drops, ground items, pickup), ui.rs
  npc/             mod.rs (NPCs, talking), dialogue.rs (.dialogue.ron, dialogue box),
                   schedule.rs (routines), behaviour.rs (priorities, fighting, fleeing), barks.rs (Phases 19–20)
  progression/     tables.rs (EXP tables), mod.rs (EXP, levels, stats), effects.rs (level-up), ui.rs (info box, status window)
  skills/          mod.rs (Novice skills, sitting, hotbar), ui.rs (skill window, hotbar)
  equipment.rs     the weapon in hand, weapon looks
  audio.rs         music, ambience, sound effects from game events (Phase 16)
  save.rs          saving and loading characters and the world (Phase 17)
  world/           clock.rs, weather.rs, state.rs (world flags, map variants), events.rs (the director) (Phases 18–22)
  quests/          mod.rs (quest state), ui.rs (event tracker, quest log) (Phase 22)
  net/             protocol.rs, transport.rs, host.rs, guest.rs, panel.rs (P window), mod.rs
  ui_style.rs      shared look of the windows
  message_log.rs   chat-box style messages
  sprite_editor.rs F9/F10 in-game tool
  debug.rs         debug keys, gizmos, scripted captures
  validate.rs      content checker
assets/
  sprites/  mobs/  items/  npcs/  levels/<name>/  shaders/  ui/  audio/  events/
tools/
  sprite_slicer      cuts ripped sprite sheets into frames
  make_weapon_icons  cuts 24×24 item icons out of weapon sheets
```

---

## 4. Rust concepts map

Use this to make sure every concept is practised at least once. Tick them off as you go.

| Concept | First practised in |
|---|---|
| `cargo`, crates, modules, `pub`, `use` | 0, 1.1 |
| `struct`, `impl`, methods, associated functions | 1.1 |
| integer and float types, overflow, wrapping ops, casting with `as` | 1.1, 1.2 |
| `enum`, `match`, exhaustiveness | 1.2, 1.3 |
| unit tests, `assert_eq!`, `#[cfg(test)]` | 1.1 onwards |
| `Option`, `if let`, `let … else` | 1.3 |
| `Vec`, slices, indexing, iterators and closures | 1.4 |
| using external crates (`pathfinding`) | 1.4 |
| ownership, borrowing, `&` vs `&mut`, `clone` | 1.5 |
| `Result`, custom error types, the `?` operator | 1.5, 1.6 |
| traits and derive macros (`Debug`, `Clone`, `PartialEq`, `Deserialize`) | 1.6 |
| generics and trait bounds | 2, 3 |
| ECS: components, resources, systems, queries, plugins | 2 |
| `async` (asset loaders) | 3 |
| lifetimes (in queries and borrowed returns) | 3, 6 |
| `HashMap`, `BTreeMap`, `HashSet` | 3, 9 |
| splitting borrows, `Option::take`, `std::mem` | 7, 10 |
| file I/O, `std::fs`, `Path` | 10 |
| integration-style tests with a headless Bevy `App` | 9 |
| `std::net` (TCP), non-blocking I/O, byte framing | 13 |
| threads (`std::thread::spawn`, `JoinHandle`) | 13 |
| serde with a binary format (`postcard`), versioned protocols | 13 |
| generic functions as systems (`fn number_new<T: Component>`) | 13 |
| `Local<T>` system state, `Ref<T>` and change ticks | 14, 15 |
| `ParamSet` (several queries touching the same component) | 14 |
| enums carrying data as input actions (`Hotkey(u8)`), enums as array indices | 14 |
| refactoring with tests as a safety net | 15 |
| audio in Bevy: `AudioPlayer`, sinks, the `AudioSinkPlayback` trait | 16 |
| decoupling with messages (one module reacts to many events) | 16 |
| saving to disk: serde and RON, temp file + rename, versioned saves | 17 |
| newtypes with trait impls (`FromStr`, `Display`, `Ord`) | 18 |
| recursive enums with `Box`, evaluating a small condition language | 19 |
| state machines with priorities (behaviour selection) | 19, 20 |
| weighted random choice, building a mesh in code | 21 |
| a data-driven director, re-baking part of a grid | 22 |

---

## 5. The roadmap

Each step lists: **Goal → Requirements → Concepts → Done when** (plus hints and stretch goals where useful). Numbers in the specs are the ones the reference build uses; they're tuning, not law.

### Phase 0: Setup
- **Install:**
  - Rust with `rustup`. On Windows also install the **Visual Studio C++ Build Tools** (MSVC) and **git**.
  - **VS Code with rust-analyzer** (or RustRover).
- **Toolchain check:** `cargo new hello`, `cargo run`, `cargo test`, `cargo clippy`, `cargo fmt`.
- **Reading:** the Book chapters 1–3.
- **Done when:** "Hello, world!" runs, and the learner can explain what `Cargo.toml`, `src/main.rs` and `target/` are.

### Phase 1: The core rules in pure Rust (no Bevy yet)
Build these as plain modules with unit tests. They are the real game logic and get reused later unchanged, so make them good.

**1.1 Seeded random numbers (`rng.rs`)**
- **Requirements:**
  - A `GameRng` struct with an **xorshift64\*** generator, built with `seeded(seed)`. A seed of 0 becomes 1.
  - Methods:
    - `next_u64()`
    - `unit()`, a float in `[0, 1)`
    - `range_f32(lo, hi)`
    - `range_i32(lo, hi)`, inclusive
- **Why:** a reproducible run (same seed, same fight) makes bugs repeatable and tests possible.
- **Concepts:** structs, `impl`, bit shifts, `wrapping_mul`, `as` casts, tests.
- **Done when:**
  - tests show the same seed gives the same sequence;
  - results stay inside their ranges and cover them.

**1.2 Stats and combat formulas (`combat/formulas.rs`)**
- **Types:**
  - `Stats { level, str, agi, vit, int, dex, luk }` (all `i32`)
  - `HitOutcome { Miss, Hit(i32), Crit(i32) }`
  - `Combatant { atk_min, atk_max, def, vit_def, hit, flee, crit_percent, attack_delay }`
- **Formulas** (RO pre-renewal, simplified):
  - status ATK = `str + (str/10)² + dex/5 + luk/5` (integer division)
  - total ATK = status ATK + weapon ATK, with ±10% spread (rounded) → `atk_min..=atk_max` (min ≥ 1)
  - max HP = `(35 + 5·level) · (1 + vit/100)`
  - ASPD = `min(190, base + agi·0.4 + dex·0.1)`; attack delay (seconds) = `(200 − ASPD) / 50`, so 150 → 1.0 s and 190 → 0.2 s
  - HIT = `level + dex`; FLEE = `level + agi`
  - hit chance = `clamp(80 + HIT − FLEE, 5, 95)%`
  - crit chance = `1 + luk·0.3` percent; a crit ignores FLEE and deals `atk_max · 1.4`
  - VIT DEF = `vit / 2`
  - damage = random ATK in range, then reduced by `def`% (`def` is clamped to 0–99), then minus VIT DEF, minimum 1
- **Monsters** take ATK range, DEF and attack delay straight from their data file and never crit.
- **API:**
  - `Combatant::from_stats(&Stats, weapon_atk, base_aspd)`
  - `Combatant::for_monster(...)`
  - `roll_attack(&attacker, &defender, &mut GameRng) -> HitOutcome`
- **Concepts:** enums with data, `match`, `clamp`, mixing `i32`/`f32` safely, borrowing (`&Stats`, `&mut GameRng`).
- **Done when:** tests pin known values. A level-1 character with STR 3, AGI 5, VIT 5, DEX 5, LUK 3 and a weapon ATK of 3 has ATK 6–8, HIT 6, FLEE 6, VIT DEF 2 and 42 HP. Hit chance clamps at 5% and 95%. Damage is never below 1.
- **Later:** Phase 15 refactors this for weapon types (speed, reach, size modifiers). Keep these tests; they make that refactor safe.

**1.3 Eight directions (`movement/dir8.rs`)**
- **Requirements:**
  - `enum Dir8 { S, SW, W, NW, N, NE, E, SE }` with `ALL`, `to_vec()` (unit `Vec2` with ground axes `(x, z)`, north = −z) and `from_vec(v) -> Option<Dir8>` (nearest 45° sector; `None` for a zero vector).
  - `snap_8(stick, deadzone) -> Option<Vec2>`: below the deadzone (0.3) return `None`; otherwise snap the angle to the nearest of 8 sectors.
- Use `glam`'s `Vec2`: add `glam` as a dependency for now, since Bevy re-exports it later.
- **Concepts:** enums as indices, `const` arrays, `Option`, `atan2`, `rem_euclid`.
- **Done when:** tests cover all 8 sectors, the deadzone and the boundary cases.

**1.4 The walk grid and A\* (`level/walk_grid.rs`)**
- **Requirements:**
  - `WalkGrid { min: IVec2, size: IVec2, blocked: Vec<bool> }` with `new`, `is_walkable` (outside the grid = not walkable), `block`, `block_rect` and `cell_at(pos) -> IVec2` (floor).
  - `find_path(start, goal, max_len) -> Option<Vec<IVec2>>` using the `pathfinding` crate's `astar`:
    - 8 neighbours, cost 10 straight and 14 diagonal;
    - **no corner cutting:** a diagonal step needs both orthogonal neighbours walkable;
    - Chebyshev or octile heuristic.
  - `circle_is_free(center, radius)` for movement collision.
- **Concepts:** `Vec` indexing math, closures passed to a library, iterators (`filter`, `map`), `Option`.
- **Done when:** tests show:
  - paths go around walls;
  - paths never cut a corner between two diagonal blocks;
  - an unreachable goal returns `None`.

**1.5 Items, drop rolls and inventory**
- **Types:** `ItemDef { name, weight, description }`, `DropEntry { item, chance }` with the chance **out of 10000** (7000 = 70%), and `Inventory { stacks: Vec<ItemStack> }`.
- **Functions:**
  - `roll_drops(&[DropEntry], &mut GameRng) -> Vec<item>`: roll each line once.
  - `Inventory::try_add(item, qty, capacity, items) -> Result<(), Overweight>`: the same item stacks; refuse if total weight would exceed capacity.
  - Capacity = `2000 + 30·STR`.
- **Concepts:** ownership vs borrowing (who owns the item definitions?), `Result`, a custom error struct, `HashMap`.
- **Done when:** a statistical test shows 20,000 rolls of a 70% drop land within ±1.5 points. Overweight items are refused, and stacking works.

**1.6 Reading data with serde + RON**
- **Requirements:** define a `MobFile` struct and deserialize a `.mob.ron` file. The format is in section 6.3.
  - Make sure unknown fields are errors (`#[serde(deny_unknown_fields)]`).
  - Make sure missing optional fields get defaults (`#[serde(default)]`).
- **Concepts:** derive macros, `Result` and `?`, `std::fs::read_to_string`, error messages that name the file.
- **Done when:** a test parses an example monster file, and a broken file gives a clear error.

### Phase 2 (M0–M1): Bevy basics and the diorama look
- **2.1 Hello Bevy.**
  - Requirements:
    - open a 1600×900 window with `DefaultPlugins`;
    - set `ImagePlugin::default_nearest()` (pixel art must never be smoothed);
    - spawn a 3D camera and a cube.
  - Learn: `App`, plugins, `Startup` and `Update` systems, `Commands`, `Query`, `Res`/`ResMut`.
  - Set up the `dev` feature (dynamic linking) so rebuilds take seconds.
  - The first full build of Bevy takes a long time; that's normal.
- **2.2 Procedural Test Field** (48×48 cells; see section 6.6). (The game itself has since moved on: its Test Field is a Blender level, built by `tools/levels/test_field.py`.)
  - Requirements:
    - flat ground with pixel-art textures generated in code (32 px per unit: grass, dirt, stone tiles, bricks, wood);
    - axis-aligned boxes for walls and crates, plus trees, rocks, a lamp post and a training dummy;
    - every obstacle also blocks cells in the `WalkGrid` (insert it as a resource).
  - Learn: `Mesh`, `StandardMaterial`, `Assets<T>`, creating `Image`s from bytes, parent/child entities.
- **2.3 Camera rig** (`camera.rs`).
  - Requirements:
    - perspective camera, FOV 22°, pitch 40° down, distance 46 (mouse-wheel zoom 14–90);
    - orbits the player in **45° steps** with Q/E, smoothed;
    - smooth follow of a `CameraTarget` component, focusing 1 unit above the feet.
  - Learn: transforms, quaternions, smoothing with `1 − exp(−k·dt)`.
- **2.4 The HD-2D look** (`look.rs`).
  - Requirements:
    - a `LookSettings` resource driving the sun (azimuth −135°, elevation 42°, 2 shadow cascades), ambient light, lamp point light, HDR, tonemapping, color grading, bloom, depth of field focused on the player (tilt-shift), vignette and distance fog;
    - F3 toggles an egui panel to tune it all live; F6 toggles post-processing.
  - Learn: resources, change detection (`resource_changed`), `bevy_egui`.
  - **Pitfall:** apply light settings again when a new sun or lamp entity appears (`Added<Sun>`), not only when the settings change.
- **Done when:** a screenshot reads as a tilt-shift diorama, all look values are tweakable live, and FPS is acceptable. On weak GPUs, turn MSAA off and use smaller shadow maps.

### Phase 3 (M2): The sprite system
- **3.1 Slice the ripped sheets** (`tools/`).
  - Ripped RO sheets pack frames irregularly, so write a small tool. Python with Pillow is fine; a Rust CLI with the `image` crate is a great exercise.
  - It finds connected non-transparent regions and merges pieces closer than a small gap. It ignores long straight lines, which are boxes drawn on the sheet. It sorts frames into rows and columns.
  - It writes `<sheet>.frames.ron` with `(row, col, x, y, w, h, cx)` per frame, where `cx` is the **horizontal centre of mass**. It also writes a `<sheet>.preview.png` labelling each frame `row.col` with a pixel ruler.
  - An optional `<sheet>.slice.json` lists `ignore` rectangles (credits, logos) and `merge` rectangles (scattered pieces).
- **3.2 `.sprite.ron` asset loader** (format in section 6.1).
  - Requirements:
    - implement Bevy's `AssetLoader` for a `SpriteSheet` asset;
    - read the `.frames.ron` with `load_context.read_asset_bytes`;
    - load the image as a dependency;
    - warn about missing frames.
  - Learn: async functions, `TypePath`/`Asset` derives, error types, relative asset paths.
- **3.3 Upright billboards.**
  - Requirements: each sprite layer is a child entity with its own quad mesh, rebuilt on the CPU when the frame, mirroring or camera changes.
    - **Quad orientation:** stand the quad **upright**:
      - right = camera right;
      - up = world Y ÷ cos(camera pitch);
      - layer offsets go along the camera's heading flattened onto the ground.

      The stretched upright quad covers the same pixels as a camera-facing one. A camera-facing quad would lean back and **sink into walls behind the character** (a classic bug).
    - **Normals** point straight up, so sprites are lit like the ground.
    - **Material:** alpha mask 0.5, double-sided, `NoFrustumCulling`, `NotShadowCaster`. Add a soft radial-gradient blob shadow on the ground instead.
- **3.4 Directions, mirroring and animation.**
  - **Seen-from direction:**
    - `view_direction(facing, camera_yaw) -> Dir8` gives how the unit is seen from the camera: S = facing the camera, N = seen from behind, E = facing screen-right.
    - `Views::strip(view) -> (strip, mirrored)` maps that to a strip; east-side views are mirrors of west-side ones.
  - **Animation:**
    - `SpriteAnimation { name, frame, elapsed, finished, speed }`;
    - fps and looping come from the sheet;
    - an animation missing from the sheet counts as instantly finished.
  - **Locomotion:**
    - pick "walk" when the unit moved this step, otherwise its rest animation ("idle", or "stance" when engaged);
    - one-off animations (attack, hurt) hand back when finished;
    - "dead" stays.
- **3.5 Layered characters.** RO characters are a body plus a separate head (and later a weapon) sheet.
  - The head hangs from the body frame's **head anchor**: px right of the body's centre of mass (mirrored on the east side) and px below the frame's top.
  - The head's own sheet uses `pivot: FromTop(px)`, the neck point.
  - The head layer's `row_offset` picks the hairstyle; the H key cycles all 19.
- **Done when:** the character looks correct from all 8 camera angles while walking in all 8 directions, and editing `fps` in the RON hot-reloads.

### Phase 4 (M3): Input and 8-way movement
- **Requirements:**
  - **Actions:** use `leafwing-input-manager` actions so gameplay never reads raw keys. The bindings:

    | Action | Keyboard / mouse | Gamepad |
    |---|---|---|
    | Move | WASD, arrow keys | D-pad, left stick |
    | Aim | — | right stick |
    | Attack | — | A |
    | TargetPrev / TargetNext | — | L1 / R1 |
    | ClearTarget | Esc | B |
    | CameraLeft / CameraRight | Q / E (right-drag turns freely) | L2 / R2 |
    | Interact (talk / loot) | F | X |
    | Inventory | I | Y |
    | ToggleAutoLoot | L | Select |
    | Status / SkillList (Phase 14) | C / K | — |
    | Sit (Phase 14) | Insert, X | left stick press |
    | Hotkey(1–9) (Phase 14) | 1–9 | — |

    Add actions as each phase needs them. The P co-op window (Phase 13) and the debug F-keys read the keyboard directly.

  - **Move intent:** stick → `snap_8` → rotate by the camera's *snapped* yaw, so "up" walks away from the camera along a grid direction.
  - **Fixed time step:** run gameplay in `FixedUpdate`, ordered by system sets `Intent → Movement → Combat`.
    - `SimPosition { current, previous }` holds the position.
    - The `Transform` is interpolated with `overstep_fraction` after the fixed loop.
  - **Collision:**
    - circle (radius 0.35) against blocked cells;
    - resolve X and Z separately so the player **slides along walls**;
    - units don't collide with each other (like RO).
  - **Speed** is 6 cells/s.
  - **F2 overlay:** draws the grid and blocked cells with gizmos.
- **Concepts:** system sets and ordering, `Time<Fixed>`, components with `#[require(...)]`.
- **Done when:** movement works in 8 directions with keyboard and gamepad. The player slides along walls, can't squeeze through a diagonal gap between two crates, and the sprite faces the right way.

### Phase 5 (M4): Monsters and AI
- **Requirements:**
  - `.mob.ron` asset loader (section 6.3) and `Spawner { mob, count, center, radius, respawn_secs }`, which keeps its area populated with a respawn delay.
  - AI brain in `FixedUpdate`:
    - `Idle` for a random 0.5–3 s, then `Wander` to a random walkable cell within the spawner radius.
    - **Aggressive** monsters `Chase` the player within `view_range` (8 cells). **Passive** ones chase only once hit.
    - Chasers re-path every 0.5 s.
    - Chasers claim **different cells** around the target, so they surround instead of stacking.
    - Beyond a 14-cell leash, or when the player dies, they `Return` home.
  - Death: play "dead", then despawn.
  - Debug keys: F4 spawns a monster near the player, F5 kills all, F7 freezes the AI. F2 draws AI paths, states and aggro radii.
- **Done when:** passive Drops wander inside their area, aggressive ones chase around obstacles and walk home, and dead ones respawn.

### Phase 6 (M5): Targeting
- **Controller:**
  - the right stick aims an invisible **45° cone** (half angle 22.5°, range 12 cells) from the player;
  - the nearest monster whose circle touches the cone becomes the target;
  - the current target is kept while it stays inside the cone;
  - **L1/R1** cycle through the monsters in the cone, near to far and wrapping, using the last aim direction after the stick is released;
  - **A** starts the attack on the target, or on the nearest monster in front if none is selected;
  - a target is dropped beyond 15 cells, on death, or with B/Esc.
- **Visual aids:**
  - a **white ring** under the chosen target, turning **red** once attacking;
  - a **ring around the player with an arrow** pointing along the aim; it fades out about 1.2 s after the last input.
- **Mouse:**
  - hovering a monster shows a faint ring. To test hover, project the sprite quad's 4 corners to the screen and check if the cursor is inside.
  - **Clicking targets and attacks** (RO style).
- A **target frame** at the top of the screen shows name, level and HP.
- **Concepts:** pure geometry in `cone.rs` with tests (cone vs circle, point in quad), `Resource`s for hover state.
- **Done when:** cycling order is predictable and tested, and mouse and controller both work.

### Phase 7 (M6): Combat and feedback
- **7.1 The attack loop:**
  - An `AttackOrder` paths the player into **melee range 1.45 cells**, with 0.3 hysteresis so it doesn't flicker in and out of range.
  - In range, the player faces the target and switches the rest animation to "stance". (Phase 15 turns this into a combat stance that times out.)
  - A **swing**:
    - restarts "attack" at speed `max(1, anim_length / attack_delay)`;
    - deals damage at the sheet's `hit_frame`;
    - starts a cooldown equal to `attack_delay`.
  - **Movement is locked until the attack animation finishes.** The move stick cancels the order between swings.
  - Passive monsters retaliate.
  - **Deaths:**
    - monsters play "dead" and their spawner replaces them later;
    - the player becomes `Dead` for 3 s, then respawns at the level spawn with half HP.
  - The player regenerates `max/40` HP every 4 s.
  - Stats edited live in the F1 inspector update ATK, HIT, FLEE, ASPD and max HP.
- **7.2 Damage numbers** (bitmap font atlas: digits 0–9, then K and M):
  - **Abbreviations:** 100,000+ shows as `125K`; 10,000,000+ shows as `12M`.
  - **Start point:** the middle of the top edge of the target's sprite.
  - **Flight:** an RO-style arc lasting 1.1 s:
    - screen offset `x = drift·t` (±45 px/s, alternating sides);
    - `y = −170·t + ½·380·t²` (screen y points down);
    - scale shrinks from 1 to 0.4;
    - alpha fades out after 0.35 s.
  - **Colours:** white for damage dealt, red for damage taken, yellow and bigger for crits; "Miss" is text.
- **7.3 HP bars and names.** HP bars sit under units: always for the player, for monsters once hurt. Name labels sit below the feet.
- **Concepts:** messages (Bevy 0.19's buffered events: `Message`, `MessageWriter`, `MessageReader`), UI nodes positioned with `world_to_viewport`, `UiTransform`.
- **Done when:** you can kill a Drops and die to Angry Drops. Hits per second match the ASPD formula.

### Phase 8: The sprite location editor (head and weapon placement)
Ripped sheets don't include RO's `.act` anchor data, so the head and weapon positions per frame must be authored.
- **Requirements:**
  - **Attach keys:** per animation → per view strip → per frame, store `AttachKey { x, y, frame: Option<col>, flip, behind }` in `<body>.heads.ron` and `<body>.weapons.ron` next to the body sheet.
    - Heads fall back to the sheet's head anchor.
    - Weapons show **only on keyed frames that pick an image** (RO shows daggers while attacking).
  - **Weapon layer:** a third sprite layer, mirrored with the body (XOR the key's `flip`), drawn in front of the body or behind it when `behind`.
  - **In-game editor** (egui):
    - F9 edits heads, F10 edits weapons, Tab switches part;
    - it freezes the player in the chosen animation, view and frame;
    - arrows nudge 1 px (Shift: 5 px), and dragging with the mouse moves in whole pixels;
    - thumbnails pick the image, with "Copy previous frame" and "Fill whole view" buttons;
    - Save writes the RON, rounded to 0.1 px.
- **Concepts:** `BTreeMap` for stable file output, serde `skip_serializing_if`, egui widgets, `Assets::get_mut`.
- **Done when:** the head sits on the neck in attack, hurt and death frames, and the dagger follows the hand.

### Phase 9 (M7): Looting and inventory
- **Requirements:**
  - **Data:**
    - items are `assets/items/<id>.item.ron` (name, 24×24 icon, weight, description);
    - monsters list `drops: [(item: "jellopy", chance: 7000)]`.
  - **On death:** an **observer** on `Add<Dying>` rolls the table.
  - **Ground items:**
    - each drop pops out of the corpse in a 0.45 s arc (peak 1.1) onto a walkable cell next to it;
    - it lies there 60 s and blinks during the last 5 s;
    - icons are upright billboards at 32 px per unit.
  - **Picking up:**
    - **click** an item to walk over and take it; hovering shows "Jellopy: 1 ea.";
    - or press **F / pad X** to take the nearest item within 8 cells;
    - items within 1.5 cells are taken on the spot;
    - moving or attacking cancels the walk.
  - **Auto-loot** (L, or a button in the inventory window) sends drops straight to the bag. Items too heavy stay on the ground.
  - **Inventory window** (I / pad Y), built with Bevy UI:
    - a 6×4 grid of slots;
    - icons at **exactly 2×** with nearest sampling, so they stay sharp;
    - counts, weight (`used / 2000 + 30·STR`) and tooltips.
  - A **message log** (bottom-left, chat-box style) shows "You got Jellopy x 1" and warnings. Lines fade after 10 s.
  - **F8** simulates 1000 kills per monster and prints counts next to the expected numbers.
- **Concepts:** observers (`On<Add, T>`), `Interaction`, building UI trees, headless tests.
- **Headless tests:** build a bare `App` with `MinimalPlugins + AssetPlugin`, register only the assets and systems needed, spawn a monster and kill it, and assert loot appeared next to the corpse. Also test auto-loot, overweight, and pickup in reach vs walking. Use `world.run_system_once(...)`.
- **Done when:** after killing slimes, inventory counts match the drop rates within noise (checked with F8).

### Phase 10 (M8): Level pipeline and content validation
- **Requirements:**
  - **`.level.ron` levels** (section 6.4):
    - the source is a Blender `.glb`;
    - plus grid, player spawn, spawners, warps and lamps;
    - the Test Field's spawners move out of code into its level file.
  - **Collision from Blender:**
    - objects named `col_*` become blocked cells: every cell whose centre lies inside the box seen from above, for **any rotation** (transform the cell centre into the box's local space);
    - they are hidden in game;
    - a painted `walkmap.png` (one pixel per cell, dark = blocked) can replace them.
  - **Switching levels:**
    - load the level and wait for all its dependencies;
    - fade to black (0.25 s);
    - despawn everything tagged `LevelScoped` (level root, monsters, ground items);
    - build the new level, move the player and snap the camera;
    - fade in (0.45 s).
  - **Warp portals** (RO-style blue glow with spinning rings): stepping on the warp's cell goes to the target level and spawn.
  - **More level tools:**
    - F11 cycles through every level in `assets/levels`;
    - `--level <path>` starts in a level;
    - saving a level's files rebuilds it (hot reload via `AssetEvent::Modified`).
  - **`--validate`** (and a `cargo test`) checks every sprite, monster, item and level file. They must parse, and every referenced file, frame, item, monster and warp target must exist. Hit frames, grid bounds and walkmap size are checked too.
  - **A second level.** You have no Blender file yet, so write a small script that emits a `.glb` the way Blender's exporter would: nearest-filtered textures, `col_` boxes (one rotated 45°), trees and a pond.
- **Concepts:** glTF assets (`Gltf`, `GltfNode`, `GltfMesh`), `Affine3A`, async dependency loading (`recursive_dependency_load_state`), walking a directory tree, test fixtures in a temp folder.
- **Done when:** a new level or monster can be added with **only files in `assets/`**, no code changes.

### Phase 11 (M9): World polish
- **Requirements:**
  - **Occluder fading:** cast lines of sight from the camera to the player's feet, middle and head. Any level mesh they cross (ray vs. its bounding box) gets its own alpha-blended copy of its material and fades to 40%; it fades back when clear.
  - **NPCs:** placed by a level's `npcs` list. Click one, or press Interact (F / pad X) within 2.5 cells, to talk; Interact loots when nobody is near.
  - **RO-style dialogue files:** nodes with lines, then `Next`, `Menu` or `End`, and effects (`Heal`, `Give`, `Warp`).
  - While a conversation is open, movement, attacks and looting wait. Order the systems so the press that closes a conversation can't also attack.
- **Concepts:** system sets and run conditions, change detection on resources, building and rebuilding UI trees.
- **Next: a good moment for Phase 16 (audio).** Combat, loot, levels and NPCs now exist, so every event worth hearing is there. Adding sound now makes the rest of the build much more fun.

### Phase 12 (M10): Elevation
- **Requirements:**
  - **Floor heights:** each cell has four corner heights (like RO's GAT), baked by casting rays down onto `floor_*` triangles.
  - **Units** stand at `height_at(position)`.
  - **Step rule:** a step needs the shared edge heights within `max_step`, so ramps work and cliffs block; use it in movement and A*.
  - **Collision:** `col_` boxes block only floors they overlap in height.
  - **Content:** a plateau with a ramp, and a raised walkway over water.
  - **Point-and-click movement (RO style):** cast a ray from the camera through the cursor and step along it until it dips below the floor, then refine by bisection. A* to that cell; holding the button re-targets a few times a second. Monsters, NPCs and items under the cursor take the click first.
  - **Camera:** right-drag turns the view and tilts the camera; refit the sun's shadow range to the visible ground.
- **Concepts:** barycentric coordinates, spatial bucketing, ray marching, keeping the simulation 2D while rendering in 3D.

> **Order of the last three phases:** the reference build did co-op (13) before levels and skills (14) and weapons (15). Each later phase then has a small "co-op" step. If networking feels too big yet, do 14 and 15 first and add their co-op steps when you reach 13.

### Phase 13 (M11): Co-op multiplayer
The model is the one gacha games like Genshin use: everyone plays in their own world and can open it to friends. One player **hosts**; up to 7 **guests** connect straight to the host's game. No server sits in between. In networking terms this is a *listen server*: peer-to-peer from the players' point of view, but with the host's game in charge (a full peer-to-peer mesh would need every game to agree on every monster, which is much harder).

| | Host's game | Guest's game |
|---|---|---|
| Monsters (AI, HP, death), spawners | runs them | shows them as puppets |
| Hit rolls | rolls every hit | a swing reaching its hit frame asks the host |
| Drops | rolls them; in co-op they always land on the ground | a pickup asks the host; first to ask gets it |
| Level | picks it; the party moves together | its warps ask the host to take the party |
| Own character | moves it | moves it, reports it ~20×/s, keeps its own HP |

- **13.1 Transport** (`net/transport.rs`):
  - A `Link` wraps a `TcpStream` set to **non-blocking** (`set_nonblocking`) with `set_nodelay`, so reading and writing never stall a frame.
  - `send<T: Serialize>` appends a frame to an outgoing buffer: a 4-byte little-endian length, then the `postcard` bytes.
  - `flush` writes as much as the socket takes; `ErrorKind::WouldBlock` means "try again next frame".
  - `receive<T: DeserializeOwned>` reads everything available and returns every *whole* frame. A partial frame waits in the buffer.
  - Safety limits: frames over 1 MB, a backlog over 8 MB, or undecodable bytes close the link.
  - **Done when:** tests on `127.0.0.1:0` show:
    - 200 messages of growing size arrive whole and in order;
    - a hang-up is noticed after the last message is read;
    - garbage closes the link.
- **13.2 Protocol** (`net/protocol.rs`): two enums, `ToHost` and `ToGuest`, with a `VERSION` number that host and guest must share.
  - **Guest → host:** `Hello`, `State`, `Hit`, `Pickup`, `Travel` (later `Gear`).
  - **Host → guests:** `Welcome`, `Refused`, `Joined` / `Left`, `Players` and `Mobs` (20×/s), `MobSpawned` / `MobDied` / `Gone`, `Damage`, `ItemDropped` / `ItemGranted`, `Level` (later `Exp`, `Gear`).
  - Use plain arrays (`[f32; 2]`) for positions, so the format doesn't depend on engine types.
  - **Done when:** every message survives an encode/decode round trip, and one monster's state is 32 bytes or less.
- **13.3 Roles and authority:**
  - A `NetRole { Offline, Host, Guest }` resource, and a `has_authority` run condition (offline or hosting). It gates the AI, the spawners and the drop rolls.
  - On a guest, `resolve_swings` writes a `SwingLanded` message instead of rolling, and a pickup in reach writes a `PickupRequest`.
  - **`NetId`:** offline and hosting, observers on `Add<Mob>` and `Add<GroundItem>` give each a number. Observers on `Add<NetId>` / `Remove<NetId>` keep a map from number to entity.
- **13.4 Host** (`net/host.rs`):
  - `TcpListener::bind(("0.0.0.0", port))`, non-blocking; poll `accept()` each frame.
  - New connections wait in a lobby. A `Hello` with the right version gets a member number, a character in the world, and a `Welcome` with the level, the members, and every monster and item.
  - Guests' messages become Bevy messages, handled in one system:
    - **State** moves their character's puppet.
    - **Hit:** insert a `Swing` with `until_hit: 0` on their character, so the normal combat rules apply (the roll, monsters fighting back, kills and drops).
    - **Pickup:** first come, first served.
    - **Travel:** a `GoToLevel` for everyone.
  - Then broadcast what changed: new monsters and items (`Added<NetId>`), deaths (`Added<Dying>`), removed numbers, `DamageDealt`, level requests, and positions at 20 Hz.
- **13.5 Guest** (`net/guest.rs`):
  - **Connecting:** do it on a background thread (`to_socket_addrs` + `connect_timeout`), and poll `JoinHandle::is_finished()` each frame so the game keeps running.
  - **On Welcome:** despawn your own monsters and items and load the host's level.
  - **Host's monsters:** spawn them as puppets: `spawn_mob` minus `Brain` and `LevelScoped`. Queue spawns whose definition is still loading.
  - **Damage:** apply hits on your own character from `Damage` messages (falling at 0 HP).
  - **Levels:** a `HostChoosesLevel` flag makes your own warps ask the host instead of loading.
- **13.6 Puppets:**
  - **Motion:** a report is a position plus a velocity. The puppet heads for `pos + vel · min(age, 0.25 s)`, so it doesn't stop between reports, and jumps when more than 3 cells off.
  - **Animation:** it travels as an index plus a **swing counter**, so back-to-back attacks replay even though the name never changes. One-off animations (hurt, dead, sit) play on the change.
- **13.7 Co-op window** (P, egui):
  - your name, "Open my world" (port 7777), "Join" (address), and the party list with HP and levels;
  - show this PC's LAN address: "connecting" a UDP socket to any address sends nothing but reveals the local IP;
  - disable the player's `ActionState` while typing, so typing a name doesn't walk around.
- **13.8 The party travels together:** the host simulates one level at a time, so any member's warp moves everyone. Running several levels at once (like RO's map servers) is a bigger step for later.
- **Concepts:** `std::net`, `std::io` error kinds, generics with serde bounds, threads, versioned messages, authority, run conditions, generic observers (`number_new::<Mob>`).
- **Testing:**
  - Run two copies on one PC:

    ```bash
    cargo dev -- --host
    ```
    ```bash
    cargo dev -- --join 127.0.0.1 --name Two
    ```
  - Scripted captures work in both copies at once. Compare their logs.
  - Running the `.exe` directly needs `BEVY_ASSET_ROOT` set to the project folder.
- **Done when:**
  - the guest sees the host's monsters where the host has them, fights them (the host rolls), and picks up drops;
  - both see each other move and fight;
  - a warp moves both;
  - closing either side is handled cleanly.

### Phase 14 (M12): Levels, stats, EXP and Novice skills
- **14.1 Pure rules first** (`progression/tables.rs`, `progression/mod.rs`), all with unit tests:
  - **EXP tables:** RO pre-renewal's base table (98 entries, level 1→2 needs 9) and the Novice job table (`10, 18, 28, 40, 91, 151, 205, 268, 340`).
  - **Progress:** `Progress { job, job_level, base_exp, job_exp, status_points, skill_points }`. The base level stays `Stats::level`, so every formula already uses it.
  - **Gaining EXP:** `gain(&mut stats, base, job)` gives **at most one level of each kind** per gain; the excess stops one point short of the next level (RO's rule).
  - **Points:** a base level gives `floor((level−1)/5) + 3` status points, a job level one skill point. New characters start with 48 status points.
  - **Raising stats:** `raise(stat)` costs `floor((value−1)/10) + 2` points, up to 99.
  - **Sharing EXP:** `exp_shares(hits, base, job)`:
    - each attacker's share is proportional to its damage;
    - +10% per extra attacker (up to six attackers);
    - anyone who did damage gets at least 1;
    - misses don't count as attackers.
- **14.2 Wiring:**
  - Monsters get `exp: (base, job)` in their `.mob.ron`, and a `HitBy` damage log that `resolve_swings` fills.
  - An observer on `Add<Dying>` (authority only) writes `ExpEarned` messages. The player's game takes in its own; a base level restores HP and SP.
  - In co-op the host forwards guests' shares (`ToGuest::Exp`).
- **14.3 SP and regeneration:**
  - max SP = `(10 + level) · (1 + INT/100)`;
  - SP regen every 8 s: `1 + maxSP/100 + INT/6`;
  - HP regen every 4 s;
  - sitting doubles both.
- **14.4 Novice skills** (`skills/`):
  - **Data:** a `SkillId` enum, a `SKILLS` table (name, max level, passive/active, SP, how it's learned), and a `Skills` component holding levels in an array indexed by the enum.
  - **Basic Skill** (9 levels, skill points): level 3 lets you sit (Insert / X).
  - **First Aid:** a quest skill taught by the Healer. 3 SP to heal 5 HP, shown as a green number.
  - **Play Dead:** taught by the Guide, 5 SP.
    - A `PlayingDead` component keeps the character out of the AI's target list and out of hit targets.
    - A `hold_pose` system between the intent and movement steps cancels moves and orders. While sitting, any move stands you up.
  - **Dialogue:** a new effect, `Learn("skill_id")`; `--validate` checks the id.
- **14.5 UI** (Bevy UI, one shared panel style):
  - **Info box** (top left): name, job, HP, SP, and base and job level with EXP %.
  - **Status window** (C): stats with [+] and its cost, derived ATK / DEF / HIT / FLEE / CRIT / ASPD.
  - **Skill window** (K), and a **hotbar** on keys 1–9: one leafwing action `Hotkey(u8)` per slot. Learned active skills fill it.
  - **Level-up effect:** golden rings rise, a light flashes, and a "Level Up!" banner floats over the head.
- **14.6 Co-op:** reports carry base and job level, so party members see each other's level-ups. Play Dead counts as "dead" for the host's monsters.
- **Concepts:** `const` tables, enums as indices, `ParamSet` (several `&mut Text` queries in one system), `Local<T>`, run conditions, observers writing messages.
- **Done when:**
  - killing slimes levels you up with the effect, and status points raise stats in C;
  - Basic Skill 3 lets you sit;
  - First Aid heals, and Play Dead makes attacking Devilings give up;
  - a co-op guest gets its share of a shared kill.

### Phase 15 (M13): Weapon types, equipment and the combat stance
- **15.1 Refactor the formulas** (keep Phase 1's tests passing):
  - Add `WeaponKind { Unarmed, Dagger, Sword, Rod, Bow }`, `Size { Small, Medium, Large }` and `Weapon { kind, atk }`.
  - `Combatant` gains `weapon`, `size` and `range`, and `Combatant::for_player(&Stats, Option<Weapon>)` replaces `from_stats`.
  - Each kind has a base ASPD and a **size modifier table**; RO's daggers do 100 / 75 / 50% to small / medium / large.
  - A bow reaches 5 cells and takes its status ATK from DEX: `DEX + (DEX/10)² + STR/5 + LUK/5`.
  - `reach(already_in_reach)` replaces the fixed melee range for the player.
  - Monsters get a `size` in their `.mob.ron`.
- **15.2 Weapons are items** (section 6.3):
  - An `Equipment` component holds the weapon item. Double-click it in the bag to equip it, or the equipped one (marked "E") to put it away.
  - Recompute the player's `Combatant` from stats and weapon every tick with `set_if_neq`; it also catches items that finish loading late.
  - New characters start with a Knife. An NPC (the Blacksmith) hands out test weapons.
- **15.3 Looks:**
  - **Weapon layer:** it follows `Equipment`. A layer keeps the material of the sheet it first drew, so **spawn a new layer** when the sheet changes instead of editing the old one.
  - **Attack animations:** each kind has its own body animation (`attack`, `attack_sword`, `attack_rod`, `attack_bow`), so each has its own weapon placement (F10).
  - **Weapon looks:** a weapon item may carry a `look` (body and head sheets) worn while it's in hand. A bow makes its holder a male Archer, whose bow-drawing attack the bow images were drawn for. A `BaseLook` component restores the character's own look; the hairstyle row carries over (modulo the new sheet's row count).
- **15.4 Bows:**
  - The player stops at range.
  - An `Arrow` entity leaves on the release frame and flies to the (moving) target.
  - The hit lands on arrival: `until_hit = release + distance / arrow speed`.
- **15.5 Combat stance:**
  - **Timer:** a `CombatStance { remaining }` timer, reset to 5 s while engaged, swinging, mid-attack, or hitting or being hit (read `DamageDealt`).
  - **Rest pose:** while it runs, the rest animation is "stance"; afterwards it's "idle". Walking still shows the walk.
  - **Off:** sitting, lying dead or playing dead drop the stance.
  - Test it headless with `TimeUpdateStrategy::ManualDuration`.
- **15.6 Sprite work for new sheets:**
  - **Labels:** slice with a "drop ink" option that ignores pieces drawn in black (labels like "Female" and weapon names).
  - **Split images:** some bows are drawn in two halves; join them with `merge` rectangles in the sheet's `.slice.json`.
  - **Icons:** cut 24×24 inventory icons from the weapon sheets.
  - **Placement:** seed it from the pixels (the leading fist for the bow, the top of the torso for the head), then fine-tune in the editor.
- **15.7 Co-op:**
  - guests send `Gear` (stats, `Combatant`, weapon item path), so the host rolls their hits with the right weapon and reach;
  - the host shares every member's weapon, so everyone sees everyone's.
- **Concepts:** refactoring with tests, data-driven enums from RON, `Option` chains, change detection, entity hierarchy edits.
- **Done when:**
  - each weapon fights and looks different;
  - a bow kills from range with a visible arrow;
  - after a fight the player stays on guard for 5 s, then relaxes;
  - a co-op guest's bow hits at bow strength.

### Phase 16 (M14): Audio
**When:** any time after Phase 10. Best right after Phase 11, so don't wait for the end. Whatever later phase is already done, wire its events in too: skills, level-ups, weapons, co-op.

A game without sound feels dead. There are four layers:
- **background music (BGM)** per level;
- **ambience** (wind, birds, water, a warp portal's hum);
- **effects** (swings and hits per weapon type, skills, pickups, level-up, UI clicks);
- **monster sounds** (attack, hurt, death, the odd idle noise).

- **Files:**
  - **Format:** use **OGG Vorbis**. Bevy's default `audio` feature decodes only OGG; WAV, MP3 and FLAC need the `wav` / `mp3` / `flac` features (or `audio-all-formats`).
  - **Channels:** mono for positional effects, stereo for music and ambience. Even out the loudness of the files before importing.
  - **Where to get them:** RO's own music and sounds belong to Gravity: fine for private learning, not for sharing. Free options: Kenney's audio packs (CC0), OpenGameArt and Freesound. Check each file's license; CC-BY needs credit. Keep a `CREDITS.md`.
  - **Layout:** put them under `assets/audio/` (`bgm/`, `ambience/`, `sfx/`, `mobs/`, `ui/`).
- **16.1 Playing sounds and a mixer:**
  - **One-shot effect:** spawn an entity with `AudioPlayer::new(handle)` and `PlaybackSettings::DESPAWN`; it removes itself when done.
  - **Music:** `PlaybackSettings::LOOP`.
  - **Volumes:** an `AudioSettings` resource with master, music, ambience, effects and UI volumes, exposed as sliders in the F3 panel or an options window.
    - Apply them when spawning a sound (`PlaybackSettings { volume: Volume::Linear(v), .. }`).
    - For sounds already playing, go through their `AudioSink` (`AudioSinkPlayback::set_volume`). Changing `PlaybackSettings` after the sound starts does nothing.
    - `GlobalVolume` is the master volume.
- **16.2 Sounds are data, not code.** Add optional fields with `#[serde(default)]` (formats in section 6.3 and 6.4):
  - levels: `music`, `ambience` and positioned `emitters` (a fountain, the warp hum);
  - monsters: `sounds: (attack, hurt, die, idle)`;
  - weapon items: `sounds: (swing, hit)`, with a default per `WeaponKind` (dagger swish, sword slash, rod thump, bow twang plus an arrow hit);
  - skills: a sound per skill.

  Preload everything a level needs into a `SoundBank` resource (`Handle<AudioSource>`s), so the first play isn't late. Extend `--validate` to check every sound path.
- **16.3 Music:** each level has its BGM.
  - On a level change, fade the music out with the screen fade and the next track in. Fade by changing the music's `AudioSink` volume over time.
  - If the next level uses the same file, keep it playing.
  - The music entity must not be `LevelScoped`, or a level rebuild cuts it.
- **16.4 Event-driven effects.** Keep audio out of gameplay systems: an `audio` module only *reads* messages and components, and plays sounds:

  | Event | Sound |
  |---|---|
  | swing started (the attack animation restarts) | the weapon's swing, timed to the hit frame |
  | `DamageDealt` | the weapon's hit; a different sound for a crit or a miss |
  | `Dying` added | the monster's death cry |
  | a monster getting hurt | its hurt sound |
  | pickup, `ItemGranted`, `ToggleEquip` | pickup and equip sounds |
  | `LeveledUp` | the level-up jingle |
  | `Healed`, a skill used | the skill's sound |
  | "Not enough SP" | a short buzz |
  | a warp taken, a dialogue opened | a whoosh, a page sound |
  | a UI button pressed | a click |

  **Bonus:** in co-op, guests already receive these events (`DamageDealt`, `MobDied`, the puppets' swing counter), so they hear the same fight without any new network messages.
- **16.5 Positional sound:**
  - Put a `SpatialListener` at the player, turned like the camera, so left and right match the screen.
  - Give positional sounds `spatial: true` and a `Transform` at their source.
  - Bevy's spatial audio is only stereo panning. Add your own distance falloff (scale the volume, silent beyond about 20 cells), and skip sounds far off-screen.
- **16.6 Footsteps from animation frames:**
  - Let a `.sprite.ron` animation list sound events (`events: [(frame: 2, sound: "step"), (frame: 6, sound: "step")]`), fired as the animation passes those frames.
  - Monsters' wing flaps and slime squelches work the same way.
  - **Stretch:** step sounds by floor type (grass, stone, wood).
- **16.7 Keep it from getting repetitive or loud:**
  - pick randomly from a few variants;
  - vary the pitch by about ±5% (`PlaybackSettings::speed`);
  - limit how many copies of one sound start within 0.1 s;
  - optionally lower the music during dialogue.
- **Concepts:**
  - asset handles and preloading;
  - traits (`AudioSinkPlayback`);
  - messages as a decoupling layer;
  - optional serde fields;
  - the RNG for variety.
- **Testing:**
  - **Headless:** write a `DamageDealt` message and assert that an entity with the right `AudioPlayer` handle was spawned. No sound device is needed: check components, not speakers.
  - **Scripted captures:** add a `--mute` flag for them.
- **Done when:**
  - every level has its music and ambience, crossfading on warps;
  - every swing, hit, miss, death, pickup, skill and level-up makes a sound;
  - positional sounds pan with the camera and fade with distance;
  - the volume sliders work;
  - a co-op guest hears the same fight as the host.

### The living world (Phases 17–22): beyond RO
RO's NPCs never move and its weather is only decoration. These phases add a world that runs on its own clock: NPCs with daily routines and dialogue that fits what they're doing, NPCs that can be hurt and fight back, and weather and world events that change the map and start quests. Guild Wars 2's dynamic events and Stardew Valley's schedules are the models. Four systems feed each other:
```
Clock ──► routines, lighting, weather changes
Weather ──► visuals, monster spawns, NPC behaviour, event triggers
Events ──► world state (bridge closed) ──► map changes, routines, dialogue, quests
Monsters ◄─► NPCs (factions) ──► "NPC in danger" can start an event
```
- **Order:** saving first, then clock → routines → NPC combat → weather → events. Each phase ends playable.
- **Testbed:** the Training Area, which already has the river, the bridge and the castle. Grow one NPC through every phase: the **Bridge Keeper**. By Phase 22 he:
  - patrols by day and sleeps at night;
  - fights Drops that reach him;
  - shelters from the rain;
  - and a storm event can close his bridge until you rebuild it.
- **Keep RO's feel:**
  - events are optional and happen near you;
  - only player damage earns EXP;
  - important NPCs are never lost for good;
  - nothing escalates on a map with no player on it.
- **Co-op, for all six phases:** the host (or an offline game: `has_authority`) decides everything: clock, weather, NPC behaviour and HP, events. Guests receive it, the way they receive monsters today.

### Phase 17 (M15): Saving
**Why first:** a broken bridge that comes back on restart isn't a world. Today nothing is saved: level, bag and stats vanish on exit.
- **17.1 What to save:** a `SaveFile` struct with a `version`, the character and the world.
  - **The character:** name, hair, `Stats`, `Progress`, `Skills`, the bag and equipment, the hotbar, and the current level and cell.
  - **The world:** world state flags, the clock, active events (empty until Phase 22).
  - **Items as ids** (`"knife"`), not `Handle`s: handles only exist while the game runs. Load the handles again from the ids.
- **17.2 Format and place:**
  - **Format:** RON through serde (`#[derive(Serialize, Deserialize)]`), pretty-printed so you can read and edit it.
  - **Place:** one file per character in the user's data folder (`%APPDATA%\ecs_ro\saves\` on Windows, found with `std::env::var("APPDATA")`), not in `assets/`.
  - **Never lose a save:** write `name.ron.tmp`, then rename it over the old file, so a crash mid-write leaves the old save intact. Keep the previous save as `.bak`.
  - **Versions:** `#[serde(default)]` on new fields lets old saves load. Bump `version` when a field changes meaning, and convert old saves in code.
- **17.3 When:**
  - **Saving:** on a level change, on a level-up, every 60 s, and on exit (the `AppExit` message).
  - **Loading:** at startup, from a character list (or `--character <name>`).
- **17.4 Errors:** a `SaveError` enum (`Io`, `Parse`, `TooNew(version)`) with `Display` and `From<io::Error>`. The save functions return `Result<_, SaveError>` and use `?`. A broken save shows a message and loads the backup, never a panic.
- **17.5 Co-op:** the world belongs to the host's save. A guest saves only its character; it keeps the EXP and loot earned in someone else's world, as in GW2.
- **Concepts:** serde derives, `Result` and `?`, custom error enums, `From` conversions, file I/O, versioned data.
- **Testing:**
  - save → load → equal (round trip);
  - a save written before a field existed still loads;
  - a save with a newer `version` is refused cleanly.
- **Done when:**
  - quit at level 5, sword in hand, in the Training Area; start again and you're there, at level 5, sword in hand;
  - a save file broken by hand loads the backup.

### Phase 18 (M16): World clock, day and night
- **18.1 Game time:**
  - **The clock:** a `WorldClock` resource (`day`, and `minute` from 0 to 1439), advanced in `FixedUpdate` by the authority.
  - **Day length:** about 48 real minutes per game day (a game minute every 2 real seconds). A session sees a dawn and a night, and routines are slow enough to notice. Add a debug key to fast-forward.
  - **Times as data:** a `GameTime` newtype for `"06:30"`, with `FromStr` (to read it from RON), `Display` and `Ord`.
  - **Ranges cross midnight:** 21:00–06:00 is one range.
- **18.2 Light:**
  - **The sun** rises in the east and sets in the west, warm at dawn and dusk.
  - **Ambient light** turns bluer and dimmer at night.
  - **Keyframes:** a small table (time → sun colour, brightness, ambient, fog colour), interpolated with `lerp` between neighbouring keys.
  - **Applying it:** blend it over `LookSettings` as a separate layer, so F3 edits still work.
  - **Lamps** (`Lamp`) light up at dusk.
- **18.3 Messages:** `HourChanged` and `DayPhaseChanged { phase: Dawn | Day | Dusk | Night }`, so later systems (routines, spawns, weather) react without checking the clock every frame.
- **18.4 Spawns:** a spawner can list `times: [Night]`, for example a Deviling that only comes out after dark.
- **18.5 Co-op:** the host sends the clock in `Welcome` and every few seconds; guests advance their copy in between.
- **Concepts:** newtypes, trait impls (`FromStr`, `Display`, `Ord`), modular arithmetic, keyframe interpolation, messages.
- **Done when:**
  - the sun crosses the sky in 48 minutes;
  - the castle lamps light at dusk;
  - a night-only monster appears after dark;
  - a guest sees the same time as the host.

### Phase 19 (M17): NPC routines and living dialogue
- **19.1 Places:** named cells in the `.level.ron`, so schedules survive map edits:
  ```ron
  places: { "gate": (0, -28), "bridge_n": (0, -7), "tavern": (5, 20) }
  ```
  `--validate` checks that every place is walkable and that A* finds a path between consecutive route points.
- **19.2 Schedules** (`assets/npcs/<id>.schedule.ron`; the level's NPC entry names it):
  ```ron
  blocks: [
      (from: "06:00", activity: Patrol(route: ["gate", "bridge_n", "bridge_s"]), talk: "day"),
      (from: "12:00", activity: At(place: "tavern", pose: Sit), talk: "lunch"),
      (from: "21:00", activity: At(place: "gatehouse", pose: Sleep), talk: "asleep"),
  ],
  weather: { Rain: [(from: "06:00", activity: At(place: "gate_door"), talk: "rain")] },
  ```
  - **Activities** are an enum carrying data: `At { place, pose }`, `Patrol { route }`, `Wander { place, radius }`, `Work { place, animation }`.
  - **Poses** use animations the sheets already have: idle, walk and sit. Sleep is a lying pose (the dead frames); work loops the attack at an anvil.
- **19.3 Moving:**
  - NPCs get `Mover` and `SimPosition`, and walk like monsters. An intent system (in `SimSystems::Intent`) follows A* paths between route points.
  - Talking to the player pauses the routine; afterwards the NPC turns back and carries on.
- **19.4 Catching up:** only the current level runs. When a level loads (or the clock jumps), place each NPC where its schedule says it is now: which block, and how far along its route. Nothing is simulated off-screen.
- **19.5 Behaviour priority:** each tick a `Behaviour` state is picked from the highest active need: downed > flee or fight (Phase 20) > talking > event role (Phase 22) > schedule. Hand-written, like `BrainState` in `mobs/ai.rs`; no behaviour-tree crate needed.
- **19.6 Dialogue conditions:** `start` becomes a list. The first match wins, and the last entry is the fallback:
  ```ron
  start: [
      (when: (activity: "sleep"), node: "asleep"),
      (when: (weather: Rain), node: "rain"),
      (when: (time: ("18:00", "21:00")), node: "evening"),
      (when: (flag: ("bridge", "Closed")), node: "bridge_out"),
      (node: "hello"),
  ],
  ```
  - **The `Condition` enum** has variants like `All(Vec<Condition>)`, `Any(..)` and `Not(Box<Condition>)`. That makes it a recursive enum, which needs `Box`.
  - **Evaluating:** one `fn holds(&self, ctx: &Context) -> bool`. Events reuse the same type in Phase 22.
  - **Checking:** unknown flag names fail `--validate`.
- **19.7 Barks:** one-line speech bubbles over an NPC when a player passes within 4 cells, at most once every 30 s per NPC.
  - They're picked from pools by activity, time and weather: `barks: { "patrol": ["Quiet day on the river.", ...], "rain": [...] }`.
  - They're cheap, and they do most of the work of making NPCs feel alive.
- **19.8 Co-op:** NPCs get a `NetId`, and the host sends their states the way it sends monster states: position, facing, activity, animation.
- **Concepts:** enums with data, recursive enums and `Box`, pattern matching, an asset loader for a new file type, `HashMap` / `BTreeMap`, state machines with priorities.
- **Done when:**
  - the Bridge Keeper patrols by day, eats at noon and sleeps at night;
  - after a warp away and back, he's where his schedule says;
  - his greeting changes with the time, his activity and the rain;
  - he mutters something as you walk past.

### Phase 20 (M18): NPCs that get hurt and fight back
- **20.1 Factions:** a `Faction` component (`Player`, `Townsfolk`, `Guard`, `Monster`) and a hostility table (a `const` 2D array or a `match`).
  - The monster AI's target query, `Or<(With<Player>, With<RemotePlayer>)>` in `mobs/ai.rs` today, becomes "the nearest enemy that has health".
  - A Deviling crossing a villager's route attacks the villager.
- **20.2 NPC stats:**
  - NPC entries get `combat: Some((level, hp, atk, def, aspd, skills: [...]))`.
  - From that they get `Health` and a `Combatant` built like a monster's, and they use the existing swings, hits and damage numbers.
- **20.3 Roles** (behaviour from 19.5):
  - **Guard:** fights enemies within a leash of its post or route, then returns.
  - **Civilian:** runs to a safe place and shouts "Help!" (a bark, a message log line, and a marker over its head).
  - **Skilled:** fights with its trade. The Healer heals allies with First Aid; the Blacksmith hits hard.
- **20.4 Downed, not dead (GW2):** named NPCs at 0 HP lie down (`Downed`).
  - A player standing next to one and holding Interact for 3 s revives it; otherwise it gets up at dawn.
  - While it's down, its shop, quests and normal dialogue are unavailable; talking to it only gets a groan.
  - Unnamed villagers can die; new ones arrive the next morning.
- **20.5 Keeping RO's feel:**
  - **EXP:** only player damage earns EXP. `exp_shares` already counts only attackers who did damage; drop the NPCs' shares instead of handing them to players.
  - **Grinding spots:** guards never leave their leash, so they can't clear your spot.
  - **Monster trains** (dragging monsters into town, a known RO grief): a town zone where monsters lose interest and walk home.
- **20.6 Co-op:** NPC HP and `Downed` go into the NPC state, and the host rolls hits on NPCs like every other hit.
- **Concepts:** turning a hard-coded query filter into data, `const` tables, reusing components across kinds of entities, headless combat tests.
- **Done when:**
  - a Deviling that wanders onto the keeper's route attacks him, and he fights back with a staff;
  - a villager runs away shouting;
  - a downed keeper can be revived, or gets up at dawn;
  - a guard never chases past its leash;
  - your EXP from a kill he helped with is the same as if he hadn't.

### Phase 21 (M19): Weather
- **21.1 State machine:** each level lists its weathers, for example `weather: [(kind: Clear, weight: 6), (kind: Rain, weight: 3), (kind: Storm, weight: 1)]`, with a duration range.
  - **Changes:** each change rolls the next weather with `GameRng` (a weighted choice). A desert uses Clear / Windy / Sandstorm.
  - **Transitions:** blend over about 20 s, an `intensity` going from 0 to 1.
- **21.2 Visuals:**
  - **Particles:** Bevy has no built-in particle system. Rain is a few thousand short streaks in a box around the camera; sand is drifting specks. Each is one mesh and one draw call, moved in the vertex shader or each frame. (Or use a particle crate, after checking that it supports your Bevy version.)
  - **Look:** another layer blended over `LookSettings`, like the time of day. Rain brings nearer, greyer fog; sand brings orange fog; both dim the sun and flatten the ambient light.
  - **Wind:** the grass's sway strength is already a shader parameter (`CurveExtension::params.y` for `sway_*` materials). Scale it with the wind.
  - **Wet ground:** lower the roughness of ground materials while it rains, for a cheap shine.
- **21.3 Gameplay:**
  - **Spawns by weather:** `spawners: [(mob: "drops", weather: [Rain], ...)]`.
  - **Sandstorms** shorten monsters' aggro range and the player's view.
  - **NPCs** switch to their `weather:` schedules (Phase 19).
  - **Element bonuses** (rain strengthening Water attacks) need RO's element system first.
- **21.4 Audio:** rain and wind ambience (Phase 16), their volume following the intensity.
- **21.5 Co-op:** the host sends `Weather { kind, intensity }` when it changes; guests blend locally.
- **Concepts:** weighted random choice, blending with `lerp`, building a mesh in code, shader uniforms, data-driven spawns.
- **Done when:** rain rolls over the Training Area on its own:
  - the grass leans harder in the wind;
  - extra Drops appear by the river;
  - the keeper shelters at the gate;
  - a guest sees the same storm.

### Phase 22 (M20): World state, events and quests
- **22.1 World state:** a `WorldState` resource of named values, for example `dam: Intact | Cracked | Broken | Repaired` or `bridge: Open | Closed`.
  - It's saved (Phase 17), sent to guests, and readable by every `Condition`.
  - A `WorldChanged { key }` message goes out on every change.
- **22.2 Map variants:** objects in the `.glb` named with a state (`state_bridge_closed_*`, `state_bridge_open_*`) are shown or hidden by the world state.
  - Their `floor_*` and `col_*` parts are baked into the walk grid again, only for the cells they cover (run `bake_heights` / `bake_boxes` on those cells), so a closed bridge really blocks.
  - Anyone standing on a cell that becomes blocked moves to the nearest open one.
- **22.3 Events** (`assets/events/<id>.event.ron`):
  ```ron
  trigger: (when: All([(weather: Storm), (flag: ("bridge", "Open"))]), chance_per_hour: 0.5, level: "training_area"),
  stages: [
      (goal: Defend(npc: "Bridge Keeper", seconds: 120), say: "Keep the Drops off the keeper!"),
      (goal: Collect(item: "plank", count: 10, shared: true)),
  ],
  success: [Reward(exp: 300, item: "repair_badge")],
  failure: [SetFlag("bridge", "Closed"), StartEvent("rebuild_the_bridge")],
  ```
  - **Director:** checks the triggers once per game minute. One or two events per map at most, with a cooldown per event.
  - **Goals** are an enum: `Defend`, `Kill { mob, count }`, `Collect`, `Escort { npc, route }`, `Survive { seconds }`. Each goal listens to messages that already exist (`Dying`, pickups, an NPC getting `Downed`), so the combat code needs no special cases.
  - **Joining:** there's no accept button. Anyone within about 15 cells takes part.
  - **Rewards:** contribution is damage dealt in the event plus objective actions, the same idea as `exp_shares`. Rewards come in gold, silver and bronze tiers.
  - **Chains:** an outcome can `StartEvent` the next event. Failure creates new content (a rebuild quest) instead of only punishing.
  - **Absent players:** an event only escalates while a player is on its map; otherwise it waits, or ends without consequences.
- **22.4 Quests:** a `Quests` component (quest id → stage), saved with the character.
  - **Dialogue** gains the effects `StartQuest`, `AdvanceQuest` and `SetFlag`, and conditions on quest stages.
  - **World state unlocks NPC quests:** after the bridge closes, the keeper asks you to rebuild it.
- **22.5 UI:**
  - an event tracker under the info box (title, goal, progress bar, timer);
  - a quest log window (J);
  - an on-screen ping when an event starts nearby.
- **22.6 Co-op:** the host runs the director and sends `EventStarted`, `EventProgress`, `EventEnded` and `WorldChanged`. Map variants switch on every guest.
- **Concepts:** the `Condition` enum again, state machines driven by messages, re-baking part of a grid, a data-driven director, UI that follows game state.
- **Done when** the whole Bridge Keeper story plays out:
  - during a storm, the "Rising River" event starts by itself;
  - defending the keeper and bringing planks keeps the bridge open, with rewards by contribution;
  - failing closes the bridge (visibly, and you can't walk across) until you finish his rebuild quest;
  - quitting and restarting keeps the bridge's state;
  - a co-op guest sees and joins the same event.

**After this,** new maps reuse the same parts:
- **a desert** with sandstorms (Morroc-style);
- **a dam map:** `dam: Broken` floods the valley floor, lowering the floor heights and blocking cells, and starts a chain of rescue and repair events.

### Throughout: debug and test tooling
Build these early (Phase 2–4) and grow them. They make an AI tutor much more useful, because you can paste screenshots and logs.
- **Debug keys:**
  - F1 world inspector (`bevy-inspector-egui`); F2 grid, AI and targeting gizmos; F3 look panel;
  - F4/F5/F7 monster tools; F6 post-processing toggle; F8 drop test;
  - F9/F10 sprite editor; F11 next level; F12 screenshot.
- **Scripted captures:** command-line flags that drive the game and save screenshots, then exit.
  - Example: `--screenshot out.png --frames 90,150 --walk "STOP:40,W:70,N:30" --press "F9:60,]:75" --pad "aim:N@60-200,next@150,click@300,item@350,drag@80" --zoom 16 --yaw 2 --no-post --level <path>`.
  - An `InputOverride` resource injects stick, cursor and keys. In scripted mode, ignore the real mouse.
  - This makes visual bugs reproducible: "walk into the wall from the south and capture frame 230".
  - More flags as the game grows:
    - `--hp 10` (start hurt, to test healing);
    - `--hair 5`;
    - `--weapon bow` (start with an item in hand);
    - `--host [port]`, `--join <address>`, `--name <name>` (co-op).
  - **Capture sequences:** a list of frames (`--frames 214,217,220,...`) catches fast moments like a swing or an arrow in flight. Glue the shots into one contact sheet to review them.
- **`--validate`:** grows with every new file type (dialogue effects, item weapons and looks, monster sizes).

---

## 6. Data formats and reference specs

### 6.1 `.sprite.ron`
```ron
(
    image: "sheet.png",              // relative to this file
    frames: "sheet.frames.ron",      // from the slicer: (row, col, x, y, w, h, cx)
    pixels_per_unit: 32.0,
    pivot: Feet,                     // Feet (bodies, monsters) | FromTop(24.0) (heads: neck point) | Center (weapons)
    head_anchor: Some((0.0, 2.0)),   // bodies only: px right of the frame's centre of mass, px below its top
    animations: {
        "idle":   (views: Five, strips: [(0, 0, 1), (0, 1, 1), (0, 2, 1), (0, 3, 1), (0, 4, 1)]),
        "walk":   (views: Five, fps: 12.0, strips: [(1, 0, 8), (2, 0, 8), (3, 0, 8), (4, 0, 8), (5, 0, 8)]),
        "attack": (views: Two, fps: 8.0, looping: false, hit_frame: Some(2), strips: [(3, 8, 4), (4, 8, 4)]),
        "dead":   (views: Two, looping: false, strips: [(6, 13, 1), (7, 13, 1)], head_anchors: [(-30.0, 25.5), (31.4, 54.5)]),
    },
)
```
- A strip is `(row, first_col, count)`, using the `row.col` labels from the slicer preview. Defaults: `fps: 8`, `looping: true`.
- **Views:**
  - `One`: one strip for every direction.
  - `Two`: front diagonal (SW) and back diagonal (NW).
  - `Five`: S, SW, W, NW, N (RO's usual layout).
  - `Eight`: all eight directions.
  - Missing east-side views are mirrored from the west side.
- **View → strip mapping:**
  - **Two:** S, SW, W → front; SE, E → front mirrored; NW, N → back; NE → back mirrored.
  - **Five:** S, SW, W, NW, N → strips 0–4; NE, E, SE → mirrored NW, W, SW.

### 6.2 Attach keys (`<body>.heads.ron`, `<body>.weapons.ron`)
```ron
{ "attack": [ [ (x: -0.5, y: 9.0), (x: 3.0, y: 8.0, frame: Some(1)) ],   // view strip 0, frames 0..
              [ (x: 23.2, y: 9.0, frame: Some(0), flip: true, behind: true) ] ] }
```

### 6.3 `.mob.ron` and `.item.ron`
```ron
(
    name: "Drops", sprite: "sprites/drops.sprite.ron", level: 1, hp: 10,
    atk: (3, 5), def: 0,                         // def = % damage reduction
    stats: (level: 1, str: 1, agi: 1, vit: 1, int: 0, dex: 6, luk: 15),
    attack_delay: 1.5, speed: 2.5, radius: 0.4,  // seconds, cells/s, cells
    aggro: Passive,                              // Passive | Aggressive
    size: Small,                                 // Small | Medium | Large (weapon size modifiers)
    view_range: 8.0, shadow_radius: 0.5,
    drops: [(item: "jellopy", chance: 7000)],    // assets/items/jellopy.item.ron, out of 10000
    exp: (5, 4),                                 // (base, job) EXP, shared by damage
    // Phase 16 (optional): sounds, assets/audio/...
    sounds: (attack: Some("audio/mobs/drops_attack.ogg"), hurt: None, die: Some("audio/mobs/drops_die.ogg")),
)
```
```ron
( name: "Jellopy", icon: "items/jellopy.png", weight: 1, description: "A small crystallization created by some monsters." )
```
A weapon item adds a `weapon` section. `look` is optional (a body and head worn while it's in hand):
```ron
(
    name: "Bow", icon: "items/bow.png", weight: 50,
    description: "Shoots arrows from 5 cells away.",
    weapon: Some((
        kind: Bow,                                   // Dagger | Sword | Rod | Bow
        atk: 15,
        sprite: "sprites/archer_bows.sprite.ron",    // the image held while attacking
        row: 1,                                      // which variant row of that sheet
        look: Some((body: "sprites/archer_male_body.sprite.ron", head: "sprites/male_heads.sprite.ron")),
        // Phase 16 (optional): overrides the bow's default swing and hit sounds.
        sounds: (swing: Some("audio/sfx/bow_twang.ogg"), hit: Some("audio/sfx/arrow_hit.ogg")),
    )),
)
```

### 6.4 `.level.ron`
```ron
(
    name: "Meadow",
    source: Gltf("meadow.glb"),
    grid: (min: (-20, -12), size: (40, 24)),
    walkmap: None,                          // or Some("walkmap.png"): 1 px per cell, dark = blocked
    player_spawn: (-16, 0),
    spawners: [ (mob: "drops", count: 5, center: (6, 2), radius: 6, respawn_secs: 6.0) ],
    warps: [ (cell: (-18, 0), to: "levels/test_field/test_field.level.ron", spawn: (17, 6)) ],
    lamps: [ (position: (-15.95, 2.7, -1.5), color: (1.0, 0.8, 0.55), intensity: 60000.0, range: 14.0, shadows: false) ],
    // Phase 16 (optional): background music, looping ambience, and positioned emitters
    music: Some("audio/bgm/meadow.ogg"),
    ambience: [ (sound: "audio/ambience/birds.ogg", volume: 0.4) ],
    emitters: [ (sound: "audio/ambience/stream.ogg", position: (4.0, 0.0, 6.5), radius: 10.0) ],
)
```

### 6.4b `.dialogue.ron` (`assets/npcs/<id>.dialogue.ron`)
```ron
(
    start: "hello",
    nodes: {
        "hello": (
            say: ["You look tired. Shall I take care of those wounds?"],
            then: Menu([("Yes, please.", "heal"), ("Could you teach me First Aid?", "first_aid"), ("I'm fine.", "close")]),
        ),
        "heal": (say: ["There you go!"], effects: [Heal], then: End),
        "first_aid": (say: ["Press firmly..."], effects: [Learn("first_aid")], then: End),
    },
)
```
- **Effects:**
  - `Heal` restores HP and SP.
  - `Give("item_id", qty)` hands over items.
  - `Warp("levels/<name>/<name>.level.ron", (x, z))` moves the player to a level.
  - `Learn("skill_id")` teaches a skill.
- **Then:** `Next("node")`, `Menu([(label, node)])` or `End`. A menu choice leading to `"close"` ends the talk.
- **NPC placement:** a level places NPCs with its `npcs` list: name, body and head sprites, hair, cell, facing, dialogue id.

### 6.5 Blender conventions
- 1 m = 1 cell.
- Export glTF with +Y up. Blender's north (+Y in the top view) becomes the game's −Z.
- Textures at 32 px/m with interpolation set to **Closest**.
- Collision helpers are simple boxes named `col_…`; rotation, scale and parenting are all fine.
- Export as `.glb` next to the level file.

### 6.6 Test Field layout (48×48 cells, border walls all around)
- **Spawn plaza** (centre): a lamp post for testing point lights and bloom.
- **Obstacle course** (west):
  - crates and tall pillars;
  - an L-shaped wall for the wall-sliding test;
  - a 1-cell corridor;
  - two crates touching only at a corner, for the no-corner-cutting test.
- **Occlusion wall** (east): a 7-high wall the camera can end up behind.
- **Slime meadow** (north-east): 6 passive Drops.
- **Wolf den** (north-west): 2 aggressive monsters among dead trees and rocks.
- **Training dummy** (south) and an **item test pad**.
- A **warp** (east) to the second level.
- **NPCs around the spawn:**
  - the Guide (tips; teaches Play Dead);
  - the Healer (restores HP and SP; teaches First Aid);
  - the Warp Agent (sends you to the Meadow);
  - the Blacksmith (hands out a sword, a rod and a bow).

### 6.7 Tuning numbers used by the reference build
| What | Value |
|---|---|
| Player speed / radius / stick deadzone | 6 cells/s, 0.35, 0.3 |
| Starting stats | Lv 1, STR 3, AGI 5, VIT 5, INT 1, DEX 5, LUK 3; 48 status points; a Knife (dagger, ATK 17) in hand |
| Weapon base ASPD | bare hands 150, dagger 148, sword 143, rod 140, bow 143 |
| Melee range / hysteresis / bow range | 1.45 / 0.3 / 5 cells |
| Arrow speed | 16 cells/s |
| Combat stance | lasts 5 s after the last swing or hit |
| Player respawn / HP regen / SP regen | 3 s at half HP / max÷40 every 4 s / `1 + maxSP/100 + INT/6` every 8 s (sitting doubles both) |
| Monster EXP (base, job) | Drops 5/4, Deviling 20/14 |
| Skills | First Aid 3 SP → 5 HP; Play Dead 5 SP; sitting needs Basic Skill 3 |
| Co-op | TCP port 7777, up to 8 players, reports 20×/s, puppets jump when 3+ cells off |
| Audio (suggested starting points) | music crossfade ≈ the level fade (0.25 s out, 0.45 s in); effects silent beyond ~20 cells; pitch ±5%; at most 3 copies of one sound per 0.1 s |
| Targeting cone / range / drop range | 45° / 12 cells / 15 cells |
| Monster leash / chase re-path | 14 cells / 0.5 s |
| A* costs | 10 straight, 14 diagonal |
| Camera | started at FOV 22°, distance 46; now FOV 12° with zoom as the visible height (5.4–35) around the player; pitch 40° (right-drag 15–75°); Q/E turn in 45° steps |
| Sun | azimuth −135°, elevation 42° |
| Damage numbers | 1.1 s, rise 170 px/s, gravity 380 px/s², drift ±45 px/s, end scale 0.4, fade from 0.35 s |
| Loot | pop 0.45 s / height 1.1, lifetime 60 s (blink last 5), pickup reach 1.5, loot search 8 cells |
| Level fade | out 0.25 s, in 0.45 s |

---

## 7. RO glossary (for the tutor)
- **ATK:** attack power.
- **DEF:** % damage reduction from armour.
- **VIT DEF:** flat reduction from VIT.
- **HIT / FLEE:** accuracy vs. evasion. Hit chance = 80 + HIT − FLEE, clamped to 5–95%.
- **ASPD:** attack speed on a 0–190 scale; delay = (200 − ASPD) / 50 seconds.
- **Crit:** ignores FLEE and hits harder.
- **Pre-renewal:** RO's classic rules, before the 2010 "Renewal" rebalance.
- **Drops, Poring:** RO's first slime monsters.
- **Jellopy:** their common loot.
- **Warp portal:** the blue swirl that moves you between maps.
- **`.act` / `.spr`:** RO's sprite files; `.act` holds per-frame anchors that ripped PNG sheets lose.
- **GAT:** RO's walkability grid; here it is the `WalkGrid`.
- **Base level / job level:** two separate levels, each with its own EXP bar. The base level gives status points, the job level skill points.
- **Status points:** spent to raise STR, AGI, VIT, INT, DEX and LUK; each point costs more as a stat grows.
- **Novice:** the starting class. At job level 10 (with Basic Skill 9) RO lets it change to a first class (Swordman, Archer, Mage...).
- **Basic Skill / First Aid / Play Dead:** the Novice's skills. The last two are *quest skills*, taught by NPCs instead of bought with skill points.
- **SP:** spell points, spent on skills.
- **Size modifier:** weapons hit small, medium and large monsters differently; for example, daggers do 50% to large ones.
- **Party / EXP share:** players fighting together. Here, kill EXP is split by damage, with a bonus per extra attacker.
- **Stance (standby):** the ready pose between attacks.
- **BGM:** background music. Each RO map has its own track, a big part of the game's identity.

---

## 8. Known pitfalls (learned while building the reference version)

**Bevy 0.19 API changes (older tutorials are wrong about these):**
- **Messages:** buffered events are now *messages*: `#[derive(Message)]`, `app.add_message::<T>()`, `MessageWriter<T>`, `MessageReader<T>`. Observers use `On<T>`; component lifecycle hooks are `On<Add, C>` and the entity is `event.entity`.
- **Scenes:** glTF scenes are `Handle<WorldAsset>`, spawned with the `WorldAssetRoot(handle)` component (formerly `SceneRoot`).
- **Lights:** the shadow field is named `shadow_maps_enabled`.
- **Loading with settings:** `asset_server.load_with_settings` is deprecated. Use `asset_server.load_builder().with_settings(...).load(path)`.
- **Run conditions:** `a.or(b)` is deprecated; use `a.or_else(b)` or `or_eager`.
- **UI nodes:** `Node` has a `border_radius` field, and borders use `BorderColor::all(color)`. `RelativeCursorPosition` lives in `bevy::ui`, not in the prelude.
- **`Single<Q>`:** the system is silently skipped when nothing matches, for example while the player is dead. That's handy, but surprising. Don't combine it with a `Changed<T>` filter; use a `Query` and loop instead.
- **Bundle size:** a tuple of more than 15 components isn't a `Bundle`. Nest tuples. Systems take at most 16 parameters; group the extras into tuples.
- **Commands on despawned entities panic by default:**
  - use `try_insert`, `try_remove` and `try_despawn` wherever the entity may be gone by the time the command applies, for example after a level change or a network message;
  - run network systems in `PreUpdate`, so whatever they spawn or despawn is settled before the game's systems run.
- **Text:** no-wrap text is `TextLayout::no_wrap()`.
- **Several `&mut Text` queries in one system** need a `ParamSet`.
- **Leafwing actions can carry data**, for example `Hotkey(u8)`, one binding per slot.

**Builds and crates:**
- Pin `bevy_egui` to the version `bevy-inspector-egui` uses. Otherwise two `egui` versions end up in the build and types don't match.
- First builds are slow (15+ minutes). Adding a crate that changes Bevy's features can trigger a full rebuild. Use the `dev` feature (dynamic linking) for fast incremental builds.
- On Windows, if the build fails with "access denied" on the `.exe`, the game is still running.
- **Disk space:** `target/` grows past 20 GB. It holds Bevy built twice (`cargo dev` and plain `cargo build`/`cargo test`), plus an incremental cache of several GB.
  - **Symptom:** when the disk fills up, `rustc` crashes with `STATUS_STACK_BUFFER_OVERRUN` or the linker reports "no space on device". These aren't code errors.
  - **Fixes:** delete `target/debug/incremental` (it rebuilds itself), build once with `CARGO_INCREMENTAL=0`, or stick to one build flavour and `cargo clean` occasionally.
  - **Not the disk?** Setting `RUST_MIN_STACK` (in `.cargo/config.toml` `[env]`) avoids real stack overflows when building `bevy_render` from scratch.
- **Running the `.exe` directly** (not through `cargo`) looks for `assets/` next to the exe. Set `BEVY_ASSET_ROOT` to the project folder, for example to run two copies for co-op tests.

**Rendering and pixel art:**
- **Sharp pixels:** pixel art needs `ImagePlugin::default_nearest()`. Scale UI icons only by whole numbers. Use alpha *mask*, not blend, for sprites.
- **Clipping:** camera-facing sprite quads lean back and **sink into walls behind the character**. Make them upright (Phase 3.3).
- **Lights:** systems that only run on `resource_changed::<Settings>` miss entities spawned later. Also run when `Added<Sun>` matches.
- **Shadow range:** shadow cascades are measured from the camera, which hangs 14–90 units from the player. Fit one cascade to the visible ground and update it as the camera zooms. A fixed 2-cascade, 120-unit setup cost about 5 ms more at 1080p on an integrated GPU.
- **Edge distortion:** keep the lens narrow (about 12°) and move the camera back to keep the framing. An orthographic camera has no distortion, but Bevy's depth of field needs perspective.
- **Curved world:** bend only the clip-space position in a custom vertex shader (an `ExtendedMaterial` on `StandardMaterial`), keeping `world_position` flat so lighting and shadows still match. Subdivide big meshes or they won't bend. Do the same maths on the CPU for UI and mouse picking.
- **Anti-aliasing on pixel art:** SMAA smooths geometry edges cheaply and keeps sprites sharp; FXAA blurs them a little; MSAA is expensive on integrated GPUs.
- **Performance:** this kind of scene is limited by pixels on integrated GPUs (bloom, DoF, shadows, overdraw), not by entity count. Measure with Bevy's `RenderDiagnosticsPlugin` (GPU time per pass) and by changing the window size before optimizing anything.
- **Fonts:** the default UI font has no `×` or `°` glyphs. Use `x` and `deg`.

**Borrowing:**
- To mutate one field of a `ResMut` while reading another, reborrow first with `let r = &mut *res;`.
- Use `Option::take` to move a value out of a struct field.

**Audio (Bevy 0.19):**
- **Formats:** only OGG Vorbis plays with the default `audio` feature; `.wav` / `.mp3` / `.flac` silently fail to load until you enable the matching Bevy feature.
- **`PlaybackSettings` is read once,** when the sound starts. To fade or change the volume later, use the entity's `AudioSink` (it appears a frame or so after spawning) and the `AudioSinkPlayback` trait.
- **Spatial audio is stereo panning only:** no distance falloff, no 3D. Scale the volume by distance yourself.
- **Late sounds:** a sound loaded the moment it's needed starts late, or not at all on its first play. Preload handles when a level loads.
- **Level rebuilds:** music on a `LevelScoped` entity is cut by every rebuild. Keep the music player outside the level.

**Networking:**
- **Stale messages:** a message written in `Startup` is still readable in the first frames. A new `MessageReader` sees everything still buffered. The reference build's guest forwarded its own start-up "load the Test Field" request to the host, which reloaded the level for everyone. Drop requests written before the session started.
- **Serialization:** `postcard` needs plain serde types. Send positions as `[f32; 2]` rather than engine vectors, and keep enums free of `#[serde(untagged)]` or `flatten`.
- **TCP:** it keeps messages reliable and in order, which keeps the code simple. A lost packet delays the ones after it. Fine for co-op; a fast action game would send positions over UDP.
- **Authority:** decide early who runs what. Every system that rolls dice, spawns monsters or awards loot needs an authority check, so adding co-op late touches many files.
- **Count only damaging attackers in EXP shares:** an attacker who only missed has a 0-damage entry and must not add a party bonus.

**Tools and testing:**
- **Scripted tests:** when scripting input, ignore the real OS mouse, or the cursor's real position leaks into hover tests.
- **Sprite data:** ripped sheets lose RO's per-frame anchors, so head and weapon placement must be authored (Phase 8).
  - Template matching failed on attack poses.
  - Simple rules make a good *starting point*: the weapon in the leading (leftmost) fist, the head on the top of the torso near the centre of mass. Then fine-tune in the editor.
- **Weapon sheets** match a class's body. Bow images line up with the Archer's bow-drawing frames, not with another class's dagger swing. Pair weapons with the body they were drawn for.
- **Sprite layers keep their first material.** When a layer must show a different sheet (a new weapon or body), spawn a new layer instead of changing the old one's sheet.
- **Slicing labelled sheets:** text labels and divider lines get detected as frames. Drop pieces drawn almost entirely in black, and join split images (a bow drawn in two halves) with `merge` rectangles.
- **UI layout:** help text, the message log and the hotbar can overlap at small window sizes. Keep the log positioned just above the help text (read its computed height), and keep the help text clear of the hotbar.
- **F10 on Windows** is a system-menu key. It works in Bevy/winit, but test it.

---

## 9. Suggested first message from the tutor
Ask the learner the questions in section 2 (if they're not filled in). Then explain Phase 0 and start step 0 in small steps.
