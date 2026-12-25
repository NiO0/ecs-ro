/**
 * Ponds, streams and waterfalls: digging them, and the surfaces the game draws.
 *
 * A body of water is a level, the cells it covers (layer `wet`) and the bed dug into the ground below it. Its
 * surface ends where the ground rises out of it, so shores follow the ground. `flow` makes it run along a
 * path. Where the ground lies deeper than `wade`, nobody can walk.
 *
 *     const { water, dirty } = digPond(map, disc(4, -6, 3.5, 1.3), { level: -0.3 });
 *     digStream(map, [[1, -20], [3, -8], [2, 20]], { width: 3.4, level: -0.3, speed: 1.1 });
 *     paintWater(map, water.id, { x, z, radius: 2 });       // the brush: digs and floods
 *     addFall(map, { x: 2, z: 8, width: 3 });               // from the water behind it into the one in front
 *
 * Water never hangs in the air: digging stops where the ground lies lower than the water would, at the edge of a cliff or down a
 * slope. At the edge a low bank stays, and a waterfall runs over that. A small hollow that is dug through fills up as a whole.
 */

import { Touched, dirty, mergeDirty } from "./dirty.js";
import { eachCell, setCorners, strokePoints } from "./edit.js";
import { fallMeets, fallSheets } from "./fallsheet.js";
import { CORNERS, DEFAULT_WADE, area, cellIndex, freshId, groundHeight } from "./model.js";
import { wander } from "./noise.js";
import { band, current, curve, disc, rect, smooth, stepsAlong, union } from "./shapes.js";
import { surfaceOf } from "./surface.js";

export { fallBox, fallCourse, fallCourses, fallLevels, fallPlace, inFall } from "./falls.js";
export { FALL_MATERIALS, fallParts, fallSheets } from "./fallsheet.js";

/** @typedef {import("./dirty.js").Dirty} Dirty */

/** Ground this much higher than the water is a cliff beside it, not a bank to slope down. */
const CLIFF_BANK = 1.2;

/** The bed's height at a distance `d` from the shore (negative = in the water): a gentle bank, then the deep. */
export function bed(d, level, depth) {
  if (d >= 0.7) return level + 0.32 + (d - 0.7);
  return level + 0.32 - 0.87 * smooth((0.7 - d) / 2) - Math.max(0, depth - 0.55) * smooth((-0.7 - d) / 2.6);
}

/** How far a soft shore wanders from its outline. */
const ROUGH = 0.4;

/** How far outside the shore water still lies under the bank, so no gap shows. */
const UNDER_BANK = 1.2;

/** How much of a bank is left where the ground drops away behind it. Waterfalls run over it, see `RIM` in `falls.js`. */
const LIP = 0.08;
/** Low ground of up to so many cells that is closed all round is a hollow, which fills up when water is dug through it. */
const HOLLOW = 80;
/** Another body of water may be this large and still be run into. */
const POOL = 250;
/** So much of a drop within a quarter of a cell is an edge. */
const DROP = 0.45;
/** Water so deep is well inside a pond. */
const DEEP = 0.5;

/**
 * Tells where a body of water would run away: over ground that lies lower than its surface and isn't a hollow it fills.
 * @param {(i: number) => boolean} covered whether a cell, by its number, is dug itself, not only beside what is dug
 * @returns {{runs: (i: number) => boolean, hollows: number[][]}} `hollows`: the cells of those that were met, and fill up
 */
function runsAway(map, index, covered) {
  const { level } = map.water[index];
  const { w, d } = area(map);
  const { wet } = map;
  // With the ramps: water would run down those too.
  const { ground: h } = surfaceOf(map);
  const known = new Uint8Array(w * d); // 1: it stays, 2: it runs away
  const hollows = [];
  const low = (i) => {
    if (wet[i]) return wet[i] !== index + 1 && map.water[wet[i] - 1].level < level - 0.2;
    return Math.min(h[i * 4], h[i * 4 + 1], h[i * 4 + 2], h[i * 4 + 3]) < level - 0.05;
  };
  const runs = (i) => {
    if (known[i]) return known[i] === 2;
    if (!low(i)) {
      known[i] = 1;
      return false;
    }
    const list = [i];
    const seen = new Set(list);
    let away = false;
    for (let n = 0; n < list.length && !away; n++) {
      const [x, z] = [list[n] % w, Math.floor(list[n] / w)];
      if (x === 0 || z === 0 || x === w - 1 || z === d - 1 || list.length > POOL) away = true;
      else {
        for (const next of [list[n] - 1, list[n] + 1, list[n] - w, list[n] + w]) {
          if (known[next] === 2) away = true;
          else if (!seen.has(next) && known[next] !== 1 && low(next)) {
            seen.add(next);
            list.push(next);
          }
        }
      }
    }
    // Into water far below it falls: see `falls.js`.
    away ||= list.some((cell) => wet[cell] && map.water[wet[cell] - 1].level < level - RAPID);
    if (!away) {
      // Lower water, with the little low ground around it, is run into. Dry ground with a pond somewhere on it is ground.
      const pool = list.filter((cell) => wet[cell]).length;
      away = pool ? list.length > pool * 2 : list.length > HOLLOW || !list.some(covered);
      if (!away && !pool) hollows.push(list);
    }
    for (const cell of list) known[cell] = away ? 2 : 1;
    return away;
  };
  return { runs, hollows };
}

/**
 * Digs the bed under a shape and floods it with a body of water. Digging again where it's dug changes nothing.
 * @param {number} index in `map.water`
 * @param {import("./shapes.js").Shape} shape
 * @param {{depth: number, banks: "soft" | "cliff", where?: (x: number, z: number) => boolean}} how `where` limits it to some cells
 *   (and says that the water ends there: no bank stays between them and the others)
 */
function flood(map, index, outline, { x0, z0, x1, z1 }, { depth, banks, where, rough = ROUGH, steep = 1, spared = null }) {
  const { level } = map.water[index];
  // Soft shores wander a little. What the noise says depends only on the place, so strokes over each other agree.
  const noise = wander(map.seed + 23);
  const shape = banks === "cliff" ? outline : (x, z) => outline(x, z) + rough * noise(x * 1.9, z * 1.9);
  const under = (d) => (d < 0 ? d * steep : d);
  const a = area(map);
  const touched = new Touched();
  const [cx0, cx1] = [Math.max(a.x0, Math.floor(x0) - 2), Math.min(a.x1, Math.ceil(x1) + 2)];
  const [cz0, cz1] = [Math.max(a.z0, Math.floor(z0) - 2), Math.min(a.z1, Math.ceil(z1) + 2)];
  // Looked at before anything is dug, with a cell more on each side.
  const aw = cx1 - cx0 + 2;
  const { runs, hollows } = runsAway(map, index, (i) => {
    const [x, z] = [a.x0 + (i % a.w) + 0.5, a.z0 + Math.floor(i / a.w) + 0.5];
    return shape(x, z) < 0 && (!where || where(x, z));
  });
  const away = new Uint8Array(aw * (cz1 - cz0 + 2));
  let some = false;
  for (let z = Math.max(a.z0, cz0 - 1); z < Math.min(a.z1, cz1 + 1); z++) {
    for (let x = Math.max(a.x0, cx0 - 1); x < Math.min(a.x1, cx1 + 1); x++) {
      if (!runs(cellIndex(map, x, z)) || (where && !where(x + 0.5, z + 0.5))) continue;
      away[(z - cz0 + 1) * aw + x - cx0 + 1] = 1;
      some = true;
    }
  }
  /** Whether the ground drops away on any side of a corner. */
  const atEdge = (x, z) => {
    const i = (z - cz0 + 1) * aw + x - cx0 + 1;
    return away[i] || away[i - 1] || away[i - aw] || away[i - aw - 1];
  };
  for (let z = cz0; z < cz1; z++) {
    for (let x = cx0; x < cx1; x++) {
      if (where && !where(x + 0.5, z + 0.5)) continue;
      if (away[(z - cz0 + 1) * aw + x - cx0 + 1]) continue;
      const i = cellIndex(map, x, z);
      if (spared?.[i]) continue;
      const middle = shape(x + 0.5, z + 0.5);
      const h = map.heights.subarray(i * 4, i * 4 + 4);
      let changed = false;
      const dig = (of) => setCorners(map, i, ...CORNERS.map(([dx, dz], k) => Math.min(h[k], some && atEdge(x + dx, z + dz) ? Math.max(of(dx, dz), level + LIP) : of(dx, dz))));
      if (banks === "cliff") {
        if (middle < 0) changed = dig(() => level - depth);
      } else if (Math.min(...h) > level + CLIFF_BANK) {
        if (middle < 0.35) changed = dig((dx, dz) => bed(under(Math.min(0.7, shape(x + dx, z + dz))), level, depth));
      } else if (middle < 6) {
        changed = dig((dx, dz) => bed(under(shape(x + dx, z + dz)), level, depth));
      }
      const wet = banks === "cliff" ? middle < 0 : middle < UNDER_BANK && Math.min(...h) < level + 0.1;
      const there = map.wet[i] ? map.water[map.wet[i] - 1] : null;
      // A stream ends where it meets other water, and doesn't cut through that.
      if (wet && map.wet[i] !== index + 1 && !(map.water[index].flow && there && Math.abs(there.level - level) < 0.1)) {
        map.wet[i] = index + 1;
        changed = true;
      }
      if (changed) touched.cell(x, z);
    }
  }
  for (const i of hollows.flat()) {
    const [x, z] = [a.x0 + (i % a.w), a.z0 + Math.floor(i / a.w)];
    if (map.wet[i] || spared?.[i] || (where && !where(x + 0.5, z + 0.5))) continue;
    map.wet[i] = index + 1;
    touched.cell(x, z);
  }
  return touched.dirty("heights", "water");
}

/** Adds a body of water that has no cells yet, to paint with {@link paintWater}. */
export function addWater(map, { level = -0.3, name = "", wade = DEFAULT_WADE, flow = null } = {}) {
  const water = { id: freshId(map.water, "w"), name, level, wade, flow };
  map.water.push(water);
  return { water, dirty: null };
}

const indexOf = (map, id) => map.water.findIndex((w) => w.id === id);

/**
 * Digs a pond. @param {import("./shapes.js").Shape} shape
 * @param {{level?: number, depth?: number, name?: string, banks?: "soft" | "cliff", where?: (x: number, z: number) => boolean, box?: {x0: number, z0: number, x1: number, z1: number}}} [options]
 *   `level`: the surface, 0.3 under the ground around it by default; `depth`: of its middle below that
 */
export function digPond(map, shape, { level = -0.3, depth = 1.6, name = "Pond", banks = "soft", wade, where, spared, box = area(map) } = {}) {
  const { water } = addWater(map, { level, name, ...(wade === undefined ? {} : { wade }) });
  return { water, dirty: flood(map, map.water.length - 1, shape, box, { depth, banks, where, spared }) };
}

/**
 * The points of a stream, led on into water of its level that lies just beyond its first or its last one: a stream has a mouth, and no bar of sand
 * before it.
 */
function intoWater(map, points, width, level) {
  const { heights: h } = surfaceOf(map);
  const reach = width / 2 + 3;
  const beyond = (end, before) => {
    const long = Math.hypot(end[0] - before[0], end[1] - before[1]) || 1;
    const [dx, dz] = [(end[0] - before[0]) / long, (end[1] - before[1]) / long];
    let [near, best] = [reach, null];
    for (let z = Math.floor(end[1] - reach); z <= end[1] + reach; z++) {
      for (let x = Math.floor(end[0] - reach); x <= end[0] + reach; x++) {
        const i = cellIndex(map, x, z);
        const other = i >= 0 && map.wet[i] ? map.water[map.wet[i] - 1] : null;
        if (!other || Math.abs(other.level - level) > 0.1) continue;
        if (other.level - Math.max(h[i * 4], h[i * 4 + 1], h[i * 4 + 2], h[i * 4 + 3]) < DEEP) continue;
        const [px, pz] = [x + 0.5 - end[0], z + 0.5 - end[1]];
        const far = Math.hypot(px, pz);
        // Not back beside itself.
        if (px * dx + pz * dz < far * 0.2 && far > 0.8) continue;
        if (far < near) [near, best] = [far, far < 0.8 ? null : [x + 0.5, z + 0.5]];
      }
    }
    return best;
  };
  /** A point on the way just before an end, or the curve would swing out where a short piece follows a long one. */
  const just = (end, before) => {
    const long = Math.hypot(end[0] - before[0], end[1] - before[1]);
    return long < 5 ? [] : [[0, 1].map((k) => Math.round((end[k] + ((before[k] - end[k]) * 2.5) / long) * 100) / 100)];
  };
  const [a, b, y, z] = [points[0], points[1], points.at(-2), points.at(-1)];
  const [first, last] = [beyond(a, b), beyond(z, y)];
  return [...(first ? [first, a, ...just(a, b)] : [a]), ...points.slice(1, -1), ...(last ? [...just(z, y), z, last] : [z])];
}

/**
 * Digs a stream along a smooth curve, running from its first point to its last. One that ends at the edge of a cliff, or a little
 * before or behind it, runs up to the edge in its full width: a good place for a waterfall. One that begins or ends at other water of its level is
 * led into it.
 * @param {[number, number][]} points
 * @param {{width?: number, level?: number, under?: number, depth?: number, speed?: number, name?: string, banks?: "soft" | "cliff",
 *   wade?: number, where?: (x: number, z: number) => boolean, spared?: Uint8Array}} [options] `spared`: not 0 for the cells that stay as they are; `level`: the surface; without one it lies `under` the lowest
 *   ground on its way, see {@link streamGround}
 */
export function digStream(map, points, { width = 3.2, under = 0.3, level, depth = 1.4, speed = 1.1, name = "Stream", banks = "soft", wade, where, spared } = {}) {
  const { low, edge } = streamGround(map, points, { width, under });
  level ??= shoreOf(low, under);
  if (points.length > 1 && !where) points = intoWater(map, points, width, level);
  const { water } = addWater(map, { level, name, flow: { points: points.map((p) => [...p]), width, speed }, ...(wade === undefined ? {} : { wade }) });
  let shape = band(points, width);
  let box = boxAround(curve(points), width);
  if (edge && !where) {
    // Streams have round ends. This one goes on over the edge, and is cut off there.
    const beyond = [[edge.x - edge.dx, edge.z - edge.dz], [edge.x + edge.dx * width, edge.z + edge.dz * width]];
    shape = union(shape, band(beyond, width));
    box = boxAround([...curve(points), ...beyond], width);
  }
  return { water, dirty: flood(map, map.water.length - 1, shape, box, { depth, banks, where, spared, rough: Math.min(ROUGH, width * 0.12), steep: Math.min(2, Math.max(1, 3.6 / width)) }) };
}

/** A water's surface so much `under` the ground, on whole twentieths. */
const shoreOf = (ground, under) => Math.round((ground - under) * 20) / 20;

/**
 * The height that counts at a place for new water, and the level of the water that is there already. Its bed doesn't matter: new water
 * that meets it shall lie as high as it does, so it counts like ground that is `under` higher than its surface.
 */
function groundFor(map, surface, x, z, under) {
  const own = surface.ownHeight(x, z);
  const there = waterAt(map, x, z);
  return there && own < there.level ? { h: there.level + under, level: there.level } : { h: own, level: Infinity };
}

/**
 * The lowest ground where the lowest water that is met has the level `met`: a beach goes down almost to the water, and still what is dug
 * there shall lie flush with it. Ground that is lower than that water has nothing to do with it: it's at the foot of a cliff.
 */
const atBeach = (low, met, under) => (low > met - 0.05 ? Math.max(low, met + under) : low);

/**
 * The ground on a stream's way: its lowest and highest height, and the edge of the cliff it ends at, with the way it runs there.
 * What lies behind the edge doesn't count. Water on the way counts so that a stream `under` the lowest ground lies flush with it.
 * @param {[number, number][]} points
 * @param {{width?: number, under?: number}} [options] of the stream, as for {@link digStream}
 * @returns {{low: number, high: number, edge: null | {x: number, z: number, dx: number, dz: number}}}
 */
export function streamGround(map, points, { width = 3.2, under = 0.3 } = {}) {
  const line = curve(points);
  const surface = surfaceOf(map);
  const inside = (x, z) => cellIndex(map, Math.floor(x), Math.floor(z)) >= 0;
  const near = width / 2 + 1.5;
  // Every quarter of a cell, and a little further in the same direction.
  const way = stepsAlong(line, 0.25);
  const [, , dx, dz] = way.at(-1);
  const last = line.at(-1);
  const own = way.length;
  if (dx || dz) for (let s = 0.25; s <= near; s += 0.25) way.push([last[0] + dx * s, last[1] + dz * s, dx, dz]);

  let [low, high, met] = [Infinity, -Infinity, Infinity];
  // Water just before its beginning is met as well as water just behind its end.
  if (way.length > 1) for (let s = 0.25; s <= near; s += 0.25) {
    const [x, z] = [line[0][0] - way[0][2] * s, line[0][1] - way[0][3] * s];
    if (inside(x, z)) met = Math.min(met, groundFor(map, surface, x, z, under).level);
  }
  let before = null;
  for (let i = 0; i < way.length; i++) {
    const [x, z] = way[i];
    // Streams come in from beyond the map; the ground there is like that at its rim.
    if (!inside(x, z)) continue;
    const { h, level } = groundFor(map, surface, x, z, under);
    if (before !== null && before - h > DROP && h < low - 0.3 && way.length - i <= (near * 2) / 0.25) return { low: atBeach(low, met, under), high, edge: { x, z, dx: way[i][2], dz: way[i][3] } };
    before = h;
    met = Math.min(met, level);
    if (i >= own) continue;
    [low, high] = [Math.min(low, h), Math.max(high, h)];
  }
  return low === Infinity ? { low: 0, high: 0, edge: null } : { low: atBeach(low, met, under), high, edge: null };
}

/**
 * How high the surface of new water lies that is dug round a point: a little `under` the lowest ground around it. Ground behind the
 * edge of a cliff doesn't count, so that a pond on a hill stays up there. Where it meets other water it lies flush with that.
 */
export function shoreLevel(map, x, z, radius, under = 0.3) {
  const surface = surfaceOf(map);
  const { h: own, level: here } = groundFor(map, surface, x, z, under);
  let [low, met] = [own + 0.6, here];
  for (let turn = 0; turn < 16; turn++) {
    const [dx, dz] = [Math.cos((turn * Math.PI) / 8), Math.sin((turn * Math.PI) / 8)];
    let h = own;
    for (let s = 0.25; ; s += 0.25) {
      const far = Math.min(s, radius + 0.6);
      const [px, pz] = [x + dx * far, z + dz * far];
      if (cellIndex(map, Math.floor(px), Math.floor(pz)) < 0) break;
      const { h: next, level } = groundFor(map, surface, px, pz, under);
      if (h - next > DROP) break;
      h = next;
      met = Math.min(met, level);
      if (far < s || s >= radius + 0.6) {
        low = Math.min(low, h);
        break;
      }
    }
  }
  return shoreOf(atBeach(low, met, under), under);
}

const boxAround = (points, reach) => ({
  x0: Math.min(...points.map((p) => p[0])) - reach, x1: Math.max(...points.map((p) => p[0])) + reach,
  z0: Math.min(...points.map((p) => p[1])) - reach, z1: Math.max(...points.map((p) => p[1])) + reach,
});

/**
 * Digs and floods with a brush, making a body of water bigger.
 * @param {string} id of the water
 * @param {{depth?: number, banks?: "soft" | "cliff"}} [options]
 * @returns {Dirty | null}
 */
export function paintWater(map, id, { x, z, radius, shape = "round" }, { depth = 1.6, banks = "soft" } = {}) {
  const index = indexOf(map, id);
  if (index < 0) return null;
  const form = shape === "square" ? rect(x - radius, z - radius, x + radius, z + radius) : disc(x, z, radius);
  return flood(map, index, form, { x0: x - radius, z0: z - radius, x1: x + radius, z1: z + radius }, { depth, banks });
}

/**
 * Makes a body of water bigger by a whole shape.
 * @param {string} id of the water @param {import("./shapes.js").Shape} shape @param {{x0: number, z0: number, x1: number, z1: number}} box around it
 * @returns {Dirty | null}
 */
export function widenWater(map, id, shape, box, { depth = 1.6, banks = "soft", spared } = {}) {
  const index = indexOf(map, id);
  return index < 0 ? null : flood(map, index, shape, box, { depth, banks, spared });
}

/** Dries cells. The bed stays; fill it with `flatten` or `setCells`. @returns {Dirty | null} */
export function eraseWater(map, brush) {
  const touched = new Touched();
  eachCell(map, brush, (x, z, i) => {
    if (!map.wet[i]) return;
    map.wet[i] = 0;
    touched.cell(x, z);
  });
  return touched.dirty("water");
}

const wholeWater = (map) => {
  const a = area(map);
  return dirty(a.x0, a.z0, a.x1, a.z1, "water");
};

/** Changes a body of water: `level`, `wade`, `flow`, `name`. @returns {Dirty | null} */
export function updateWater(map, id, fields) {
  const water = map.water[indexOf(map, id)];
  if (!water) return null;
  Object.assign(water, fields, { id });
  return wholeWater(map);
}

/** Takes a body of water away. Its bed stays. @returns {Dirty | null} */
export function removeWater(map, id) {
  const index = indexOf(map, id);
  if (index < 0) return null;
  map.water.splice(index, 1);
  for (let i = 0; i < map.wet.length; i++) {
    if (map.wet[i] === index + 1) map.wet[i] = 0;
    else if (map.wet[i] > index + 1) map.wet[i]--;
  }
  return wholeWater(map);
}

/** @param {{x: number, z: number, yaw?: number, width?: number, top?: number | null, bottom?: number | null}} fields */
export function addFall(map, { x, z, yaw = 0, width = 3, top = null, bottom = null }) {
  const fall = { id: freshId(map.falls, "f"), x, z, yaw, width, top, bottom };
  map.falls.push(fall);
  return { fall, dirty: wholeWater(map) };
}

export function updateFall(map, id, fields) {
  const fall = map.falls.find((f) => f.id === id);
  if (!fall) return null;
  Object.assign(fall, fields, { id });
  return wholeWater(map);
}

export function removeFall(map, id) {
  const before = map.falls.length;
  map.falls = map.falls.filter((f) => f.id !== id);
  return map.falls.length < before ? wholeWater(map) : null;
}

/** The body of water over a point, or `null`. */
export function waterAt(map, x, z) {
  const i = cellIndex(map, Math.floor(x), Math.floor(z));
  return i < 0 || !map.wet[i] ? null : map.water[map.wet[i] - 1];
}

/** Whether a point's ground is under water. (The cells of a body of water also hold its dry banks.) */
export function isUnder(map, x, z) {
  const water = waterAt(map, x, z);
  return water !== null && groundHeight(map, x, z) < water.level - 0.02;
}

// ---------------------------------------------------------------- surfaces

/** Waters that differ by no more than this are one water to the eye: where they touch, the higher one runs down to the lower. */
export const RAPID = 0.7;
/** And so far down they run white, unless a cliff is between them. */
const CASCADE = 3;
/** So far on both sides of a mouth the currents of two waters pass into each other, and so far around a place its current comes from. */
const MOUTH = 4;
const BLUR = 1.4;
/** So far off the foot of a fall its water still pushes the pond's. */
const SPREADS = 3.2;
/** Points down the water that runs over the bank to a fall. */
const SKIN_ROWS = 14;

/** What {@link current} gives for a stream, or `null` for still water. */
const running = ({ flow }) => (flow && flow.points.length > 1 ? current(flow.points, flow.width, flow.speed) : null);

/**
 * The current of a body of water, `(x, z) → [vx, vz]`. Where it meets another one the current of a stream fades into a pond, and two streams run into
 * one, the same for both, so that no line shows.
 */
function currents(map, index) {
  const water = map.water[index];
  const a = area(map);
  const run = running(water);
  const others = new Map([[index, run]]);
  const runOf = (i) => {
    if (!others.has(i)) others.set(i, running(map.water[i]));
    return others.get(i);
  };
  const meets = (cell) => {
    const other = map.wet[cell] - 1;
    return other >= 0 && other !== index && (water.flow || map.water[other].flow) && Math.abs(map.water[other].level - water.level) <= RAPID;
  };
  const mouths = [];
  for (let j = 0; j < a.d; j++) {
    for (let i = 0; i < a.w; i++) {
      const cell = j * a.w + i;
      if (map.wet[cell] !== index + 1) continue;
      if (i + 1 < a.w && meets(cell + 1)) mouths.push([a.x0 + i + 1, a.z0 + j + 0.5]);
      if (i && meets(cell - 1)) mouths.push([a.x0 + i, a.z0 + j + 0.5]);
      if (j + 1 < a.d && meets(cell + a.w)) mouths.push([a.x0 + i + 0.5, a.z0 + j + 1]);
      if (j && meets(cell - a.w)) mouths.push([a.x0 + i + 0.5, a.z0 + j]);
    }
  }
  const own = run ?? (() => [0, 0]);
  if (!mouths.length) return own;
  const near = around(mouths, MOUTH);
  const off = (x, z) => Math.min(...mouths.map((p) => Math.hypot(p[0] - x, p[1] - z)));
  const streams = map.water.flatMap((other, i) => (other.flow && Math.abs(other.level - water.level) <= RAPID ? [i] : []));
  /** A stream pushes on into still water, and gets lost there. */
  const pushed = (x, z) => {
    const left = 1 - smooth(off(x, z) / MOUTH);
    return streams.reduce((best, i) => {
      const [vx, vz] = left > 0 ? (runOf(i)?.(x, z) ?? best) : best;
      return Math.hypot(vx, vz) * left > Math.hypot(...best) ? [vx * left, vz * left] : best;
    }, [0, 0]);
  };
  const known = new Map();
  const ofCell = (x, z) => {
    const cell = cellIndex(map, x, z);
    if (known.has(cell)) return known.get(cell);
    const there = cell < 0 ? 0 : map.wet[cell];
    const v = !there || Math.abs(map.water[there - 1].level - water.level) > RAPID ? null : (runOf(there - 1) ?? pushed)(x + 0.5, z + 0.5);
    known.set(cell, v);
    return v;
  };
  return (x, z) => {
    const mine = own(x, z);
    if (!near(x, z)) return mine;
    const far = off(x, z);
    if (far >= MOUTH) return mine;
    let [sx, sz, sum] = [0, 0, 0];
    for (let cz = Math.floor(z - 3); cz < z + 3; cz++) {
      for (let cx = Math.floor(x - 3); cx < x + 3; cx++) {
        const v = ofCell(cx, cz);
        if (!v) continue;
        const w = Math.exp(-((cx + 0.5 - x) ** 2 + (cz + 0.5 - z) ** 2) / (2 * BLUR * BLUR));
        [sx, sz, sum] = [sx + v[0] * w, sz + v[1] * w, sum + w];
      }
    }
    if (!sum) return mine;
    const mixed = 1 - smooth((far - 1) / (MOUTH - 1));
    return [mine[0] + (sx / sum - mine[0]) * mixed, mine[1] + (sz / sum - mine[1]) * mixed];
  };
}

/** Whether a place is no farther than that from the box around some points: a quick look before a slow one. */
function around(points, reach) {
  if (!points.length) return () => false;
  const { x0, x1, z0, z1 } = boxAround(points, reach);
  return (x, z) => x > x0 && x < x1 && z > z0 && z < z1;
}

/**
 * The surface of one body of water. It is level, but for where it touches one that lies a little lower: there it slopes down to that, over
 * one cell, or a step would be seen with the bed behind it.
 * `flow` is the second UV map: the current in units per second, (x, z), as `water.rs` reads it. `colors` have
 * less red where the water foams.
 * It's worked out again only if something changed that it depends on: while the ground is raised beside a lake, that stays the same object.
 * @returns {null | {name: string, material: "water", positions, normals, uvs, flow, colors, indices}} `null` if it has no cells
 */
export function waterSurface(map, index) {
  if (!kept.has(map)) kept.set(map, new Map());
  const [known, sign] = [kept.get(map), signOf(map, index)];
  const last = known.get(map.water[index].id);
  if (last?.sign === sign) return last.surface;
  const surface = surfaceFor(map, index);
  known.set(map.water[index].id, { sign, surface });
  return surface;
}

/** The surfaces that were worked out last, for each map. */
const kept = new WeakMap();

/**
 * Everything that the surface of a body of water comes from, as a short text: its cells, the waters it meets, and its falls. The ground only matters
 * where it comes out of the water, and where two waters meet (`levelsAt` below); its bed may rise and sink without anybody seeing it up here.
 */
function signOf(map, index) {
  const water = map.water[index];
  const { heights } = surfaceOf(map);
  const bits = new Uint32Array(heights.buffer, heights.byteOffset, heights.length);
  const { w } = area(map);
  const own = index + 1;
  let [a, b] = [0x811c9dc5, 0x1000193];
  const add = (v) => {
    a = Math.imul(a ^ v, 0x01000193);
    b = Math.imul(b ^ (v >>> 7) ^ (v << 3), 0x85ebca6b) ^ (b >>> 13);
  };
  const { wet } = map;
  const near = [-w - 1, -w, -w + 1, -1, 1, w - 1, w, w + 1];
  for (let i = 0; i < wet.length; i++) {
    const it = wet[i];
    if (!it) continue;
    let [mine, meets] = [it === own, false];
    for (const step of near) {
      const other = wet[i + step];
      if (!other || other === it) continue;
      meets = true;
      if (other === own) mine = true;
    }
    if (!mine) continue;
    add(i);
    add(it);
    const c = i * 4;
    if (meets) for (let k = 0; k < 4; k++) add(bits[c + k]);
    else add(Math.min(heights[c], heights[c + 1], heights[c + 2], heights[c + 3]) <= water.level + SHOWS ? 1 : 0);
  }
  const sheets = fallSheets(map);
  const falls = sheets.some(({ stations }) => stations.some((one) => [one.above, one.below].some((other) => other && Math.abs(other.level - water.level) < 0.1)));
  if (falls && !numbers.has(sheets)) numbers.set(sheets, ++count);
  return [a, b, map.terrain, falls ? numbers.get(sheets) : 0, JSON.stringify(map.water)].join();
}
/** The sheets of falls are numbered, as they are the same object as long as nothing about them changes. */
const numbers = new WeakMap();
let count = 0;
/** Water that the ground covers by more than this isn't there. */
const SHOWS = 0.1;

function surfaceFor(map, index) {
  const water = map.water[index];
  const a = area(map);
  const run = currents(map, index);
  const { lands, leaves } = fallMeets(map, water);
  const [landing, leaving] = [around(lands.map((one) => one.at), SPREADS), around(leaves.map((one) => one.at), 2.5)];

  const { heights: h } = surfaceOf(map);
  // Water the ground covers whole needs no surface.
  const shows = (cell, level) => !map.terrain || Math.min(h[cell * 4], h[cell * 4 + 1], h[cell * 4 + 2], h[cell * 4 + 3]) <= level + SHOWS;
  /**
   * The surface at a corner of the grid, and how far the levels of the waters that meet there are apart. The higher one runs down to the lower one,
   * and over the ground if that stands between them. Over the edge of a cliff it doesn't: that takes a fall.
   */
  const levelsAt = (x, z) => {
    // Nearly everywhere it's alone.
    const alone = CORNERS.every(([i, j]) => {
      const cell = cellIndex(map, x - i, z - j);
      return cell < 0 || !map.wet[cell] || map.wet[cell] === index + 1;
    });
    if (alone) return [water.level, 0];
    let [low, high, bed, own] = [water.level, water.level, -Infinity, Infinity];
    const here = CORNERS.map(([i, j], k) => {
      const cell = cellIndex(map, x - i, z - j);
      const there = cell < 0 || !map.wet[cell] ? null : map.water[map.wet[cell] - 1];
      if (there === water) own = Math.min(own, h[cell * 4 + k]);
      return there && shows(cell, there.level) ? { level: there.level, h: h[cell * 4 + k] } : null;
    });
    for (const one of here) {
      if (!one) continue;
      const apart = Math.abs(one.level - water.level);
      if (apart > CASCADE || (apart > RAPID && Math.abs(one.h - own) > DROP)) continue;
      [low, high, bed] = [Math.min(low, one.level), Math.max(high, one.level), Math.max(bed, one.h)];
    }
    return [Math.min(high, Math.max(low, bed + 0.1)), high - low];
  };

  /** The current at a place, and how much the water foams there. */
  const currentAt = (x, z) => {
    let [vx, vz] = run(x, z);
    let churn = 0;
    let [near, best] = [Infinity, null];
    if (landing(x, z)) for (const { at } of lands) {
      const d = Math.hypot(x - at[0], z - at[1]);
      if (d < near) [near, best] = [d, at];
    }
    if (best && near < SPREADS) {
      // It foams where it meets the water, and spreads out from there.
      churn = 1 - 0.75 * near;
      const v = (0.9 * smooth(near / 0.9) * (1 - smooth((near - 1.2) / (SPREADS - 1.2)))) / Math.max(near, 1e-6);
      vx += (x - best[0]) * v;
      vz += (z - best[1]) * v;
    }
    [near, best] = [0, null];
    if (leaving(x, z)) for (const { at, way } of leaves) {
      // Water quickens and starts to foam just before the edge.
      const [dx, dz] = [x - at[0], z - at[1]];
      const n = smooth(1 + (dx * way[0] + dz * way[1]) / 2) * (1 - smooth(Math.abs(dx * way[1] - dz * way[0]) / 0.7 - 0.3));
      if (n > near) [near, best] = [n, way];
    }
    if (best) {
      churn = Math.max(churn, 0.42 * near);
      vx += best[0] * 1.4 * near;
      vz += best[1] * 1.4 * near;
    }
    return { vx, vz, churn };
  };

  const at = new Map();
  const [positions, uvs, flow, colors, indices] = [[], [], [], [], []];
  const point = (x, y, z, { vx, vz, churn }) => {
    positions.push(x, y, z);
    uvs.push(x / 4, z / 4);
    flow.push(vx, vz);
    colors.push(1 - Math.min(1, Math.max(0, churn)), 1, 1);
    return positions.length / 3 - 1;
  };
  const corner = (x, z) => {
    const key = (z - a.z0) * (a.w + 1) + x - a.x0;
    let i = at.get(key);
    if (i !== undefined) return i;
    const [y, apart] = levelsAt(x, z);
    const runs = currentAt(x, z);
    i = point(x, y, z, { ...runs, churn: Math.max(runs.churn, apart * 0.9) });
    at.set(key, i);
    return i;
  };
  for (let j = 0; j < a.d; j++) {
    for (let i = 0; i < a.w; i++) {
      const cell = j * a.w + i;
      if (map.wet[cell] !== index + 1) continue;
      if (!shows(cell, water.level)) continue;
      const [x, z] = [a.x0 + i, a.z0 + j];
      const [nw, ne, sw, se] = [corner(x, z), corner(x + 1, z), corner(x, z + 1), corner(x + 1, z + 1)];
      indices.push(sw, se, ne, sw, ne, nw);
    }
  }
  if (!indices.length) return null;
  // On over the bank and round the edge of its falls. This comes last: where two parts of a mesh of water lie over each other, the page shows the later one.
  for (const { stations } of fallSheets(map)) {
    let before = null;
    for (const one of stations) {
      if (one.above !== water) {
        before = null;
        continue;
      }
      const { from, to, y } = one.skin;
      const row = Array.from({ length: SKIN_ROWS + 1 }, (_, r) => {
        const step = from + ((to - from) * r) / SKIN_ROWS;
        const [x, z] = one.at(step);
        const runs = currentAt(x, z);
        return point(x, y(step), z, { ...runs, churn: Math.max(runs.churn * 0.8, 0.7 * smooth(step / to)) });
      });
      if (before) for (let r = 0; r < SKIN_ROWS; r++) indices.push(before[r + 1], row[r + 1], row[r], before[r + 1], row[r], before[r]);
      before = row;
    }
  }
  const count = positions.length / 3;
  return {
    name: `water_${water.id}`,
    material: "water",
    positions: new Float32Array(positions),
    normals: Float32Array.from({ length: count * 3 }, (_, i) => (i % 3 === 1 ? 1 : 0)),
    uvs: new Float32Array(uvs),
    flow: new Float32Array(flow),
    colors: new Float32Array(colors),
    indices: new Uint32Array(indices),
  };
}

/** Floods along a drag, from the last point to this one. @returns {Dirty | null} */
export function strokeWater(map, id, from, to, radius, options) {
  return mergeDirty(...strokePoints(from, to, radius).map(([x, z]) => paintWater(map, id, { x, z, radius }, options)));
}
