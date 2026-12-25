/**
 * Places where a pond has no shore: the ground beside it lies lower than its surface, and that ends in the air, cut off along the cells. It happens
 * when a ramp is laid through a pond, or the ground beside one is lowered.
 *
 *     openShores(map);                     // [{water, cells: [[x, z], ...]}]
 *     mendShore(map, "w3");                // a bank along those places, with a round shore
 *     dryRamp(map, "ramp1");               // and no water on a ramp, nor where it ends
 *
 * Nothing here happens by itself: `checkMap` says where it's needed.
 */

import { Touched, mergeDirty } from "./dirty.js";
import { setCorners } from "./edit.js";
import { CORNERS, area, cellIndex } from "./model.js";
import { surfaceOf } from "./surface.js";
import { bed } from "./water.js";

/** The bank beside an open place is so wide, and the water behind it as deep as this. */
const BANK = 1.1;
const DEPTH = 1.6;
/** A ramp has so much dry ground around it. */
const ROOM = 1.3;
/** The sides of a cell: the way to the next one, and the corners of both that lie there. */
const SIDES = [[1, 0, [1, 3], [0, 2]], [-1, 0, [0, 2], [1, 3]], [0, 1, [2, 3], [0, 1]], [0, -1, [0, 1], [2, 3]]];

/** The sides of cells of water that ends in the air there: `{cell, x, z, line, water}`. */
function openSides(map, id = null) {
  const { heights: h } = surfaceOf(map);
  const a = area(map);
  const out = [];
  for (let i = 0; i < map.wet.length; i++) {
    const water = map.wet[i] ? map.water[map.wet[i] - 1] : null;
    if (!water || (id && water.id !== id)) continue;
    const [cx, cz] = [i % a.w, Math.floor(i / a.w)];
    for (const [dx, dz, own, theirs] of SIDES) {
      if (cx + dx < 0 || cz + dz < 0 || cx + dx >= a.w || cz + dz >= a.d) continue;
      const other = i + dx + dz * a.w;
      if (map.wet[other]) continue;
      const low = water.level - 0.05;
      if (!own.every((k) => h[i * 4 + k] < low) || !theirs.every((k) => h[other * 4 + k] < low)) continue;
      const [x, z] = [a.x0 + cx, a.z0 + cz];
      out.push({ cell: i, x, z, water, line: own.map((k) => [x + CORNERS[k][0], z + CORNERS[k][1]]) });
    }
  }
  return out;
}

/** The waters that end in the air somewhere, and where. @returns {{water: object, cells: [number, number][]}[]} */
export function openShores(map) {
  const found = new Map();
  for (const { water, x, z } of openSides(map)) {
    if (!found.has(water)) found.set(water, []);
    found.get(water).push([x, z]);
  }
  // A side or two of a cell are hardly seen.
  return [...found].filter(([, cells]) => cells.length > 1).map(([water, cells]) => ({ water, cells }));
}

const farFrom = ([[ax, az], [bx, bz]], x, z) => {
  const [dx, dz] = [bx - ax, bz - az];
  const t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
  return Math.hypot(x - ax - dx * t, z - az - dz * t);
};

/**
 * Gives a body of water a bank wherever it ends in the air. Where something is built over the ground, a ramp for example, it dries up instead.
 * @param {string} id of the water
 * @param {(x: number, z: number) => number} [off] a shape the water shall stay out of, too
 * @returns {import("./dirty.js").Dirty | null}
 */
export function mendShore(map, id, off = null) {
  const index = map.water.findIndex((w) => w.id === id);
  if (index < 0) return null;
  const { level } = map.water[index];
  const a = area(map);
  let dirty = null;
  /** Keeps the water out of a shape: the ground there rises over it, and slopes down into it. */
  const keepOut = (out) => {
    const touched = new Touched();
    for (let z = a.z0; z < a.z1; z++) {
      for (let x = a.x0; x < a.x1; x++) {
        const i = cellIndex(map, x, z);
        if (map.wet[i] !== index + 1 || out(x + 0.5, z + 0.5) < -4) continue;
        const h = map.heights.subarray(i * 4, i * 4 + 4);
        const next = CORNERS.map(([dx, dz], k) => Math.max(h[k], Math.min(level + 0.3, bed(out(x + dx, z + dz), level, DEPTH))));
        if (setCorners(map, i, ...next)) touched.cell(x, z);
        if (Math.min(...h) < level + 0.05) continue;
        map.wet[i] = 0;
        touched.cell(x, z);
      }
    }
    dirty = mergeDirty(dirty, touched.dirty("heights", "water"));
  };
  if (off) keepOut((x, z) => -off(x, z));
  // A ramp goes down through the surface of the water: a shore on it would be a film here and there, so it stays dry as a whole.
  else {
    const sides = openSides(map, id);
    for (const ramp of map.ramps ?? []) if (sides.some((one) => offRamp(ramp)(one.x + 0.5, one.z + 0.5) < 0)) dirty = mergeDirty(dirty, dryRamp(map, ramp.id));
  }
  // Each bank may open another place: under a ramp the water goes back until the ground stands over it.
  for (let turn = 0; turn < 8; turn++) {
    const sides = openSides(map, id);
    if (!sides.length) break;
    const { heights } = surfaceOf(map);
    const covered = (i) => [0, 1, 2, 3].some((k) => Math.abs(heights[i * 4 + k] - map.heights[i * 4 + k]) > 0.01);
    const under = new Set(sides.filter((one) => covered(one.cell)).map((one) => one.cell));
    const lines = sides.map((one) => one.line);
    keepOut((x, z) => (under.has(cellIndex(map, Math.floor(x), Math.floor(z))) ? 1 : BANK - lines.reduce((near, line) => Math.min(near, farFrom(line, x, z)), Infinity)));
    for (const i of under) if (map.wet[i] === index + 1) map.wet[i] = 0;
  }
  return dirty;
}

/** How far a place is from the ground of a ramp and the dry ground around it; less than 0 on it. */
function offRamp({ from, to, width }) {
  const long = Math.hypot(to[0] - from[0], to[1] - from[1]) || 1;
  const [ux, uz] = [(to[0] - from[0]) / long, (to[1] - from[1]) / long];
  return (x, z) => {
    const [d, s] = [(x - from[0]) * ux + (z - from[1]) * uz, -(x - from[0]) * uz + (z - from[1]) * ux];
    const [ox, oz] = [Math.max(-d, d - long), Math.abs(s) - width / 2];
    return (Math.max(ox, oz) < 0 ? Math.max(ox, oz) : Math.hypot(Math.max(ox, 0), Math.max(oz, 0))) - ROOM;
  };
}

/** Takes the water off a ramp and from around it, and gives it a shore there. @param {string} id of the ramp */
export function dryRamp(map, id) {
  const ramp = (map.ramps ?? []).find((r) => r.id === id);
  if (!ramp) return null;
  const off = offRamp(ramp);
  const met = new Set();
  const a = area(map);
  map.wet.forEach((wet, i) => wet && off(a.x0 + (i % a.w) + 0.5, a.z0 + Math.floor(i / a.w) + 0.5) < 0 && met.add(map.water[wet - 1].id));
  return mergeDirty(...[...met].map((water) => mendShore(map, water, off)));
}
