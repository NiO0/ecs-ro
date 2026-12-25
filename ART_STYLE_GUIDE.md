# Art Style Guide: the *Adventures of Elliot* HD-2D look

A study of Square Enix's *The Adventures of Elliot: The Millennium Tales in 90 Seconds* trailer
(https://www.youtube.com/watch?v=GezyfPh4Qwc), turned into rules for making this game's assets in
**Blender** (models, levels) and **Krita** (textures), and a list of what the engine needs to match.
Timestamps (m:ss) point at the trailer moments each rule comes from.

---

## 1. What the look is made of

HD-2D is **pixel-art sprites standing in a lit, real-3D diorama, filmed like a miniature**. Elliot is
the action-adventure flavour of it: a higher, Zelda-like camera, smaller characters, and dense
dungeons. Six ingredients do almost all the work:

| Ingredient | What you see | Where |
|---|---|---|
| **Pixel sprites in 3D light** | Small chibi sprites (about 2.5-3 heads tall) take the colour of the light around them: orange by lava, blue in ice caves. A soft dark blob anchors them to the ground. | 0:06, 0:18, 0:30, 0:62 |
| **Miniature (tilt-shift) camera** | Sharp band through the player, strong blur at the top (far) and bottom (near) of the frame, foreground leaves blurred into bokeh. Looks like a model railway photo. | 0:02, 0:26, 0:42 |
| **Chunky diorama sets** | Levels are tiers of cliffs, walls and platforms with visible thickness, dropping into fog or darkness at the edges. Paths are lined with props (barrels, fences, crates, lamps). | 0:02, 0:18, 0:38, 0:50, 0:54 |
| **Crisp, painted textures** | Ground, stone and wood are hand-painted with clear texel structure (no blur up close), strong edge highlights, darkened cracks. | 0:22, 0:30, 0:54, 0:58 |
| **Light as the main colour** | Each area has one strong palette: warm gold sun + blue shadows (mesa, beach), green-gold forest light shafts, black + orange lava, blue-white ice, teal-lit stone dungeons. Dark areas are lit by *pools* of coloured local light. | 0:06, 0:26, 0:38, 0:46, 0:62, 0:74 |
| **Glow and particles** | Emissive lava, crystals, runes, torches, magic; strong bloom, sparkles, horizontal (anamorphic) light streaks, flashes. | 0:10, 0:34, 0:58, 0:70, 0:86 |

What it is **not**: it isn't photoreal (few, big shapes; no fine noise), and it isn't flat pixel art
(real geometry, real lights, real depth of field).

---

## 2. The golden rules

1. **Light first, texture second.** A plain wall under a good warm/cool light setup beats a detailed
   wall under flat light. Block a scene with grey materials and lights before painting anything.
2. **One palette per area.** Pick a key light colour and a shadow colour that are near-complements
   (gold vs blue, orange vs teal, green-gold vs violet) and keep every texture in that area inside it.
3. **Big shapes, few details.** Read the scene from the game camera at game size: if a detail isn't
   readable at that distance, leave it out (or paint it instead of modelling it).
4. **Everything has thickness.** Cliffs, walls, platforms, fences and roofs show their top *and* their
   front face. Flat planes look like cardboard under a top-down camera.
5. **Crisp texels, consistent density.** Every surface in a scene uses the same pixels-per-metre (see
   §3), with Closest filtering. A mix of resolutions breaks the miniature illusion instantly.
6. **Paint the light you can't compute.** Bright 1-2 texel highlights on top edges, darkened crevices
   and contact zones, hue-shifted shadows: the texture does half the shading.
7. **Frame the player.** Put tall foreground things (tree crowns, bushes, pillars, cliff lips) along
   the bottom and sides of the view so the depth of field has something to blur.
8. **Every light has a visible source.** A torch, crystal, lava crack, window or rune emits (glows)
   *and* has a real light next to it. No invisible lights in dark areas.
9. **The world ends in a drop, not a horizon.** Edges of a playable area fall away into fog, void,
   water or darkness, with a soft, desaturated backdrop layer behind (distant cliffs, a castle).
10. **Dress the path.** The walkable route is outlined with props at a steady rhythm (fence posts,
    barrels, lamps, stones), so the eye and the player follow it (0:50, 0:54).

---

## 3. Scale and pixel density (the numbers)

These decide whether sprites and sets look like one world.

| Thing | Rule |
|---|---|
| **World unit** | 1 Blender metre = 1 game cell (unchanged). |
| **Character height** | A human about **1.6-1.8 m** (a little under 2 cells). In Elliot the hero is about 7-10% of the screen's height while exploring. |
| **Sprite density** | **64 px per metre** for character and monster sprites (proposed: today it's about 53, see §9). RO sprites (~105 px tall) then stand about 1.65 m tall. |
| **Environment density** | **64 px/m** as the standard for ground, walls, cliffs and props, the same as the sprites. Allow **128 px/m** only for large surfaces seen up close (plazas, temple floors), painted rather than pixelled. Never under 32 px/m. |
| **Doors, walls, steps** | Door 2.2-2.4 m tall; one-storey wall 3 m; step 0.25-0.3 m (must stay under the level's `max_step`); cliff tiers 2-4 m. |
| **Tile size** | Seamless tiles of 128×128 (2 m) or 256×256 (4 m). Trim sheets (beams, edges, mouldings) 256×512. |
| **Bevels** | 0.05-0.1 m, one segment, on every hard edge that faces up or toward the camera, so light catches them. |
| **Polycount** | Low to medium. The look comes from silhouettes, light and post-processing, not polygons. |

To check density in Blender: a 2 m wide face mapped to a 128 px tile is 64 px/m.

---

## 4. Modelling in Blender

**Sets (the diorama)**
- Build in **tiers**: a base ground, raised platforms, cliff faces, walls, each 2-4 m apart. Make the
  cliff faces rough and slightly irregular (0:26 mossy rocks, 0:54 mesa) and the man-made edges
  straight (0:38 dungeon).
- Model **modular kits** per area: wall segment, corner, cliff block, stair, floor tile, pillar, fence.
  Snap to whole metres (cells), because walls stand on cell edges.
- Keep a **backdrop layer**: far cliffs, castles and mountains as cheap low-poly shapes outside the
  playable grid. Fog and depth of field turn them into soft silhouettes (0:02, 0:46).
- Leave the camera side **open**: the game camera looks north and down, so the south-facing faces show
  most. Interiors already use cut-away walls (see `interiors` in PLAN.md §6.1).

**Foliage**
- Tree = simple trunk + **10-30 leaf cards** (quads with an alpha-cut leaf-cluster texture), arranged
  in a few rounded clumps. Name their materials with `leaf` or `pine` so the game detects canopy, and
  start with `sway_` to sway in the wind (Grass Sway button in the add-on).
- Point the leaf cards' **normals** outwards from their clump, as if it were a ball (in Blender: a
  Data Transfer modifier from a sphere, Face Corner Data > Custom Normals), and paint the clump
  darker underneath. Names starting with `leaf_` or `pine` take no shadow from their own crown, so
  this is what makes them look round.
- Grass tufts = 2-3 crossed cards, materials `sway_grass_tall` (players hide in it) or
  `sway_grass_short`. Bushes in the foreground can be bigger cards with large painted leaves (0:26).

**Game naming (already supported by the add-on)**
- `floor_*` walkable surfaces, `col_*` blocking boxes. Materials named for what they are (`stone`,
  `wood`, `dirt`, `grass`, `water`, `rug`) give the right footsteps and controller haptics.

**Materials**
- Principled BSDF, Base Color = your Krita texture with **Closest** interpolation (Tools > Pixel-Sharp
  Textures does it). Roughness high (0.8-1.0) for almost everything; it's a painted world.
- **Emissive** parts (lava cracks, crystals, runes, flames, windows at night): Emission Color = an
  emission texture, Strength 2-8. They glow through the game's bloom. A plain glowing object can use
  an unlit material.
- **Normal maps**, subtle (strength 0.3-0.6), on stone, brick and wood, so local lights rake across
  them (0:38, 0:74). Image node set to Non-Color.
- **Cut-out cards** (leaves, grass, fences with holes): put a Math node set to *Greater Than* (0.5)
  between the texture's Alpha and the BSDF's Alpha, so the glTF export writes a clipped (MASK) material
  instead of a blended one.
- **Ambient occlusion**: bake AO in Blender (Cycles, Bake > Ambient Occlusion) and multiply it into the
  base colour at 30-50% in Krita, or paint it by hand into corners and under overhangs.

---

## 5. Texturing in Krita

**Setup**
- Canvas 128×128 or 256×256, 8-bit sRGB. Turn on **Wrap Around Mode** (W) for seamless tiles.
- Brushes: hard-edged pixel brushes for structure (Pixel Art presets), a hard round brush for
  painting light. Avoid soft airbrushes and noise filters; they turn to mush under nearest filtering.

**Painting a surface (stone, wood, ground)**
1. **Flat base**: 3-5 large shapes (stones, planks) in the mid-tone.
2. **Value ramp**: 4-6 values per material. Shadows shift hue toward blue or violet, highlights toward
   yellow or orange (hue shifting). No pure black or pure white.
3. **Light from the top**: 1-2 px bright rim on the top and upper-left edges of each shape; dark 1 px
   line in the gaps and under each shape. This is what reads from the high camera.
4. **Texture clusters**: small groups of 2-4 pixels (pebbles, grain, moss spots), not single-pixel noise.
5. **AO pass**: multiply layer darkening crevices and where the surface meets walls or the ground.
6. **Check at game size**: zoom out to roughly 100% of how it'll appear (a 2 m tile is ~60-120 screen
   px) and simplify anything that turns to noise.

**Extra maps**
- **Emission**: a separate layer exported as its own PNG: black everywhere except what glows.
- **Normal**: paint a greyscale height layer (light = raised), then *Filters > Edge Detection > Height
  to Normal Map*, and export as its own PNG.
- **Alpha cards** (leaves, grass): transparent background, hard 1-bit edges (no half-transparent
  pixels, so they stay clean whether the material clips or blends), a dark outline pixel along the
  bottom of each leaf.

**Palettes per area** (key light / shadow / accent; see §7 for the lighting side)
- Meadow and beach: warm gold / teal-blue / white sparkles.
- Forest: green-gold / deep violet-green / pink and orange mushroom glow.
- Mesa and desert: ochre / slate blue / turquoise crystals.
- Ice cave: white-blue / navy / cyan.
- Lava: orange-yellow / near-black brown / white-hot.
- Ancient temple: warm grey stone / cool grey / gold trim + teal runes.

---

## 6. Sprites and characters

- Keep the sprite look: dark, slightly coloured outlines; strong, readable silhouettes; a limited
  palette per character. The game lights sprites with the scene's lights already, so don't paint
  directional light into the sprite heavily (a neutral top light is enough).
- Elliot's sprites are chibi (2.5-3 heads tall). The game's RO sprites are taller (about 7 heads):
  both work in HD-2D, as long as their **pixel density matches the world** (§3).
- Every character keeps a soft blob shadow (the game has it). Glowing characters (the fairy at 0:30,
  0:62) get a small point light that moves with them.
- Dialogue portraits (0:22) are high-resolution illustrations, not pixel art: paint those in Krita at
  full resolution.

---

## 7. Lighting and atmosphere recipes

The game's **F3 look panel** edits these live; use it to tune, then copy the values.

| Area | Sun | Ambient / shadows | Fog | Local lights | Extra |
|---|---|---|---|---|---|
| **Meadow / beach** (0:42, 0:50) | Warm gold, high (50-60°) | Light teal, medium | Light blue, far | Few | Water sparkles, light bloom |
| **Forest** (0:26) | Golden, low through gaps | Deep green-violet, dark | Green haze, near | Glowing mushrooms (pink, teal) | Light shafts, falling particles |
| **Town** (0:14, 0:22) | Warm afternoon | Neutral-warm | Very light | Street lamps (warm) | Lower camera, flowers and props everywhere |
| **Mesa / ruins** (0:46, 0:54) | Strong warm | Slate blue | Thick white-blue haze far | Crystal glints | Big backdrop silhouettes |
| **Cave** (0:62) | None | Near black, blue tint | Black, close | Torches, crystals, the player's fairy | Pools of light, everything else dark |
| **Lava dungeon** (0:06) | None | Near black | Dark red-brown | Lava itself (emissive) + orange point lights | Embers, heat bloom |
| **Ice** (0:18) | Cold white-blue | Navy | Pale blue | Cyan crystals | Sparkle on ice, snow particles |
| **Temple / puzzle rooms** (0:34, 0:38, 0:74) | None or dim | Dark teal-grey | Close | Rune glow, braziers | Bright emissive trim lines |

General settings for the look:
- **Bloom**: low on the scene (0.1-0.15), so only emissives and highlights really glow.
- **Vignette**: 0.3-0.4.
- **Depth of field**: sharp band at the player's distance, strong blur far, moderate blur near.
- **Shadows**: soft, from one sun outdoors. Indoors and in caves the local lights do the work.

---

## 8. Effects (VFX)

Seen at 0:10, 0:34, 0:58, 0:70 and 0:86:
- **Additive glow cards** (soft round or star textures) for magic, sparkles and pickups; layered:
  a big faint glow, a bright core, then small sparkles.
- **Horizontal light streaks** on big flashes (anamorphic bloom).
- **Short white flashes and radial speed lines** on big moments (0:86).
- **Rising particles**: embers (lava), dust motes in light shafts (forest, temple), snow (ice).
- **Ground decals**: glowing magic circles and rings on the floor (0:54 the warp ring).
- **Brief chromatic aberration** (colour fringing at the screen edges) on the biggest hits only (0:58).

---

## 9. What has to change in the game

What the engine already does well: lit sprites in 3D, tilt-shift depth of field, bloom, vignette,
colour grading, distance fog, sun shadows with cascades, local lamps, blob shadows, wind-swayed grass,
Octopath-style interiors, the curved horizon, and the Blender add-on with live rebuilds.

What it needs for this style, most important first:

| # | Change | Why (trailer) | Size |
|---|---|---|---|
| 1 | **Sprite scale to 64 px/m** (and the camera's view height to match), with environment textures authored at 64 px/m. | First step taken on 2026-12-24: sprites were drawn at 60%; since 2026-12-25 at 75% (about 43 px/m, a person 2.5 m tall). Before that they were ~3.3 m tall, so every set had to be modelled at double size. At 64 px/m they're human-sized and you can model in real metres. The three test levels were built for the big sprites and would be replaced by your assets. | Small code change (sprite files + camera default); existing test levels look oversized afterwards. |
| 2 | **Mipmaps for level textures** (crisp up close, smooth in the distance). | Nearest-filtered textures without mipmaps shimmer and sparkle as the camera moves over distant ground. The trailer's distant surfaces are calm. | Medium: generate mip levels when a level's textures load. |
| 3 | **Per-level look settings** in `.level.ron` and the Blender add-on: sun, ambient, fog, bloom, grading, camera. | Every area in the trailer has its own palette and mood (§7). Today the look is one global setting. | Medium. |
| 4 | **Exploration camera preset**: higher (about 50-55°) and wider (about 25-30° field of view), characters 7-10% of screen height; towns and interiors keep a lower, closer view. | Elliot's camera is higher than the current Octopath-style one (40°, 12° field of view). | Small: settings, plus per-level camera (#3). |
| 5 | **Screen-space ambient occlusion** (Bevy's SSAO) as a look option. | Contact shadows in every corner of the dioramas. Baked AO in textures (§4) covers part of it. | Small. |
| 6 | **Water shader** for `water` materials: sparkles, foam, depth, currents and reflections. | 0:42, 0:50: the water's sparkle is a signature of the look. | Done (`src/water.rs`). |
| 7 | **Light shafts / volumetric fog** for forests, caves and temples (Bevy's volumetric fog), per level. | 0:26, 0:46. | Medium, and costs frame time: optional per level. |
| 8 | **Effect extras**: anamorphic bloom streaks and a brief chromatic-aberration pulse for skills and big hits; glow-card particles for magic. | 0:10, 0:58, 0:70. | Small to medium. |
| 9 | **Add-on helpers**: a texel-density check (warns when a face isn't at the level's px/m), and an emissive/normal-map check. | Keeps rules 5 and 8 honest while you work. | Small. |

Nothing in the art pipeline needs replacing: Blender → glTF → the game already carries textures with
Closest filtering, emission, normal maps, unlit materials, sway grass and the naming rules above.

Suggested order: 1 and 4 first (they decide the proportions you model at), then 2 and 3 before
building many levels, then 5-9 as the scenes need them.
