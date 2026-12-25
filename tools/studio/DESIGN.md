# ECS RO Studio: design

Three tools for making the game's content, in one local app that runs in the browser:

1. **Map Builder** (`/map/`): shape ground, paint it, place buildings and props, then the gameplay on it
   (spawns, monsters, NPCs, warps, lamps, rooms). Exports a level the game loads.
2. **Story** (`/story/`): the cast, their conversations as a graph, quests, chapters and lore.
3. **Character Creator** (`/character/`): pixel-art base bodies with every animation frame, then copies of
   a body dressed in costumes and armour. Exports sprite sheets the game loads.

`studio.cmd` in the project's root starts it. It needs Node 20+ and nothing else: no `npm install`, no
build step, no internet. Everything it makes is a file in this repository.

This file is the contract between the parts. Change it when a contract changes.

---

## 1. Principles

- **The game's files are the truth.** Studio reads and writes the same `.level.ron`, `.dialogue.ron`,
  `.sprite.ron`, ... the game loads and `--validate` checks. No second database.
- **Never lose work.** Files keep their comments. Unchanged files aren't rewritten. Every overwrite first
  copies the old file to `.studio/backups/` (git-ignored). Unsaved changes warn before leaving. Undo and
  redo everywhere (Ctrl+Z, Ctrl+Y / Ctrl+Shift+Z), Ctrl+S saves.
- **Never overwrite someone else's change.** A save sends the version (hash) it was opened with; if the
  file changed on disk since, the server answers 409 and the tool asks.
- **One bad file never stops a tool.** The others open; the bad one is named with its line and a plain
  reason, and isn't written over until the person has put it right.
- **Existing content is safe.** The three Blender-built levels, the RO sprites and the current dialogues
  open and can be edited, but nothing is converted or replaced unless the user says so.
- **Plain modules.** ES modules, no framework, no bundler, no TypeScript. Logic that isn't drawing lives
  in `tools/studio/lib/` and runs in Node too, so it's tested with `node --test`.
- **House style.** Simple English in the interface and comments, as in the rest of the repo. Comments say
  why, not what.

## 2. Layout

```
studio.cmd                     starts the server and opens the browser
tools/studio/
  DESIGN.md                    this file
  README.md                    how to use the tools
  server.mjs                   the server (127.0.0.1 only); its parts are in server/
  lib/                         shared logic: browser and Node, no DOM
    ron.js                     read / write RON, keeping comments
    schema.js                  describes a kind of file once: reading, writing back, line numbers of problems
    level.js                   .level.ron
    dialogue.js, story.js      .dialogue.ron, .cast.ron, .quest.ron
    sprite.js                  .sprite.ron, .frames.ron, .heads.ron, .weapons.ron, looks.ron; how a character is put together
    png.js                     read / write PNG (RGBA8) without a canvas
    glb.js                     read, merge and write .glb
    rig/                       the posable body (see 7)
  web/
    index.html, start.js       the start page: the three tools, recent work, the content check
    shared/                    ui.css, ui.js (and ui/), api.js, history.js, play.js, spritepreview.js
    shared/demo.html, demo.js  every shared part in use: copy from here
    map/  story/  character/   one folder per tool: index.html, main.js, ...
    vendor/three/              three.js, copied in (MIT, with its licence)
  kit/                         the map builder's pieces: catalog.json, *.glb, thumbs/*.png
  tests/                       node --test tools/studio/tests/ runs them all, also those in folders below;
                               browser.mjs drives Edge, helpers.mjs copies the project, fixtures/ holds files with a known text
tools/levels/export_kit.py     writes kit/ with Blender from tools/levels/kit.py
tools/blender/studio/          what the server has Blender do in the background: own pieces, new files, copies of maps
art/pieces/*.blend             the owner's own pieces; built/ in it is what Studio made of them
art/maps/blender/              copies of maps opened in Blender
art/maps/<id>.map.json         Map Builder projects (the editable source of a built map)
art/characters/<id>/           Character Creator projects: character.json + layer PNGs
art/story/story.json           writers' notes: chapters, beats, lore (the game doesn't read it)
assets/story/                  the cast and quests the game reads
```

## 3. Server API

`node tools/studio/server.mjs [--port 5177] [--no-open] [--root <project>]`. If the port is taken by
another Studio of the same project, it just opens the browser there; if by something else, it takes the
next free one.

`--root` names the project whose content is used; the app itself (`web/`, `lib/`, `kit/`) always comes from the folder of
`server.mjs`. So a test can work on a copy of the project.

Paths are project-relative with forward slashes. Reading is allowed under `assets/`, `art/`,
`tools/studio/`; writing only under `assets/`, `art/`. Anything else, `..`, absolute paths and links
out of the project get 403. Requests with a foreign `Origin` or a `Host` that isn't localhost /
127.0.0.1 get 403, so no website can drive it. JSON must be sent as `application/json` (else 415). Project files are never
served as pages or scripts.

| Request | Answer |
|---|---|
| `GET /` and static files | the app (`web/`), `/lib/*`, `/kit/*` |
| `GET /api/studio` | `{app, project, name, tools: {map, story, character}}`: which project this is, and which tools have an `index.html` |
| `GET /files/<path>` | a project file's bytes, with `ETag: "<hash>"`; `?optional=1` gives 204 rather than 404 when it's missing |
| `GET /api/list?dir=<dir>&ext=<.a,.b>&deep=1` | `{files: [{path, size, mtime, hash?}]}` |
| `GET /api/file?path=` | `{path, text, hash}`; 404 if missing, or with `&optional=1` `text` and `hash` are null |
| `PUT /api/file?path=` body = bytes, header `If-Match: "<hash>"` or `If-None-Match: *` (new file) | `{hash, changed}`; 409 `{hash, conflicts}` when the disk has another version, 428 without either header; `?force=1` skips the check |
| `POST /api/files` `{writes: [{path, text \| base64, hash? \| isNew?}], deletes: [{path, hash}]}` (or `force`) | all or nothing: every check first, then every write. `{results: [{path, hash, changed}]}` or 409 `{conflicts: [...]}` |
| `DELETE /api/file?path=` with `If-Match` | moves it to the backups |
| `GET /api/catalog` | what content can refer to, see below |
| `GET /api/check` | Studio's own check of all content, no game needed: `{ok, problems: [{file, severity, message, where, line}]}` |
| `POST /api/validate` | runs the game's `--validate`: `{ok, problems: [{file, message}], ranWith, note}`; `ok` is null if there's no built game |
| `POST /api/play` `{level, at: [x, z], mode: "built" \| "live", args?, wear?: {body, head?}}` | starts the game (its own process); `wear` dresses everyone in this look for that run only, `looks.ron` stays as it is; `GET /api/play` its state and last lines, `DELETE /api/play` stops the one Studio started |
| `GET /api/blender`, `PUT /api/blender`, `POST /api/blender/{new,open,map,again,remove,levels,parts}` | own pieces, variants and maps in Blender: `lib/map/BLENDER.md` |
| `GET /api/events` | server-sent events: `hello`; `changed` `{path, hash}` when a project file changes on disk (`hash` null: gone); `play` `{state}`; `reset` when some were missed (`?since=<id>` asks for those after one) |

**Catalog**: `{levels, mobs, items, sprites, heads, weapons, dialogues, cast, quests, flags, looks, music, skills, jobs, roles, kit,
characters, maps, portraits, textures, notes}`. Every entry has `id`, `ref` (what content writes to refer to it: a path under
`assets/`, or the id), `path`, `name`, and what a drop-down or thumbnail needs; `error` if its file is broken (the rest still
works). `notes` are sentences for the person, such as a source file that couldn't be read. More fields:
- levels: `glb` (is there one), `objects`, `walkmap`, `grid`, `player_spawn`, `npcs`, `warps`, `music`
- sprites (also in `heads` and `weapons`, by `kind`): `image`, `size`, `rows`, `headless`, `animations`, `thumb: {image, rect}`
- dialogues: `speaker`, `start`, `nodes`, `preview`, `usedBy`; quests: `summary`, `giver`, `steps`
- cast: `title`, `portrait`, `sprite`, `head`, `hair`, `role`, `dialogue`; looks: `body`, `head` (`default`, then the classes)
- flags: `set_by`, `read_by` (dialogue ids); items: `icon`, `weapon`; skills: `job`, `kind`, `max_level`, `teacher`, `icon`
- kit: the piece as in `catalog.json`, with `url` and `thumb` as addresses

**Writing**: new content is written to `.studio/tmp/` and then moved over the old file, so nobody ever reads half a file. Not
beside the file: Bevy's watcher takes a rename inside `assets/` for one that needs no reload. Backups keep the newest 500 saves or
400 MB. `changed` events come for Studio's own saves too; `FileSet` in `web/shared/api.js` tells them apart.

`mode: "built"` runs a copy (in `.studio/run/`, so a build isn't blocked by a running game) of the newest built `target/{release,debug}/ecs_ro.exe` (it says if the sources are newer
than the program). `"live"` runs `cargo run --features dev` with `CARGO_INCREMENTAL=0`, where every save
shows at once in the running game.

## 4. RON in JavaScript (`lib/ron.js`)

`parse(text)` → a document that remembers comments and layout; `stringify(doc)` writes it back. **An
unedited document writes back byte for byte.** After an edit only the edited entries are laid out again,
and the comments of the others stay. Values: structs, maps, lists, tuples, `Some`/`None`, enum variants
(`{variant: "Menu", args: [...]}` or a named-field one), strings, chars, bools, and numbers that remember
whether they were floats (`6.0` stays `6.0`). `toJS` / `fromJS` helpers turn it into plain objects.
`formatNumber` never writes float noise.

## 5. Story content the game reads

All additions are optional: every existing file stays valid and means the same.

**`assets/story/<id>.cast.ron`**: someone in the story.
```ron
(
    name: "Sandra",
    title: Some("Guardian of the Meadow"),
    portrait: Some("ui/portraits/sandra.png"),      // shown in the dialogue box
    sprite: "sprites/sandra.sprite.ron",
    head: None,
    hair: 0,
    role: Some(Heal),                                // as in a level's npcs
    dialogue: Some("sandra"),
    notes: "Writers' notes; the game ignores them.",
)
```

**`assets/npcs/<id>.dialogue.ron`**: as before, plus
```ron
(
    speaker: Some("sandra"),              // cast id: whose name and portrait the box shows (default: the NPC's name)
    start: "hello",
    starts: [                             // checked in order when the talk opens; the first whose `when` all hold wins
        (when: [QuestDone("lost_blade")], node: "thanks"),
        (when: [QuestAt("lost_blade", "return")], node: "you_found_it"),
    ],
    nodes: {
        "hello": (
            speaker: None,                // Some("cast id") for a line said by someone else; Some("player") = the player
            say: ["..."],
            effects: [SetFlag("met_sandra")],
            then: Choices([               // like Menu, with conditions; a hidden choice isn't shown
                (label: "I'll help.", to: "accept", when: [Not(QuestStarted("lost_blade"))]),
                (label: "Goodbye.", to: "close"),
            ]),
        ),
    },
)
```
If no choice is left, the box shows Close.

**Conditions** (`when: [...]`, all must hold): `Flag("x")`, `QuestStarted("q")` (active or done),
`QuestActive("q")`, `QuestAt("q", "step")`, `QuestDone("q")`, `HasItem("item", n)`, `Job("mage")`,
`BaseLevel(n)` (at least), `Not(<condition>)`.

**New effects:** `SetFlag("x")`, `ClearFlag("x")`, `StartQuest("q")`, `QuestStep("q", "step")` (jump to a
step), `FinishQuest("q")` (gives its rewards), `Take("item", n)`, `Exp(base, job)`.

**`assets/story/<id>.quest.ron`**:
```ron
(
    name: "The Lost Blade",
    summary: "The Blacksmith's best sword was carried off to the ruins.",
    giver: Some("blacksmith"),                       // cast id
    steps: [
        (id: "hunt", text: "Defeat the Deviling in the ruins", goal: Kill("deviling", 1)),
        (id: "return", text: "Tell the Blacksmith", goal: Talk),
    ],
    rewards: [Give("sword", 1), Exp(50, 20)],
)
```
Goals: `Talk` (a dialogue's `QuestStep` or `FinishQuest` moves it on), `Kill("mob", n)`,
`Collect("item", n)` (while that many are in the bag), `Reach("levels/.../x.level.ron", (x, z), radius)`.
`Kill`, `Collect` and `Reach` move to the next step by themselves; after the last step the quest is done
and its rewards are given.

**Exact rules** (as the game does it, `src/story/`):
- `StartQuest` does nothing if the quest was ever started. `QuestStep` starts a quest that wasn't started and does
  nothing on a finished one: quests can't be repeated. `FinishQuest` also works on a quest never started.
- `Take` takes what there is, up to n. A dialogue's `Give` is lost when the bag is too heavy; a quest's rewards
  wait until there is room. Rewards are only `Give` and `Exp`.
- `Reach` measures from the middle of the cell `(x, z)`; decimals are fine.
- A `starts` entry without `when` always wins, so it only makes sense last.
- Cast files need only `name`. The id `player` is reserved. `title` shows beside the name in the box.
- Write optional fields as `Some(...)`: dialogues' `speaker` and quests' `giver` need it.
- To look at a conversation: `--talk "<npc name>"`, `--quest "id"`, `"id:step"` or `"id:done"` (several with commas),
  `--flags "a,b"`. These runs don't touch the player's save.

The player's flags and quest progress are saved with the character. The quest log is on **J**. In co-op
each player has their own; a kill counts for whoever gets EXP for it.

**`assets/looks.ron`**: what each class wears, so a new body needs no code change.
```ron
(
    default: (body: "sprites/gm_female_body.sprite.ron", head: Some("sprites/female_heads.sprite.ron")),
    classes: {
        "mage": (body: "sprites/mage_female_body.sprite.ron", head: Some("sprites/female_heads.sprite.ron")),
    },
)
```
`head: None` for bodies drawn in one piece.

**`.sprite.ron`** gains `pivot: FromBottom(px)`: feet this many px above the frame's bottom edge, for
frames where a foot, weapon or cape reaches below the ground point.

## 6. Maps

**Kit** (`kit/catalog.json`): 187 pieces written by `tools/levels/export_kit.py`. Top level: `version`,
`px_per_unit` (32), `categories`, `pieces`, `grounds`, `cliffs`.
```json
{"id": "bridge_wide_6", "name": "Wide bridge, 6 long", "category": "Bridges and stairs", "order": 1630,
 "file": "bridge_wide_6.glb", "thumb": "thumbs/bridge_wide_6.png", "size": [5.22, 3.37, 6], "min": [-2.61, -1.77, -3],
 "cells": [5, 6], "blocks": [], "floor": true, "lights": [], "tags": ["wood", "river"],
 "family": "bridge_wide", "lay": {"along": "z", "length": 6}}
```
- Units are cells; the origin is on the ground at the piece's middle; −Z is north, fronts face south (+Z).
- `cells`: width and depth to snap to the grid by its corner (can be smaller than `size`: a crown, eaves).
- `blocks`: footprints that stop walking, `{x, z, w, d}` around their middle. `floor`: has `floor_*` parts.
- `lights`: lamps that belong to it, `{at, color, intensity, range}`.
- `family` (optional): variants of one thing, for a random brush; `lay` (optional): joins end to end along x or z.
- `interior` (the inn): `{name, area: {min, size}, cutaway: [prefixes], camera, height, sun, ambient, lamps}`, as in a
  level's `interiors`, relative to the piece.
- Turning a piece turns its blocks, lights and interior (area, lamps, `camera.yaw`) with it.
- Objects are named `<id>`, `floor_<id>`, `<id>_water`, `<id>_flowers`; the inn's are `floor_inn`, `inn_room`,
  `inn_front`, `inn_roof`. A second inn on a map needs its objects and cut-away prefixes renamed.
- Water, sway grass and flowers have a second UV map: never merge them with meshes that have none, and don't give
  large plain faces one (the curved world stops subdividing them).
- Hanging pieces (banners, ivy, wall lantern, waterfalls) sit on the north edge (z −0.5) of their cell.
- `grounds`: `{id, name, texture, color, tile: [cells, cells], material, edge: tufts | soft | stones | straight,
  over: [ids it is drawn on top of]}`. `cliffs`: `{id, name, texture, material, color, tile, fringe}` (`fringe`: grass
  hangs over the top edge). Textures are project paths.

Material and object names keep the meanings in PLAN.md §6.1.

**Own pieces and Blender** (`lib/map/BLENDER.md`; `server/{blender,pieces,maps}.mjs`, `tools/blender/studio/`): every `.blend` saved in
`art/pieces/` is a piece with the file's name; collections with a name of their own are a piece each. Studio has Blender make the same
kind of files as the kit's into `art/pieces/built/` (never into `kit/`, where the kit's export deletes what it doesn't know), and serves
`/kit/catalog.json` with them in it: ids `my_...`, `own: true`, category `My pieces`, files `/kit/own/...`. A model that is broken or gone
keeps its last good version.
- Their materials are named `own_<name>_<hash of the picture>` (`glow_own_`, `sway_own_`, `_cut` at the end), so a changed picture is a
  new material for whoever keeps them by name. Colours are pictures too; bigger ones than about 80 px per unit are made smaller.
- Footprints come from what is lower than a person; `floor_*` objects are walked on, `col_*` block, and the add-on's panel can say
  otherwise for a whole piece. Point lights in the model become its lamps.
- A **variant** of a kit piece (`variant.py`) isn't cut out of its `.glb`: the kit's own scripts put it together once more, and every face knows
  the part it belongs to (`Mesh.part` and `@named` in `tools/levels/shapes.py`, set in `kit.py` and `export_kit.py`; they change nothing about
  the models). Each part is an object in Blender. A new shape for the kit should name its parts too; without a name it's split by material.
  A variant that wasn't changed comes out as the original, triangle by triangle: `tests/blender.test.mjs`.
- A variant's untouched pictures keep the kit's material names, so everything that goes by them holds (leaves, water, glow) and the pictures
  are shared. One that was painted on becomes `own_...`, with `leaf_`, `water_` and the like kept in front.
- The kit's parts (`kit_parts.py`) are an asset library in `.studio/blender-kit/`. `art/pieces/.blender_project/` makes that folder a Blender project
  which has the library, so none of the person's settings change. A project's library can only link, append or pack; it appends.
- A map opened in Blender is a new file in `art/maps/blender/` each time, without a level id, so nothing leads back to the map or the level.
- Blender is started without a shell, with fixed arguments, `--disable-autoexec` always, and in the background also `--factory-startup
  --offline-mode`; one at a time, 3 minutes at most. `.studio/blender.json` can name another program, never one inside the project.

**Ground**: every cell has four corner heights (as RO's maps do), so slopes and cliffs are the same tool:
where neighbouring cells' edges differ, the builder makes a rock face. Painting is a layer of ground kinds
(`art/textures/*.png`: grass, dirt, cobble, ...) at 4 samples per cell, blended with ragged pixel-art edges
into one picture at 32 px per cell. Water is an area with a level, over ground dug below it.

**`art/maps/<id>.map.json`** (`lib/map/model.js`; version 1). Things take a line each and so does a row of a layer, so a small
edit is a small diff.
```json
{"version": 1, "id": "greenhollow", "name": "Greenhollow", "notes": "...", "grid": {"min": [-28, -24], "size": [60, 48]}, "border": 8,
 "terrain": true, "scenery": null, "edge": "drop", "edge_depth": 10, "seed": 11, "max_step": 0.6, "max_slope": 1.3,
 "music": "audio/bgm/meadow.wav", "indoor_music": null, "player_spawn": [-1, 16],
 "grounds": ["grass", "dirt"], "cliffs": ["cliff_rock"],
 "water": [{"id": "w1", "name": "Stream", "level": -0.35, "wade": 0.15, "flow": {"points": [[17, -9], [16, 2]], "width": 3.2, "speed": 1.1}}],
 "falls": [{"id": "f1", "x": 17, "z": -10, "yaw": 0, "width": 4, "top": null, "bottom": null}],
 "pieces": [{"id": "p1", "piece": "crate", "x": 7.5, "z": 4.5, "y": null, "yaw": 0, "scale": 1}],
 "spawners": [], "warps": [], "lamps": [], "npcs": [], "interiors": [],
 "heights": ["0*30 1.5 1.5/2/1.5/2 2*44"], "paint": ["a120b8a176"], "wet": [".40a3.33"]}
```
- `grid` is the level's; `border` adds painted cells around it that nobody walks on (with it, at most 256 a side). The layers
  cover both, a text per row, north first. A layer that is all zero is left out.
- `heights`: four corners per cell, `NW/NE/SW/SE`, or one number for a flat cell; `2*44` is 44 such cells. Neighbours whose
  corners agree make a soft hill, others a rock face.
- The other layers are letters with a count (`b8` = eight `b`): `paint` (4 × 4 per cell: `a` = `grounds[0]`), `rock` (what the cell's
  faces are made of: `.` = `cliffs[0]`, `a` = `cliffs[1]`), `walk` (`.` as the map says, `#` blocked, `o` open), `wet` (`.` dry, `a` =
  `water[0]`), `cover_short`, `cover_tall`, `cover_flowers` (how thick plants grow, `.` to `i` = 9).
- `y: null` stands on the ground, `top` / `bottom: null` fall from water to water. `yaw` 90 turns south to east. Ground more than
  `wade` under water is blocked, and so are cells steeper than `max_slope` (the game itself never looks at that).
- `edge`: `drop` (cliffs down to a hazy valley `edge_depth` below) or `land` (the ground goes on). `seed` moves every random detail.
- The level's lists are as in `.level.ron`. Lamps and rooms of pieces are not in them; the export adds those.
- `scenery`: a `.glb` the map stands on, merged in unchanged (`terrain` is then usually false).
- `raised` and `ramps` (left out while empty): paved paths on masonry with stairs or a ramp at their ends, and ramps of earth, rock or stone.
  They lie over the layers, which stay as they were: `lib/map/surface.js` works out what is seen and walked on. `lib/map/RAISED.md` has every field.
  ```json
  "raised": [{"id": "r1", "name": "", "points": [{"x": -9.5, "z": 12.5, "y": 3}, {"x": -9.5, "z": 4.5, "y": 3, "pad": [7, 7]}], "width": 3, "paving": "paving",
    "edge": "castle_stone", "rail": "none", "climb": "stairs", "steep": null, "start": {"kind": "stairs", "length": null}, "end": {"kind": "join", "length": null}}],
  "ramps": [{"id": "ramp1", "name": "", "kind": "earth", "from": [12, -8], "to": [12, -16], "low": null, "high": null, "width": 3, "ground": "dirt", ...}]
  ```
- `castle_stone` and `rubble_stone` in `cliffs` are **built**: straight walls with coping, slanted where they run down a staircase of cells.
  `castle_stone:parapet` (or `kerb`, `battlements`) also has that on its edge.
- One height per cell also means: **no way through under a raised path**, and no path over a stream without damming it. Use a bridge of the kit for that.

**`lib/map/`** is the builder without its interface; `index.js` lists it. Every edit changes the map in place and returns what it touched;
`live.js` turns that into the few meshes, parts of the picture and cells to show anew. `live.problems()` (and every
export) names what would spoil the level: places nobody can get to, pieces inside each other, in water or over an edge. No DOM: it runs in Node and in workers alike.

**Export** (`lib/map/export.js`; `node tools/studio/bin/build-map.mjs <id>` from the command line) writes
`assets/levels/<id>/<id>.glb` (`floor_ground_*`, `floor_steps_*` (stairs of raised paths), `cliff_*` (rock and masonry), `water_*`, `waterfall_*`, `sway_*`, props named after their piece, and `col_*`
boxes over exactly the cells the builder shows as blocked) and `<id>.level.ron`, whose first line says it was made by the Map Builder.
Levels without that line are never overwritten. Levels made in Blender open with their `.glb` as fixed scenery, and only their
`.level.ron` is saved. `greenhollow` is the example (`examples/greenhollow.mjs` makes it).

## 7. Characters

**The rig** (`lib/rig/`): a 3D skeleton with simple volumes, posed per animation frame, drawn straight to
pixels (limited palette ramps, dark tinted outlines, no smoothing) from the game's 8 directions. It makes
a clean, consistent first version of every frame, for the base body and for costume parts fitted to it.
The artist then draws over it.

**A character project** is a folder, `art/characters/<id>/`:

| File | What it holds |
|---|---|
| `character.json` | everything but the pictures: canvas size and ground point, the rig's settings, palette ramps, animations (`views`, `frames`, `fps`, `looping`, `hit_frame`) with the anchors (neck, both hands) of every frame, layers, costumes, what was exported. The format is at the top of `lib/character/model.js` |
| `layers/<id>.png` | one layer, finished: a cell of the canvas' size for each frame (row = animation × view, column = frame), so any paint program can open and change it |
| `layers/rig/<id>.png` | what the rig drew for that layer; only there when someone painted on it |
| `preview.png` | small pictures for the gallery: a row for the body and one for each costume, a column for each frame of the walk |

Version 1 is in use: files saved with it must keep opening without a loss (`tests/character/first-character/` is
one of them).

**Hand paint is never lost.** A layer that the rig made keeps two pictures of each frame: what it shows, and what
the rig drew. *Where they differ is hand paint*, painted or rubbed out; nothing else has to be marked or kept in
step. When the rig draws again (other proportions, clothes, a pose), every pixel that a hand changed stays as it
is, and the new drawing shows everywhere else (`redrawn` in `lib/character/cel.js`). Rules that follow from it:

- If only a colour of the rig changes, hand paint in the old colour's tones takes the new ones along.
- Hand paint stays where it is on the canvas; it doesn't follow a pose. Before drawing again the tool says how
  many painted frames there are, and undo brings all of it back.
- When a part is taken off, what was painted on it moves to a layer of its own, "Painted on: ...".
- Without a `layers/rig/<id>.png` the whole layer is the rig's. `print` in `character.json`, a fingerprint of the
  picture, tells if that's still so: when another program changed the file, the rig draws the layer once more to
  tell what was painted.
- `rig.drawn` and `costume.drawn` say what the frames were last drawn from, so the tool knows when the sliders
  are ahead of the pictures.

**Beginning without the posable body.** A project can also begin blank (empty frames for the animations the game asks
for, with its usual speeds and directions), from a sheet of the game (a copy, taken apart), or from a picture with even
cells; `rig` is `null` then, and the Dress and Pose modes aren't shown. All else is the same. For these:

- a layer of the kind `ref` can lie under or over the drawing to look at; it's never exported. With `guide` it says
  what it shows (`"rig"` for the posable body, or a sheet), so new animations get its pictures too.
- `headless: true` says that the character is drawn without a head and the game puts one on: previews show one of the
  game's heads, and the export begins that way. Files without it are characters with a head of their own.

**Costumes are copies that stay linked**: a costume is a set of its own layers over a *shared* base body. Painting
the body changes every costume. A costume can

- `hide` layers of the body, put its own between them (`z`), and cover pixels with masks: layers that take away
  what's under them, only in this costume. The rig makes one for hair under a hat ("Tucked in"); others are drawn
  by hand.
- show another costume in other colours: `of` and `recolour`. It has no layers, so it follows that costume.
- be `detached`: it gets copies of the body's layers, and nothing reaches it any more.

**Files that others change.** The page listens to `/api/events`: a layer painted in Aseprite, Krita or Photoshop is
offered to be loaded; if it was also changed here, the person chooses. Unsaved work is kept in the browser
(IndexedDB) and offered the next time.

**Views**: `Five` (S, SW, W, NW, N; the east side is mirrored), `Two` (SW, NW) or `One`, as the game reads them.

**Animations the game asks for:** `idle`, `walk`, `sit`, `stance`, `attack`, `attack_sword`, `attack_rod`,
`attack_bow`, `cast`, `hurt`, `dead` (missing ones fall back to `idle`).

**Export** writes, for each costume, `assets/sprites/<name>.png`, `.frames.ron`, `.sprite.ron`, and
`.weapons.ron` from the rig's hands (so the game's weapon sheets sit in the hand). Either in one piece, or
headless with `.heads.ron` from the neck, to wear the game's head sheets and hairstyles.
Scale: 32 px per unit, a person about 96 px tall, like the current sprites.

- Frames are cut to what's drawn at the left, right and top, but all keep the sheet's lowest edge, so the pivot is
  one for the sheet: `Feet`, or `FromBottom` when something reaches below the ground point.
- The composed character in the game equals the editor's picture, pixel for pixel; tests hold it to that.
- `export` in `character.json` keeps the settings and the version of every file written. Exporting again asks first
  when one of them was changed since, or wasn't made here. `skipped` lists the animations that were left out by hand;
  those that are still empty stay out by themselves, because nobody could be seen while they play.
- The game's bow brings a look of its own (`items/bow.item.ron`), so a costume's `attack_bow` only shows in the
  game for a bow without one.

## 8. Rules for working on this

- One Rust build at a time on this PC (memory), and at least 5 GB of the disk stay free.
- Don't commit, stash, reset or check out: there is unfinished work in the tree.
- Don't touch the user's sprites, `.blend` files, or anything another part owns.
- Try things for real: browser tests drive Edge headless (`tests/browser.mjs`) and take screenshots; the
  game takes them with `--screenshot out.png --frames 240 --mute`.
