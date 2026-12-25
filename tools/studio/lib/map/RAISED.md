# Raised paths, built edges, ramps and waterfalls

For whoever builds tools on `lib/map`. The first three are optional in the map file; a map without them builds as before.

| | What | Where it is kept | Code |
|---|---|---|---|
| **Built edge** | a cliff painted with stone: straight wall, coping, foot course, corner stones, maybe a rail | layer `rock`, list `cliffs` | `paintRock` |
| **Raised path** | a paved way on masonry, with stairs, a ramp, a wall or nothing at each end | list `raised` | `raised.js` |
| **Ramp** | earth, rock or stone | list `ramps` | `ramps.js` |
| **Waterfall** | water that runs over the ground there is | list `falls` | `falls.js` |

Paths and ramps lie **over** the map's own ground and never change it: move, widen or delete one and the ground is as it was. All
functions return a `Dirty` (or `null`), work with `beginEdit` and `live.apply`, and may be called on every pointer move (about 20 ms with
`live.apply`; 30 ms for a new width or an earth ramp).

## Raised paths

```js
const { raised, dirty } = addRaised(map, {
  points: [[-10, 12], [-10, 4], [-4, -2]],   // [x, z] or [x, z, y] or {x, z, y, pad}
  height: 1.5,                                // over the ground at the first point; or `level: 3` for a height of its own
  width: 3, paving: "paving", edge: "castle_stone", rail: "parapet",
  start: { kind: "stairs" }, end: { kind: "join" },
});
updateRaised(map, raised.id, { points, width: 4, end: { kind: "ramp" } });   // any fields; `start` and `end` may say only what's new
removeRaised(map, raised.id);
```

| Field | Values |
|---|---|
| `points` | `{x, z, y, pad?: [w, d]}`; `y` is a real height, not one over the ground. `pad`: a platform that many cells wide and deep around the point. One point alone is a square platform |
| `width` | whole cells, 1 to 24. Slanted runs are at least 2.8 wide, or nobody could walk them |
| `paving` | any of the kit's grounds; `edge: "stones"` and `"straight"` ones look right |
| `edge` | `BUILT`: `castle_stone`, `rubble_stone` |
| `rail` | `RAILS`: `none`, `kerb` (0.25 high, people step over it), `parapet` (waist high), `battlements`. The last two also stop people where the drop is small enough to step down |
| `climb` | `stairs` or `ramp`: how it gets from one height to another between two points |
| `steep` | rise per cell; `null`: stairs 0.5, ramps at an end 0.34, ramps between points take all the room there is |
| `start`, `end` | `{kind, length}`; kinds are `ENDS`: `stairs`, `ramp`, `wall` (a lookout), `join` (what is there has the same height). `length` in cells, `null`: as far as it needs to reach the ground |

- **Points** snap by themselves (`snapRaised(width, x, z)`): to the middle of cells for odd widths, to grid crossings for even ones. Between points that
  aren't in line at 90 or 45 degrees it puts a bend; `routeOf(raised)` gives the way it really takes (`own` is the point's number, -1 for a bend).
- **Level with something**: `level: round(groundHeight(map, x, z))` at the place that was clicked. `groundHeight` is the ground with paths and
  ramps on it, `baseHeight` the map's own.
- **Lift all of it**: `updateRaised(map, id, { points: raised.points.map((p) => ({ ...p, y: p.y + 0.5 })) })`.
- **Branches and crossings**: two paths of the same height have no edge between them. Start the branch at a point of the first, with `start: {kind: "join"}`. At
  different heights the higher one lies on top.
- **Stairs up**: an end may also climb, into a plateau that is higher than the path; its sides then are walls that hold the hill.
- **Drawing one**: `addRaised` with one point at pointer down, `updateRaised` with all points while it moves, all inside one `beginEdit`.

## Ramps

```js
const { ramp, dirty } = addRamp(map, { kind: "earth", from: [12, -8], to: [12, -16], width: 3, ground: "dirt" });
updateRamp(map, ramp.id, { kind: "stone", rail: "kerb" });      // the kind can change too
removeRamp(map, ramp.id);
rampInfo(map, ramp.id);                                         // {steep, long, low, high}
```

| Kind | |
|---|---|
| `earth` | any direction. Foot and top ease in and out, the banks beside it are soft and blend into the hill. `ground`: what its middle is painted with (`null`: nothing) |
| `rock` | over whole cells, with rock at its sides all the way down and a low rim: for a way cut into a cliff |
| `stone` | paved, with masonry sides: a short raised path along the grid or at 45 degrees. Takes `paving`, `edge`, `rail` and `climb` (`"ramp"` or `"stairs"`) |

`low` and `high` are heights at `from` and `to`; `null` (as made) takes the ground's own there and follows it when it changes. `ramp()` in `edit.js` still
changes the ground for good, as before; its foot and top now ease in and out too, as far as the middle stays easy to walk.

What a ramp does to its surroundings, without anything to set:

- **A painted one** (`ground`) is a little hollow, darker along its sides and has stones beside it. At both ends the paint runs out over grass and earth for about
  1.3 units in a ragged tongue; on cobbles, paving or planks it stops at `from` and `to`. With `ground: null` it is a plain slope.
- **The cliff beside an earth ramp** ends in a stone. A step lower than `CLIFF` (0.65) right beside the ramp becomes level ground, and a piece of cliff between two ramps
  with less than 2.3 units of rock left, up to 2.7 high, becomes a slope. All of this lies over the map's own ground, which stays as it is.
- **Where to put it**: `to` just behind the cliff's edge (half a unit), `from` in front of it, 2.8 units further out for each unit of height for an easy way (0.36 per
  cell), and at the very least `rise / (0.75 * map.max_slope)`, or nobody can walk it.

### Ramps and stairs that a drawn path makes by itself

`drawnclimbs.js` works them out from the ground without drawn paths (`bareSurfaceOf`), and `surface.js` joins them to `map.ramps` where it lays those: `[...ramps, ...climbs]`. They have the
same form and ids of their own ("path1 step1"), and `by`, the id of their path. Nothing of them is saved. How they're chosen is in DRAWN.md, "Up a cliff".

- A ramp is straight. Where a path bends within its length, the path leads straight from one end of the ramp to the other (`layOf`), or its paint and that of the ramp would part.
- Two ramps with less than 2.3 units of rock between them make the cliff there a slope by themselves.

## Shores and hollows

The strip of sand along water follows the waterline at about a third of a cell, whatever cells it crosses (`GroundPainter.shores`): dry cells beside water have a shore too,
if their ground goes on from the water's without a step. Water with straight banks has none.

A hollow of up to 80 cells that water is dug through fills up as a whole. Beside it, and at larger ones, a bank stays as at a cliff's edge.

Water that is dug where other water is lies flush with it: `streamGround` and `shoreLevel` count that water, not its bed. So the interface shouldn't work out a level
from `groundHeight`; it calls `digStream` without `level` and passes `under`, and `shoreLevel(map, x, z, radius, under)` for ponds. Where waters that differ by up to 0.7
touch, the surface of the higher one slopes down to the lower over one cell. No stones lie at a cliff's foot where a waterfall comes down (`inFall`).

### Where two waters meet

- A stream that begins or ends at water of its level goes right into it, with no shore, foam or step between them. Over the first few cells its current fades into the still water
  (`currents`). All this is only looks: maps of before have it, too.
- Where the levels differ by more than 0.7 the water rushes down in one cell, up to 3 units; over a cliff it doesn't, that takes a waterfall.
- `waterSurface(map, i)` gives the same object again as long as nothing changed that it comes from. Whoever shows it can compare.
- A pond ends in a round shore, unless a ramp or a hollow made by hand cuts through it. `openShores(map)` → `[{ water, cells }]` finds those places, `dryRamp(map, id)` raises the
  ramp out of the water, `mendShore(map, id)` puts a bank there. `checkMap` names what helps in `fix`: `"connect"`, `"dry"` or `"shore"`; the page's buttons are in `waterways.js`.

## One path that joins another

`joinAt(map, x, z, width, skip)` says where a path of that width joins another one if it begins or ends at a place: `{ x, z, y, on: { list, id } }` on the other's middle line, or
`null`. The place may lie beside the other path, as long as the new one would reach into it. Without that, a path that begins on another one's border overlaps it by half
and gets stairs of its own. Give the new path's end that place, its height, and `kind: "join"`. `skip` is the new path itself, if it's on the map already.

## Walls and gates on a path

`restHeight(map, kit, piece)` (`live.rest(piece)`) says how high every piece stands; nothing else should work it out by itself (`resting.js`):

- **Gates** (an opening with something solid on both sides) rest on the ground under their feet. A path of 1.5 through a castle gate simply runs through it, whichever was
  there first. Only when nine tenths of their feet are on a path or platform do they stand up there. A gate without anything over people's heads (`fence_gate`) stands on the path.
- **Walls** that a path crosses keep the height of the ground, so their top stays level. On a path, along its edge or on a platform they stand on it.
- **Fences and garden walls** that would vanish in a path stand on it.
- **Problems** says when a wall hangs in the air, and when a path is too high for a gate: `kit.headroom(id)` is how high its opening is (castle gate 4.27, open gatehouse 3.9, stone
  arch 3.7, palisade gate 3.1, village gate 2.7), and people need 2.1.

## Built edges

```js
paintRock(map, brush, "castle_stone");                          // or "rubble_stone"
paintRock(map, brush, "castle_stone", { rail: "battlements" });  // stands in map.cliffs as "castle_stone:battlements"
cliffKind("castle_stone:battlements");                          // {rock: "castle_stone", rail: "battlements", built: true}
```

It works on the ground as `raiseCells` and `setCells` make it. Where such a cliff runs down a staircase of single cells, the wall is
built straight at 45 degrees; the half-filled cells there can't be walked on.

## Water at an edge

Water never floods ground that lies lower than its surface, unless that is a closed hollow of up to 250 cells. So `digStream`, `digPond`, `paintWater` and `strokeWater`
stop at a cliff that goes down and on slopes, without a `where`; the ground below stays as it was. A bank of 0.08 stays at the edge, and a waterfall runs over it.

- `digStream` without a `level` takes it from the ground on its way: `under` (0.3) below the lowest. What lies behind the cliff it ends at doesn't count, so a line that runs a
  little past the edge does no harm. `streamGround(map, points, { width })` says what it finds: `{ low, high, edge }`.
- A stream that ends up to `width / 2 + 1.5` before or behind an edge runs up to it in its full width.
- `shoreLevel(map, x, z, radius, under)` is the surface for a pond dug at a place; one on a hill stays up there.
- With `where` the caller says where the water ends: no bank is left there.

## Waterfalls

```js
const place = fallPlace(map, x, z, { width: 3, reach: 2.5 });   // the best place near a click, or null: {x, z, yaw, width, top, bottom, above, below}
if (place) addFall(map, { x: place.x, z: place.z, yaw: place.yaw, width: place.width });
fallParts(map, fall, kit);       // its meshes around (0, 0, 0): put them at (fall.x, 0, fall.z), turned by fall.yaw. [] if no water can fall there
checkFalls(map);                 // [{fall, message, place: {x, z, yaw} | null, connect?}]; also in live.problems(), where: "falls:<id>"
fallCourse(map, fall).strips;    // how the water runs, strip by strip

fitFall(map, place);             // the same place, as wide as the water that comes over that edge, and facing straight away from it
connectFall(map, fall.id);       // digs what is missing between a fall and the water near it: {dirty, above, below, pool} or null
joinFalls(map, water.id);        // the same for the falls near water that was just dug
digDown(map, points, { width }); // a stream that falls at each cliff on its way: {dirty, waters, falls, edge, uneven}
```

- The water follows the real ground: it comes from the pond or stream up to 2.2 units behind the edge (or wells up between stones, if there is none), flies off
  the edge, or runs down a slope, and goes on over the ground for up to 3.5 units if there is water to reach. The edge may run to and fro by 1.5 units on
  either side of where the fall stands. So `x`, `z` and `yaw` needn't be exact, and changing the ground under a fall changes the fall.
- `fallPlace` takes about 4 ms, little enough for every pointer move. `{wet: true}`: only where it lands in water. `{yaw}`: only that way.
  It answers in steps of 45 degrees, and `fitFall` turns that to how the edge really runs. `above` and `below` are ids of bodies of water, or `null`.
- **Falls beside each other are one sheet** (`fallSheets` in `fallsheet.js`), round corners and at a slant, too: it follows the edge smoothly, not cell by cell. What two of them
  cover is drawn once, and `checkFalls` names the ones that aren't needed.
- **Water that belongs to a fall is led to it**, up to 6 units, at the water's own level and as wide as the fall. Without any at its foot it gets a small pool. Nothing of that
  happens to a map by itself: only when a fall is placed or water dug near one, or with "Connect them".
- **A stream over a cliff** (`digDown`): the ground has to drop by more than 0.7 at once and stay down, so slopes and hollows don't count. Down a lower step (0.45 to 0.7) the
  stream goes on 0.5 or so lower, without a fall. Uphill it never falls: there it is cut into the ground, and `uneven` says so.
- `fallCourses`, `fallSheets` and `fallParts` give the same objects again until the ground near a fall, the water or a fall changes, as `waterSurface` does.
- A problem's `place` is the nearest place where the same fall would work, for a "Move it there" button: `updateFall(map, id, place)`.
- `top` and `bottom` are only for heights that aren't in the ground, as over a modelled scenery. `null` is right everywhere else.

## Natural rock

Rock leans back by about half a unit, starts under a rim of turf and ends in a stone where the drop gets lower than 0.65; lower than that the ground is a round bank.
Nothing to set: heights and `paintRock` make it.

## For the tools

- `raisedAt(map, x, z)` → `{list: "raised" | "ramps", id}` or `null`: what was clicked. (Earth and rock ramps are ground and not found this way: use `from`, `to`.)
- `raisedInfo(map, id)` → `{climbs: [{rise, long, steep, x, z}], start, end}`; `start` and `end` say where that end arrives: `{x, z, y, there, steep, long}`,
  `there` is the height of what is there (`null`: off the map). Good for labels like "0.5 per cell, 6 cells".
- **Clear what's in the way**: `PLACES.shape(raisedShape(map, id))`.
- `live.problems()` says when a path is too steep, leads nowhere, doesn't meet what it should join, can't be reached, or goes through a house
  (`where` is `raised:<id>`, `ramps:<id>` or `pieces:<id>`).
- `Changes` has nothing new: masonry and steps are parts of `cliffs`. A `Dirty` may have the flag `raised`.
- Whoever reads layers by hand: `surfaceOf(map)` has `heights`, `paint` and `grounds` as they are seen, in the same form as the map's. Brushes show and change
  `baseHeight`. Under a path the ground can still be changed; it shows when the path is gone.

## What can't be done

**One fall round a sharp corner**, or off opposite sides of a hill: that takes two falls, one for each side. Beside each other they are one sheet.

**No way through underneath.** The game keeps one height per cell, so a path is solid down to the ground, and a stream it crosses is dammed. Leave a gap and lay one
of the kit's bridges over it, with a path that ends in `wall` on either side at the height of the bridge's deck.
