# Drawn things that answer each other

The owner's words: *"change the builder controls and add logic to it like Tiny Glade ... so I can draw a fence, and if I drew a path through
it the fence will have an opening or a gate automatically"*.

This is the plan and the contract between `lib/map` (what drawn things are, and their rules) and `web/map` (how a hand draws them). Whoever
finds that something here doesn't work changes it here and tells the other side.

## The idea

- **You draw lines, not pieces.** A fence is one thing with a course, like a raised path: pull it, bend it, lengthen it, take it away.
- **Openings aren't placed, they follow.** The map keeps only what was drawn. Gates, gaps, posts, bridges and steps are worked out from what
  crosses what. Move the path and the gate moves along; take the path away and the fence is whole again.
- **It happens while the hand still moves.** The gate appears the moment the path being drawn touches the fence, not on release.
- **The person has the last word.** Every opening can be made something else (gate, open, arch, closed), and that is remembered.

## What the map keeps

Two lists in `.map.json`, left out while they're empty (as `raised` and `ramps`). A map without them opens, saves and builds byte for byte as
before.

```js
drawn: [{
  id, name,
  kind: "fence",                    // DRAWN: fence, palisade, low_wall, hedge, hedge_roses, hedge_violet, castle_wall, castle_wall_low
  points: [[x, z], ...],            // the course goes through them as a smooth curve; two in a row at the same place make a sharp corner
  closed: false,                    // all the way round
  height: 1,                        // times its usual height, 0.6 to 2
  choices: [{ x, z, as: "open" }],  // what the person made of an opening: gate | open | arch | closed. Holds for the crossing nearest to it
}],
roads: [{ id, name, points, closed, width, ground }],  // a path on the ground. Lies over `paint` and never changes it
```

`points` are few: what the hand drew, made simple (a drag of 20 cells gives some 4 to 8 points). They're also the handles.

## The rules

Worked out by one function from the map, in this order. Same map, same result; nothing of it is saved.

| What meets | What happens |
|---|---|
| a path and a fence, palisade | up to 3 cells wide a gate, open; wider a gap with a post on each side |
| a path and a hedge, garden wall | up to 3 cells a gap with posts or pillars; wider ones and `arch`: the stone arch |
| a path and a castle wall | the gate with its arch, as wide as the path needs |
| a raised path and any of them | the same, at the path's height; what's left of the line ends at the path's walls |
| paths that were painted (layer `paint`) | the same as drawn ones, if it's plainly a path that leads through: 1 to 8 cells wide, and going on on both sides |
| a line that ends near its own start (3/4 of a cell) | it closes |
| a line lengthwise on or beside a path | it stays; nothing is opened there |
| two lines of one family that cross or end at each other | they share a post, pillar or tower |
| two of different ones | the weaker one ends at the face of the stronger one, and goes on behind it |
| a line drawn over an equal one | it isn't there twice: it ends there, and begins anew where it leaves |
| a line and a house or tower, or a wall made of pieces | it ends flush at the wall, and goes on behind it |
| a line and water | it stops at the bank and goes on at the other side, each end with a post |
| a path and water | a bridge that fits: footbridge, wide, or stone for paved paths and over a gorge; a jetty if the path ends in the water |
| a line and a bridge | it ends beside its railing, on both sides |
| a path and a step in the ground of more than 0.45 | stone stairs for paved paths that lead up along the grid or at 45 degrees, an earth ramp for the others |
| trees and bushes on it | they make way, as they do already (`clearing.js`) |

An opening is square to the line, as wide as the path *there* (a slanting path needs more), and never nearer than half a cell to a corner or
an end: then it moves over or takes the end with it. Two openings that would touch become one. Nothing flickers: what a crossing becomes may
not jump to and fro while the hand moves slowly.

**At water** (`drawnwater.js`). What counts is what one sees: water stands where the ground lies below its surface, and 0.4 of a cell of it is enough. A bridge goes
straight from shore to shore, whatever the path does between them, on ground that is dry over all its width, and lies on the higher one of its ends. If the banks differ by
more than 0.35, or one end would come to the foot of a cliff, it goes on for up to 6 cells to a better place: from edge to edge over a gorge. It's made of the
kit's own pieces in a row (up to 60 cells), each up to an eighth smaller or larger than the kit's (`scale`), so that it's no longer than the water and a landing on both sides need. Where two
wooden ones meet, their railings share a post. Where the bed is deeper than the pieces' own legs reach, those go on down to it (`drawnpiles.js`): timber piles, or footings under piers of stone. In
`Changes` they are among the `cliffs`, with `cx: "piles"`. Where a bridge stands that somebody put there, or that of another path, no other is built.
The path isn't painted under the water. In the water no two lines meet.

**Up a cliff** (`drawnclimbs.js`). Stairs and ramps are laid into the ground like those of `map.ramps`, but the map doesn't keep them, and its own heights stay as they are.
So the ground, the rock, plants, walls beside them and walking follow without the page having to do anything; `Changes` has nothing new for them. `raisedAt` says `roads` and the
path's id for its stairs. An earth ramp takes 2.8 cells for each unit of height, in front of the edge as far as the path is free there (its beginning, the next step, a bridge), and
goes into the hill for what's missing. Stairs lie on the grid, half a cell wider than the path at least and up to the edge; the path swings over to their middle within 3 cells, and
gates stand where it really is. Nothing is built over the steps: a line stops at the side of the stairs and goes on behind them, and its gate is where the path is level (over an
earth ramp it does have one). A hedge ends a little earlier, for its leaves. The same holds for the stairs of a raised path, at its ends and on its way; across their foot a line has a gate.
Earth ramps lie on quarters of a cell, so that while a point is moved slowly the ground around them isn't built anew all the time. A paved path that's off the grid's eight directions by more than 13 degrees, or has too little room for stairs, has a ramp of its own paving. Two steps
up with too little room between them are one. Where there's no room at all Problems says so. None are made under a bridge, where the map has a ramp or raised path or stairs that
are a piece, nor for a path that runs along an edge. A bridge is worked out first, on the ground without them.

**At the edge of a cliff** a line that is drawn right on the edge, or a little beyond it, stands on top, and its foot goes down over the rock as far as it hangs out. Under a wall on the edge no
turf hangs over the rock (`rimsUnder`). A line that goes over a step stands on both sides of it.

**Where lines meet** (`drawnmeets.js`, `drawnbodies.js`). The families, the strong ones first: castle walls, garden walls, palisades, hedges, fences. An end that lies up to
3/4 of a cell before the face of another line goes on to it; one that sticks out no more than that behind it ends there. So a hand needn't hit it. Of equal ones the first in
the map's list stays where it is, the others come to it over their last 3 cells; at a corner, a gate's post or a post that's there already (0.6 of a cell) they come to that.
What they share is like the taller one. Pieces that look like a drawn line are of its family, and a drawn fence takes the posts of a fence that is a piece; every line
ends at houses, towers, ruins and tents, and at wells and other things of more than 2 cells, but not at trees, plants, rocks and small things. How large a house is, is in
the kit's `blocks` (`SLIMMER` has those whose model is smaller; a test compares them all with the models). `points` never change by it: a handle may lie a little beside where its end stands.

## How it looks

Built of the same parts as the kit's models (`drawnbuild.js`): their measures, textures, worn edges and shades, but laid along the course, so that nothing
is stretched and an arch is as wide as its path. Posts, logs and stones stand at an even distance, at most a sixth more or less than the kit's,
closer where the line bends. They are counted from the beginning, so they stay where they are while the end is pulled. Fences and hedges follow the
ground's slope; walls go down in steps and reach the ground everywhere. Same materials as the kit, so the game draws it in the same style. In stretches
of about 8 cells, each an object of its own, so that only what hides the player fades.

The cells under a line are blocked, without holes to slip through at slants. Openings are free over the path's whole width.

## Functions (`drawn.js`)

```js
addDrawn(map, { kind, points, closed, height })   // { drawn, dirty }
updateDrawn(map, id, fields)                       // dirty
removeDrawn(map, id)
cutDrawn(map, id, from, to)                        // takes a part out: { left, right, dirty }, either may be null
                                                   // what's left stays where it was (within a tenth of a cell), for which a new end may get a few points more;
                                                   // each side has the choices made for its own openings. `left` keeps the id. Quick enough for every frame
joinDrawn(map, a, b)                               // two lines whose ends meet become one
addRoad / updateRoad / removeRoad / cutRoad / joinRoads   // the same for paths
simplify(trail, { straight, crossings })           // the points for what a hand drew; straight: only runs along x, z and at 45 degrees, over the middles of
                                                   // the cells, or with `crossings` over their corners: for what is an even number of cells thick (DRAWN[kind].even)
courseOf(thing)                                    // [{x, z, s, dir: [dx, dz]}], every quarter of a cell: for handles and for finding what's near. A sharp corner is
                                                   // there twice, once with each direction
nearestDrawn(map, x, z, reach)                     // { list: "drawn" | "roads", id, s, x, z, point?: index, end?: "start" | "end" }
openingsOf(map, kit, id)                           // [{ x, z, s, dir: [dx, dz], width, as, can: [as...], by: "roads path2" | "raised ..." | "ramps ..." | "paint", choice: bool }]
chooseOpening(map, id, { x, z }, as)               // null: as the rules say. `can` says what an opening can be made: at a bend or an end there is no gate
drawnParts(map, kit, id)                           // Part[][]: a list of parts (mesh.js) for each stretch
climbsOf(map)                                      // the stairs and ramps that paths make, as in `map.ramps`, each with `by`: its path's id
builtPieces(map, kit)                              // [{ id, by, piece, x, z, y, yaw, scale }]: the bridges that the rules add, as pieces that can't be changed
```

What the page needs besides, so that it knows nothing of the rules itself:

```js
DRAWN[kind]   // { name, piece, tall, thick, even }: a piece of the kit for its picture; how high and thick it is at height 1, for the handles
ROAD          // { width: 3, min: 1, max: 8, ground: "dirt", grounds: [...] }
AS            // ["gate", "open", "arch", "closed"]
moveDrawn(map, list, id, to)   // the whole thing, by `to([x, z]) => [x, z]`: takes its `choices` along. For moving, turning, pasting
```

- `s`, `from` and `to` are cells along the course from its beginning.
- A line being drawn is in the map from its first cell on, inside `beginEdit`: every frame `updateDrawn(map, id, { points })`. So the rules must
  bear a course of one point or of no length, and points that lie on each other: they give no parts then, and no error.
- `simplify` gets the whole trail again every frame. What it gave for the part drawn a second ago should stay as it is while the trail grows
  (settle from the beginning on), or the whole fence trembles while the end is being pulled.
- What `builtPieces` gives has `by`, the key of what it's there for ("roads path_2"): a click on a bridge chooses its path. It isn't in `map.pieces`. Whenever any of it changes,
  `Changes.built` is the whole list, else `null`: draw it like the map's pieces, `y` is there already. Their models are loaded with the map (`kit.needFloors`). In
  `Changes.drawn` a part that is a gate, gap or arch has `opening: { x, z }`, as `openingsOf` names it: a click on the gate finds it.

All that change something return a `Dirty` (new flags: `drawn`, for paths `roads` too) and work with `beginEdit` and `live.apply`. `addDrawn` and the
like give what they made beside it: `{ drawn, dirty }`, `{ road, dirty }`. `Changes` gets `drawn: null | {id, parts}[]`: the lines to draw anew, which may
be others than the one that was changed; one without parts is gone or has nothing to show. `parts` is one list there, and each part has `stretch`:
those with the same number are one object that fades together. Moving a point with everything that follows from it: at most 12 ms on a map like
Greenhollow is the aim (see "What isn't good yet"). So only what can look another way is made anew: rock only where a step in the ground is near the
change, a pond or waterfall only if something it depends on changed (`waterSurface` and `fallParts` give the same object again otherwise). `water` and `falls` in `Changes` are still whole lists: what stayed is the same object as the last time.

The ground itself is taken over as well while a brush raises it: `surface.js` lays the ramps anew only in the cells that changed, keeps the masonry if none is near,
and `climbsOf` asks only the paths that have looked at those cells. What comes out is the same as if the whole map had been worked out; `map-drawn-sculpt.test.mjs`
holds the two against each other.

**The ground's picture follows a few frames later**, as the shade does when the ground rises: painting it takes longer than all the rest.
`live.apply(dirty, { lazy: true })` only marks what a path or line changed in it, and `live.owes` is true. `live.settle({ ms: 6 })` paints for about as
long (one part of 8 by 8 cells at least), gives the rects it painted, and owes the rest. It begins where the last change was, or around
`near: [x, z]` if that is given: where the hand is. Call it once in each frame while `live.owes`; new changes may come in between. In the end every
pixel is as if all had been painted at once. `settle()` without `ms` paints all of it. Paint of the brush (`paintGround` and the like) isn't owed, its
rects are in `Changes.pictures` as before.

- A choice goes along with its opening when the path or the line is moved, by itself.
- Problems (`checkMap`) name them as `drawn:<id>` and `roads:<id>`.
- The lists are replaced, never changed in place, and so are the things in them: ask for a thing by its id again after every change.

## What isn't good yet

- **Speed where a ramp or stairs move.** `live.apply` while a road is drawn, measured in Node, 9 of 10 steps under: Greenhollow 8 to 9 ms (5 without stairs), a copy of `new_map` 17 to 19 (13 to 15),
  of `new_island` 15 to 19 (8 to 10). Single steps take 30 to 65 ms, most of them in the first stroke after the page was opened. The ground, 3 to 4 parts of the rock and the plants there
  really are other ones then. On a map with 14 climbs a step with two ramps takes 25 ms. The step from here would be to build a part of the rock in pieces, or a frame later.
- **Speed where the ground is raised near water.** On a copy of `new_map` about one step in nine takes more than 28 ms in Node, and single ones 50 to 60. In those slow ones
  `waterSurface` (14 ms) and the waterfalls (7) take nearly half of the time, rock and plants 7 each; what paths and ramps have to do with it, 3.
- An earth ramp may lie up to an eighth of a cell beside the middle of its path, and moves by quarters of a cell while it's pulled.
- A castle wall drawn one cell behind an edge has its face right in the rock's: there the rock stands out in front of its foot here and there, with a ragged border.
- Lines of one kind whose ends lie within 3/4 of a cell bend over to each other within their last 3 cells. In a thick wall one sees that swing.
- At the foot of stairs a few leaves of a hedge still reach over the kerb.

## How the hand works (`web/map`)

Key 3 is **Draw**. On top the things to draw, as pictures: Path, Fence, Hedge, Wall, Castle wall, Raised path; below them Ramp and Stone edge, which
were there already. Paint keeps its brush; its "Path" leads here.

| | |
|---|---|
| Drag | draws freely, as with a pencil; it becomes a smooth line |
| Click, click, ... | corner by corner; Enter or a double click ends it |
| Shift while drawing | straight runs, on the cells |
| Begin at the end of a line | goes on with it |
| End at its beginning | goes all the way round |
| Wheel while the button is down | wider or narrower (paths), higher or lower (fences, walls) |
| Point at something drawn | its handles show, without choosing it first |
| Pull a dot | bends it; pull between two dots: a new one |
| Pull an end | longer or shorter |
| Pull the side of a path, the top of a wall | width, height |
| Click an opening | gate, open, arch or closed, in a small row beside it |
| Alt and drag along something drawn | rubs that part out |
| Del | takes the thing under the pointer, or the chosen one, away |

Every one of them is one step for undo, and shows what comes of it while the button is still down.

Fences and walls made of pieces, as in maps from before, stay pieces. A path drawn through them opens them too (`web/map/gates.js`), once, as if
the gate had been put there by hand.

## In which order

1. A path drawn through a fence or wall **made of pieces** puts a gate into it.
2. `drawn` and `roads` with the rule for paths through lines, corners and ends, walking and export; Draw with free drawing, handles and choices.
3. Houses, other lines, water; the bridge; stairs and ramps.
4. Height by hand, rubbing out, joining.
