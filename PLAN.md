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
- **Cancelling:** stick input cancels `Chasing`, `Attacking` and `PickingUp`, as moving does in RO. The target stays selected.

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
                     │ in range             │ target > 15 cells from home or dead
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

The **Training Dummy** has infinite HP and shows live DPS and hits per second. It is used to verify the ASPD and damage formulas.

---

## 6. Content pipeline

### 6.1 Adding a level model
1. **Model in Blender.** 1 m = 1 cell. Textures are 32 px per metre, and image interpolation is set to **Closest** so the export uses nearest filtering.
2. **Collision.** Add simple boxes named `col_<anything>` wherever the player must not walk. They are baked into the walk grid and hidden in game. Visual meshes can be any shape.
3. **Export** as **glTF Binary (.glb)** to `assets/levels/<name>/<name>.glb`.
4. **Write `<name>.level.ron`** for gameplay data, such as spawns and lighting:
   ```ron
   (
     name: "Test Field",
     scene: "test_field.glb#Scene0",
     grid: (width: 48, height: 48, cell_size: 1.0, origin: (-24.0, -24.0)),
     walkmap: None,                       // or Some("walkmap.png")
     sun: (direction: (-0.5, -1.0, -0.3), illuminance: 8000.0, color: (1.0, 0.95, 0.85)),
     ambient: (color: (0.6, 0.65, 0.8), brightness: 300.0),
     post: (dof: true, bloom: 0.15, fog: Some((start: 30.0, end: 80.0))),
     player_spawn: (0, 0),
     spawners: [
       (mob: "slime", count: 6, center: (10, 10),  radius: 6, respawn_secs: 5.0),
       (mob: "wolf",  count: 2, center: (-10, 12), radius: 5, respawn_secs: 10.0),
       (mob: "dummy", count: 1, center: (0, -6),   radius: 0, respawn_secs: 1.0),
     ],
   )
   ```
5. **Run the game.** Saving the `.glb` or `.ron` hot-reloads the level.

*Later:* place spawners and lights as Blender empties with custom properties (read through `GltfExtras`), or adopt the **Skein** Blender↔Bevy add-on.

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
4. **Bodies** use `pivot: Feet` and a `head_anchor`. **Heads** use `pivot: FromTop(px)`, and a head layer's `row_offset` picks the hairstyle. **Weapons** use `pivot: Center` (see `thief_daggers.sprite.ron`); which weapon image shows on which body frame, and where, is keyed in `<body>.weapons.ron` with the F9 sprite editor.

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

---

## 7. The Test Field (48 × 48 flat level)

```
 ┌──────────────────────────────────────────────┐
 │  WOLF DEN (aggressive ×2)      SLIME MEADOW  │
 │   aggro / chase / player death  (passive ×6) │
 │                                 target/loot  │
 │                                              │
 │  OBSTACLE COURSE     ✦ SPAWN       OCCLUSION │
 │  crates, pillars,   + lamp post    TALL WALL │
 │  L-wall, 1-cell     (point light)  (camera   │
 │  corridor, diagonal                behind)   │
 │  gap (corner-cut test)                       │
 │                                              │
 │          TRAINING DUMMY + ITEM TEST PAD      │
 └──────────────────────────────────────────────┘
   border walls on all sides (col_ volumes)
```
Until a Blender model exists, M1 builds this layout **procedurally in code**: a plane plus boxes. The `.glb` loader replaces it in M8 without touching gameplay code.

---

## 8. Milestones

Each milestone ends in a runnable build and has a clear "done when" check.

**Status (2026-10-07):** M0 ✅ M1 ✅ M2 ✅ M3 ✅ M4 ✅ M5 ✅ M6 ✅ M7 ✅ (keyboard and mouse verified; gamepad and D-pad are mapped but untested without a controller). Next: M8 (pipeline hardening).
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
  - RO-style damage numbers from the bitmap font `ui/damage_font.png` (0–9, K, M): they rise from the top of the target, arc over, fall, shrink and fade. Plus HP bars and name labels under units.
  - Movement is locked until an attack animation finishes.
  - Per-frame head and weapon placement in `<body>.heads.ron` / `<body>.weapons.ron`, edited with the F9 sprite editor (Tab switches part). The female Dagger shows on the attack frames.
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
  - Idle/wander AI; aggressive monsters chase, then leash home.
  - Death animation and despawn.
  - Debug keys: F4 spawn, F5 kill all, F7 freeze AI, and AI paths on F2.
  - "Angry Drops" (data only) stands in for wolves until wolf sprites exist.
- **M2:** RO body and head sheets, layered billboards, 5/2-view mirroring, idle/walk animation, blob shadows, and the H key cycling 19 hairstyles.
- **M3:** leafwing actions, 8-way snapping, camera-relative movement, fixed-step simulation with interpolation, walk grid with wall sliding, and the F2 overlay.
- **Scale decision:** a character is ~3 cells tall, matching RO, so RO's cell-based ranges and speeds carry over unchanged. Props are sized to match.
- **Still open:**
  - Fade walls and trees that hide the player (the occlusion wall and border trees show the problem).
  - Head keys for the remaining animations (sit, stance, cast poses) via the F9 editor.
  - Auto-loot also catches drops from F5 debug kills anywhere on the map (only the player kills monsters otherwise).
- **M1 performance:** the defaults reach about 60 FPS at 1600×900 on an integrated AMD GPU: MSAA off, 2048 sun shadow map, lamp shadows off, 12 px DoF cap. Raise them in F3 → Quality on stronger hardware.
- **Tooling added for verification:** `cargo dev -- --screenshot <png>` runs the game, saves a capture after N frames, logs the average frame time and exits. `--look "(field: value)"` overrides any look setting.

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

### After the basis (not in scope yet)
- Layered character sprites and equipment visuals
- Skills/SP and cast bars
- EXP, levels and jobs
- Height maps and ramps
- Warps between maps, NPCs and dialogue
- Save/load
- Audio
- Occluder fading
- A networked server that reuses the sim crate

---

## 9. Risks and mitigations
- **Bevy breaking changes every ~4 months.** Pin `0.19.x` and upgrade deliberately at milestone boundaries. Third-party crates usually lag 2–6 weeks.
- **Transparency sorting and shadows on billboards.** Use alpha *mask*, not blend, and use blob shadows by default.
- **DoF and post-processing cost** on low-end or mobile hardware. Everything is behind toggles, with Gaussian DoF as the default.
- **Joystick targeting feels worse than mouse clicks.** Auto-acquire scoring plus a visible "next target" hint. Tune it in M5 using the dummy and slime groups.

## 10. Open questions
1. **Platform.** Is this PC-only (keyboard/gamepad), or is mobile planned, meaning the "8-way joystick" is on screen? The plan supports both through the input layer, but mobile lowers the post-processing budget.
2. **Single-player or eventually online?** If online, the sim/render split in §1 becomes a hard rule and gameplay moves to a separate crate early.
3. **Camera.** Are 45° rotation steps (recommended) OK, or should rotation be free like RO?
