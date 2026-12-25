# The rig

Draws a clean first version of a character: a posable body, and hair, clothes, armour and weapons
fitted to it, for every animation frame and direction. The artist draws over the result.

Plain ES modules, no dependencies, no DOM: it runs in a page, in a Web Worker and in Node. The same
input always gives the same pixels. `index.js` is the public face.

```js
import { ANIMATIONS, defaultCharacter, renderFrame, renderSheet } from './lib/rig/index.js';

const frame = renderFrame({
  body: 'woman',
  view: 'SW',
  pose: ANIMATIONS.walk.frames[2],
  parts: [{ type: 'trousers' }, { type: 'tunic', params: { length: 0.4 }, colors: { main: '#a33a3a' } }, { type: 'hair_bob' }],
  palette: { hair: '#c8a050' },
});
// frame.layers: [{id, z, part, side, rgba}], back to front; each rgba is width × height × 4

const character = { ...defaultCharacter('man'), parts: [{ type: 'robe' }] };
const sheet = renderSheet(character); // one atlas per layer, and the anchors
```

## Functions

| Function | What it does |
|---|---|
| `defaultCharacter(preset)` | A new character as plain data: `{version, preset, body, palette, canvas, parts, animations}` |
| `makeBody(preset \| changes)` | A body. `changes` may name a `preset` to start from |
| `renderFrame({body, pose, view, parts, palette, canvas, shadows, trueEast})` | One frame: `{width, height, view, mirrored, layers, anchors}` |
| `renderFrames(character, {only, parts})` | Generator, one frame at a time: for progress bars and stopping |
| `renderSheet(character, {only, flat, skip, onFrame})` | Atlases: `{width, height, cell, columns, rows, layers, anchors}`; `anchors[animation][strip][frame]` |
| `frameList(character, only)` | The frames in atlas order: `{animation, view, strip, frame, row, column, pose, key}` |
| `flatten(frame, skip)` | All layers in one picture; `skip(layer)` leaves some out |
| `mirrorFrame(frame)` | The mirror image, anchors included |
| `makeRamp(colour, {contrast, shift, warm})` | `{tones: [5 × rgb], line, lineLit}`, dark to light, hue-shifted |
| `defaultPalette({skin, hair, eyes, underwear})` | Ramps for a body. `renderFrame` also takes the plain colours |
| `makePart(type, {id, params, colors})` | A part with its defaults filled in |
| `lerpPose(a, b, t)`, `mirrorPose(pose)`, `fullPose(pose)` | Work on poses |
| `addInBetweens(animation, index, count)` | More frames after frame `index`; `hit_frame` moves along |
| `makeAnimation(name, keys, {count, views, fps, looping, hit_frame})` | A new animation from key poses |
| `jointPositions({body, pose, view, canvas})` | Every joint on the canvas, for handles drawn over a frame |
| `moveJoint({joint, to, body, pose, view, canvas})` | Drags a joint to a canvas point; returns the changed pose |

`BODY_PARAMS`, `PARTS[type].params` and `PARTS[type].colors` describe their sliders and colours
(label, min, max, step, options, value), so a tool can build its panels from them.

## Canvas, views, anchors

- 128 × 128 with the ground point at (64, 116), unless `canvas: {width, height, ground: [x, y]}` says otherwise.
- Seen 27° from above (`PITCH`). `S, SW, W, NW, N` are drawn. `SE, E, NE` are the mirror images of
  their western twins, as the game shows them; `trueEast: true` really draws the other side.
- View sets: `Five` = S, SW, W, NW, N; `Two` = SW, NW; `One` = SW. That is also the order of the strips.
- Anchors are `neck`, `head`, `handR`, `handL`, each `{x, y, depth, behind, angle}`. Positions are whole
  numbers that name the lines *between* pixels, so mirroring is `width - x`. `behind` means the thing
  hung there belongs under the body. A hand's `angle` is where a held weapon points (0 = up, 90 = right),
  and `length` how much of its length is seen (1 = all).
- `neck` is where a head sheet hangs: hide the `head` layer and the hair to get a headless body.

## Layers

| Layer | z | |
|---|---|---|
| `<id>:back` | -rank | the half of a split part behind the body (cape, long hair, a sword on the far side) |
| `body`, `head` | 0, 10 | the bare figure, with the face on `head` |
| `shade` | 20 | shadows of clothes on bare skin; left out with `shadows: false` |
| `<id>` | 100 + rank | the part itself |

**`body` and `head` never depend on what is worn**, so any number of costumes can share them. The other
layers do depend on each other: a cape is cut where an arm passes in front of it, and a hat flattens the
hair. After changing the parts, draw the costume's layers again.

## Poses

A pose is plain JSON; everything left out keeps its value from `REST_POSE` (`skeleton.js` explains each
field). Lengths are shares of the arm or leg, so one pose fits every body:

- `handR/L`: wrist from the shoulder in arm lengths, `[out, up, forward]`; `elbowR/L`: where the elbow points.
- `footR/L`: ankle from its rest place in leg lengths; `kneeR/L`, `toeR/L`.
- `root`: pelvis shift in leg lengths; `pelvis`, `chest`, `head`: lean and turn in degrees.
- `gripR/L`: where a held thing points; `carry`: staffs and bows upright; `nock`: arrow on the string.
- `face`: open, closed, hurt, shout; `swing`: how far cloth and hair hang to the left and forward.
- `tilt`: lays the whole body down. `byView: {NW: {...}}`: changes for one view only.

R and L are the character's own sides, and "out" is away from the middle, so mirroring only swaps names.

## Animations

| | Views | Frames | fps | Loops | Hit frame |
|---|---|---|---|---|---|
| `idle` | Five | 4 | 4 | yes | |
| `walk` | Five | 8 | 12 | yes | |
| `sit` | Five | 1 | 4 | yes | |
| `stance` | Two | 6 | 6 | yes | |
| `attack`, `attack_sword`, `attack_rod` | Two | 6 | 12 | no | 3 |
| `attack_bow` | Two | 7 | 10 | no | 4 |
| `cast` | Two | 4 | 6 | yes | |
| `hurt` | Two | 2 | 8 | no | |
| `dead` | Two | 1 | 8 | no | |

## Bodies and parts

Presets: `woman`, `man`, `child`, `stocky`, `tall`. Besides the sliders in `BODY_PARAMS`, a body has
`eyes` (round, sharp, gentle), `undergarment` (top, shorts) and `jaw` (about 0.9 to 1.2).

- **Hair**: `hair_` + short, crop, bob, long, wavy, ponytail, twintails, spiky, shaggy, slick, bun, braid, curly.
  Uses the palette's hair colour unless the part has its own.
- **Clothes**: trousers, shirt, skirt, tunic, dress, robe, coat, belt, cape, boots, shoes, gloves.
- **Armour**: leather, chainmail, breastplate, pauldrons, gauntlets, greaves.
- **Headgear**: hood; helmet (open, winged, closed, crest); hat (wizard, wide, cap, beret).
- **Held**: sword, dagger, rod (crystal, orb, hook), bow, shield (round, kite). `params.hand` is `R` or `L`.

Two parts of one type need their own `id`.

## Adding a part

Add an entry to `CLOTHES`, `ARMOUR`, `HEADGEAR`, `HELD` or `HAIR`:

```js
sash: {
  name: 'Sash', slot: 'belt', rank: 49, // rank: higher is worn further out
  split: false,                         // true: may also lie behind the body
  params: { width: slider('Width', 0.05, 0.3, 0.12) },
  colors: { main: { label: 'Cloth', value: '#b03a40' } }, // kind: cloth, leather, metal, hair, flat...
  draw(gb, ctx, p, c) {
    // a = angle round the body (0 = front), q = height: 1 neck, 0.4 waist, 0 hips, -1 ankles.
    drawTube(gb, ctx, { top: 0.42, bottom: 0.42 - p.width, grow: () => 2.6, paint: () => c.main });
  },
},
```

`ctx` holds the solved skeleton in canvas pixels, so whatever is hung on it follows the pose. A shape's
`paint` returns a material from `c`, or -1 for a hole.

## Files

`body` proportions · `skeleton` solving poses, views · `animations` the poses · `poses` tools for them ·
`raster` shapes to depth and normals · `shade` tones, clean-up, outlines · `figure`, `face` the bare body ·
`hair`, `cloth`, `armour`, `parts` what is worn · `render` one frame · `sheet` whole characters ·
`dev/` contact sheets as PNG, for Node only.

## Limits

- A long weapon can reach past the canvas on the tallest body: with the default rod, up to 4 px in `cast`.
  Use a shorter one or a larger canvas. The same goes for lengths turned up to their maximum.
- Weapons in the attacks made for other weapons (a rod in `attack_sword`) are not fitted.

Tests: `node --test tools/studio/tests/rig.test.mjs`.
