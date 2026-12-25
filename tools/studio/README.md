# Studio

Three tools for making the game's content. They run in your browser, on this computer only.

| Tool | What it's for |
|---|---|
| **Map Builder** | shape the ground, paint it, place houses, trees and people, and play the result |
| **Story** | the characters, what they say, their quests |
| **Character Creator** | pixel-art bodies with their animation frames, and copies of them in other clothes |

## Start

Double-click `studio.cmd` in the project's main folder. It needs [Node](https://nodejs.org) 20 or newer, and nothing else.

Keep its black window open while you work: closing it stops Studio. If you had it open during an update of Studio itself, close the
window, start `studio.cmd` again and reload the page.

## The Map Builder

Make a new map, or open one of yours. The tools are on the left, each with its key:

| Key | Tool | |
|---|---|---|
| 1 | Select | choose, move, turn, copy and delete what's on the map |
| 2 | Ground | **Layout** for blocks at fixed heights, and brushes for hills |
| 3 | Draw | paths, fences, hedges, walls and raised paths, drawn by hand; ramps, stone edges for cliffs |
| 4 | Paint | grass, dirt, paving, plants, with a brush |
| 5 | Water | ponds, streams, waterfalls |
| 6 | Pieces | houses, walls, fences, trees and your own models |
| 7 | People | people, monsters, ways to other maps, lamps, where players start |
| 8 | Walking | where people can walk |

**?** shows all the keys. The ones worth knowing:

| Key | |
|---|---|
| `Page Up`, `Page Down` (or `+`, `-`) | lift or lower the block of ground under the pointer by one step |
| `J` | another height for that step |
| `R` | turn the chosen piece |
| `B`, `G`, `T` | look from anywhere, as in the game, or from the top |
| `M` | show heights |
| `P` | walk around on the map, here in the page |
| `F5` | save, and play it in the real game from where the pointer is |
| `Ctrl+Z`, `Ctrl+Y` | undo, redo |
| `Ctrl+S` | save, and build the level the game loads |

At the bottom right it says where your work is. **Saved, but not in the game yet**: your map is safe, but the game has no level made from it.
**Put it in** makes that level. **The game has an older version**: the level was made before the map's last change. **Update it** makes it again.

A good order: rough heights with Layout first, then paths and ramps, water, paint, houses, plants, and people last. **Problems** lists
what's wrong with the map, such as a place nobody can reach.

### Drawing paths, fences and walls

Take **Draw** (`3`), choose what to draw, and drag it over the map. Draw a path through a fence or a wall, and it opens there by itself.

| | |
|---|---|
| Drag | draw freely |
| Click, click, `Enter` | from corner to corner |
| `Shift` | keep it straight |
| End where you began | close it into a ring |
| Mouse wheel while you draw | a wider path, a higher wall |
| Point at it, pull a dot | bend it; pull an end to make it longer |
| Click a gate | gate, gap, arch or closed |
| **Take away**, then drag (or `Alt` and drag) | rub a part out |
| `Del` | take away what you point at |

What's drawn answers what's around it:

- **A path over water** builds a bridge, of wood or of stone. If it ends in the water, it becomes a jetty.
- **A path up a cliff** builds its way up: stone stairs for a paved path, a ramp for any other.
- **A fence or a wall** stops at a house, at stairs or at the water and goes on behind it, and joins the other fences and walls it meets.

Move the path, and its gate, bridge or stairs go with it. That's so for everything drawn here; a gate in a wall made of single **Pieces** stays where it is.

### Taking things away

**Paint**, **Plants** and **Pieces**, **Scatter** have the same **Take away** button for grass, flowers and whatever was scattered. Anything else:
choose it with **Select** and press `Del`.

### Streams, ponds and waterfalls

- **A stream** that runs into a pond or another stream joins it. Draw it over a cliff in one go: the waterfall is built at the edge, and the stream goes on
  below.
- **A waterfall**: **Water**, **Waterfall**, then click a cliff's edge. It takes its width from the water there. Waterfalls beside each other become one. If a
  pond or a stream is near, above or below, a channel leads the water there.
- **Water that is there already** changes only when you say so: **Problems** has the buttons **Connect them** (a waterfall and its pond), **Give it a shore**
  and **Dry it up there** (a pond over a ramp).

### Your own models from Blender

1. **Pieces**, then the kind **My pieces**, then **New piece in Blender**. Blender opens with a figure to show how tall a person is.
2. Build your model there and save it with `Ctrl+S`.
3. Some seconds later it's in the list. Save it again, and every map that uses it gets the new version.

The files are in `art/pieces/`; `README.txt` there has some tips.

### Another version of a house, a fence, a tree

Right-click it on the map or in the list of pieces, and choose **Make a variant in Blender**. Blender opens a copy that comes apart into
named parts: roof, door, window, chimney. Change what you like and save. The original stays as it is.

- For a fence or a wall, begin with the shortest length, so that a line of it can end anywhere.
- **My pieces**, then **The kit's parts in Blender**, lets you drag doors, windows and barrels from other pieces into yours. It takes some
  minutes to get ready, once.

### A map in Blender

The map's name at the top, then **Open a copy in Blender**. It really is a copy: what you change there doesn't change your map.

## Where your work is

| Folder | |
|---|---|
| `art/maps/` | your maps, as the Map Builder keeps them |
| `assets/levels/<map>/` | what the game loads. Made from the map each time you save |
| `art/pieces/` | your own models |
| `art/characters/` | your characters |
| `art/story/`, `assets/story/`, `assets/npcs/` | notes, characters and quests, conversations |
| `.studio/backups/` | older versions of the files that Studio has written over. The oldest go when there are many |

The levels made in Blender (`test_field`, `meadow`, `training_area`) can be opened to change who and what stands in them. Their ground is
changed in Blender.

## For programmers

- `DESIGN.md`: how it's built and what the parts promise each other. `lib/map/RAISED.md`: raised paths, ramps, built edges and waterfalls.
  `lib/map/BLENDER.md`: the connection to Blender.
- All tests, from the project's main folder: `node --test "tools/studio/tests/**/*.test.mjs"`. They work on copies of the project and use
  Edge without a window. A few minutes; one folder at a time is quicker, such as `"tools/studio/tests/map-ui/*.test.mjs"`. With
  `STUDIO_GAME=1` set, those that open the real game run too.
- Build a map without Studio: `node tools/studio/bin/build-map.mjs <id>`, or `--all`, or `--check` to only look for problems.
- Another port: `studio.cmd --port 5200`.
