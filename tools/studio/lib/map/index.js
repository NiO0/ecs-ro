/**
 * The Map Builder's core: everything but the interface. Each file says what it is for.
 *
 *     const map = newMap({ id: "harbour", name: "Harbour", size: [48, 48] });
 *     const kit = await loadKit(readFile);
 *     const live = await openLive(map, { kit, readFile });     // meshes, ground picture and walk grid, kept up to date
 *     const dirty = sculpt(map, { x, z, radius: 3 }, 0.1);     // change the map...
 *     const changes = live.apply(dirty);                       // ...and learn what to show anew
 *     const { glb, level, problems } = await exportMap(map, { readFile, kit });
 */

export * from "./model.js";
export * from "./dirty.js";
export * from "./shapes.js";
export * from "./edit.js";
export * from "./blocks.js";
export * from "./drawn.js";
export * from "./raised.js";
export * from "./ramps.js";
export * from "./water.js";
export * from "./connect.js";
export * from "./downstream.js";
export * from "./shores.js";
export * from "./kit.js";
export * from "./scatter.js";
export * from "./standing.js";
export * from "./walkgrid.js";
export * from "./live.js";
export * from "./export.js";
export { CHUNK, PICTURE_CELLS, buildChunk, buildFarLand, chunkBox, chunksIn, chunksOf, mainGround, pictureTiles, tileOfChunk } from "./terrain.js";
export { GroundPainter } from "./groundpaint.js";
export { buildCover } from "./cover.js";
export { bakeGlb } from "./bake.js";
export { climbsOf } from "./drawnclimbs.js";
export { forgetSurface, surfaceOf } from "./surface.js";
