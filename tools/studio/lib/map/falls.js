/**
 * Waterfalls: how the water runs over the ground there really is, where a fall stands well, and what is wrong with one.
 *
 *     const { fall, dirty } = addFall(map, { ...fallPlace(map, x, z), width: 3 });   // the best place near a click
 *
 * A fall is worked out in strips a quarter of a unit wide ({@link fallCourse}). In each of them the water comes from the pond above
 * (or wells up between stones, if there is none), runs over the ground to the edge, flies off it in a bow, lands wherever the ground
 * catches it and runs on into the water below. So the same rule does for straight cliffs, corners, uneven ground and soft slopes.
 * What is seen of falls is in `fallsheet.js`.
 */

import { area, cellIndex } from "./model.js";
import { clamp } from "./shapes.js";
import { surfaceOf } from "./surface.js";
import { bankOut, foldedHeight } from "./terrain.js";

/** The strips are this wide, and looked at in steps this long. */
const STRIP = 0.25;
export const STEP = 0.1;
const STEPS = (units) => Math.round(units / STEP);
/** How far the edge may be from where the fall stands. */
const NEAR = STEPS(1.5);
/** How far a pond may be behind the edge for its water to come over it, and how much higher the bank between. */
const FEEDS = STEPS(2.2);
const RIM = 0.35;
/** A spring wells up this far behind the edge. */
const HEAD = STEPS(1);
/** Below this drop water only runs downhill. */
const LEAST = 0.45;
/** How fast water that flies off an edge bends down. */
const BEND = 15;
/** An edge is seen a little further out than it is: turf hangs over it, and where it is low it is a round bank. */
const TURF = 0.3;
const LOW = 0.65;
/** How far water runs on after it has landed: into water, if there is some so near, or till it seeps away. */
const RUNS = STEPS(3.5);
const SEEPS = STEPS(0.5);
/** The longest way over the ground. */
const LONGEST = STEPS(14);
/** The sheet lies this much over the ground. */
export const OVER = 0.035;

/** Which way a fall runs, seen from above. */
export const heading = ({ yaw = 0 }) => [Math.sin((yaw * Math.PI) / 180), Math.cos((yaw * Math.PI) / 180)];
/** The place in the map of a point `s` along the edge and `d` down the way of a fall, and the other way round. */
export const placeOf = ({ x, z }, [fx, fz], s, d) => [x + s * fz + d * fx, z - s * fx + d * fz];
export const withinOf = ({ x, z }, [fx, fz], px, pz) => [(px - x) * fz - (pz - z) * fx, (px - x) * fx + (pz - z) * fz];

/** Whether something of a size at the foot of a cliff would stand in the water that comes down there. */
export function inFall(map, x, z, wide = 0) {
  return map.falls.some((fall) => {
    const [s, d] = withinOf(fall, heading(fall), x, z);
    return Math.abs(s) < fall.width / 2 + wide && Math.abs(d) < IN_FALL;
  });
}
const IN_FALL = 2;

/** Where the water of falls runs over the ground, from where it wells up or leaves a pond to where it ends: `(x, z) → boolean`. */
export function underFalls(map) {
  const courses = fallCourses(map);
  return (x, z) => courses.some(({ fall, way, strips }) => {
    const [s, d] = withinOf(fall, way, x, z);
    if (Math.abs(s) > fall.width / 2 + 0.1) return false;
    const { falls, start, end } = strips[Math.round(clamp(s / fall.width + 0.5, 0, 1) * (strips.length - 1))];
    return falls && d > start * STEP - 0.2 && d < end * STEP + 0.2;
  });
}

/** The cells in which {@link inFall} can say so. */
export function fallBox({ x, z, width }) {
  const far = Math.hypot(width / 2 + 0.6, IN_FALL);
  return { x0: Math.floor(x - far), z0: Math.floor(z - far), x1: Math.ceil(x + far), z1: Math.ceil(z + far) };
}

/**
 * @typedef {object} Strip one strip of a fall; steps are {@link STEP} long and counted from where the fall stands
 * @property {number} s how far along the edge it is
 * @property {boolean} falls whether the water comes down here at all
 * @property {number} edge the last step on top
 * @property {number} start the step where the water comes from
 * @property {number} end the step where it is gone
 * @property {number} top height of the water at the edge
 * @property {number} foot height where it ends
 * @property {(step: number) => number} y the water's height at a step
 * @property {(step: number) => number} air how far it flies free there: 0 = on the ground, 1
 * @property {object | null} above the pond or stream it comes from
 * @property {object | null} below the one it ends in
 * @property {boolean} shared another waterfall already runs here
 */

/** The ground, or the water over it, at a place, and the ground itself: `[height, water, bed]`. */
export function looker(map) {
  const surface = surfaceOf(map);
  const a = area(map);
  return (x, z) => {
    let [cx, cz] = [Math.floor(x), Math.floor(z)];
    if (cx < a.x0 || cz < a.z0 || cx >= a.x1 || cz >= a.z1) {
      if (map.edge === "drop") return [-map.edge_depth, null, -map.edge_depth];
      [cx, cz] = [clamp(cx, a.x0, a.x1 - 1), clamp(cz, a.z0, a.z1 - 1)];
    }
    const i = cellIndex(map, cx, cz);
    const [fx, fz] = [clamp(x - cx, 0, 1), clamp(z - cz, 0, 1)];
    // As it is drawn: a cell whose corners lie at different heights is folded.
    const h = surface.heights;
    const height = surface.cuts.has(i) ? surface.heightIn(i, fx, fz) : foldedHeight(h[i * 4], h[i * 4 + 1], h[i * 4 + 2], h[i * 4 + 3], fx, fz);
    const water = map.wet[i] ? map.water[map.wet[i] - 1] : null;
    return water && height < water.level - 0.02 ? [water.level, water, height] : [height, null, height];
  };
}

/**
 * The ground down a line, step by step, looked at when it's asked for. `h`: its height, or the water's over it, `wet`: that water, `bed`: the ground itself.
 * @param {(d: number) => [number, number]} at the place in the map so far down the line, in units
 * @param {{top?: number | null, bottom?: number | null}} byHand heights that hold against the ground
 * @param {{rough?: boolean, beside?: (d: number, side: number) => [number, number] | null}} [options] `rough`: quicker, for choosing among many places;
 *   `beside`: a place `side` units to the side of the line, or `null` if that isn't the fall's any more
 */
export function groundAlong(look, at, { top = null, bottom = null }, { rough = false, beside = () => null } = {}) {
  const [heights, waters, beds] = [new Map(), new Map(), new Map()];
  const see = (k) => {
    let [height, water, bed] = look(...at(k * STEP));
    // A bank right before the edge is highest between two steps.
    const [ahead] = rough ? [height] : look(...at((k + 0.95) * STEP));
    if (ahead > height && ahead < height + 0.3) [height, water] = [ahead, null];
    // Turf hangs over edges beside it, too, and no bump between two strips may stick out of the water.
    for (const side of rough ? [] : [-0.22, -0.12, 0.12, 0.22]) {
      const place = beside(k * STEP, side);
      if (!place) continue;
      const [other, wetToo] = look(...place);
      if (other - height > 0.5) [height, water] = [other - 0.02, null];
      else if (Math.abs(side) < 0.2 && !wetToo && !water) height = Math.max(height, other);
    }
    heights.set(k, k <= 0 && top != null ? Math.max(height, top) : k > 0 && bottom != null ? Math.max(height, bottom) : height);
    waters.set(k, water);
    beds.set(k, Math.min(bed, heights.get(k)));
  };
  const from = (list) => (k) => (list.has(k) || see(k), list.get(k));
  return { h: from(heights), wet: from(waters), bed: from(beds) };
}

/** The last step on top, where the ground drops most, not far off. `null`: nowhere. */
export function edgeOf(h) {
  let edge = null;
  let most = 0;
  for (let k = -NEAR; k <= NEAR; k++) {
    const drop = Math.min(1.5, h(k) - h(k + 6));
    const much = drop - 0.25 * Math.abs(k * STEP);
    if (drop > 0.25 && much > most) [edge, most] = [k, much];
  }
  if (edge === null) return null;
  for (let i = 0; i < 8 && h(edge + 1) >= h(edge) - 0.05; i++) edge++;
  // Up a slope to where that begins; but not up the next cliff.
  for (let i = 0; i < 30 && h(edge - 1) > h(edge) + 0.03 && h(edge - 1) < h(edge) + 0.5; i++) edge--;
  return edge;
}

/**
 * Lets water run off an edge: it flies in a bow, lands where the ground catches it, and runs on into the water below or till it's gone.
 * @param {{h: (k: number) => number, wet: (k: number) => object | null, bed: (k: number) => number}} ground
 * @param {number | null} [bottom] a height set by hand where it ends
 * @returns {null | {lie: number[], air: number[], end: number, foot: number, below: object | null}} `lie` and `air` from the edge on; `null`: it only runs downhill
 */
export function pour({ h, wet, bed }, edge, bottom = null) {
  const lie = [h(edge) + OVER];
  const air = [0];
  let [y, speed, rests, below, k, runs] = [lie[0], 0, 0, null, edge, null];
  while (k < edge + LONGEST) {
    k++;
    let ground = Math.max(h(k), Math.min(h(k - 1), h(k) + 0.13) - 0.05);
    for (let j = 1; j <= 5; j++) {
      const top = h(k - j);
      if (top - h(k - j + 1) < 0.13) continue;
      const [tall, out] = [top - bed(k), (j - 0.5) * STEP];
      const wide = tall < LOW ? bankOut(tall) : TURF;
      if (out < wide) ground = Math.max(ground, top - (tall < LOW ? tall * (out / wide) ** 2 : 0.12 * out));
    }
    const into = wet(k) && ground < h(k) + 0.02 ? wet(k) : null;
    ground += OVER;
    const dropped = lie[0] - ground;
    if (ground > y + 0.15) {
      k--;
      break; // it can't run uphill
    }
    speed -= BEND * STEP;
    const flies = y + speed * STEP;
    const [was, landed] = [y, flies <= ground];
    y = Math.max(flies, ground);
    lie.push(y);
    air.push(clamp((y - ground) / 0.3, 0, 1));
    if (!landed) {
      rests = 0;
      continue;
    }
    speed = clamp((ground - was) / STEP, -3, 0);
    if (dropped < LEAST - 0.1) continue;
    if (into || (bottom != null && y <= bottom + OVER + 1e-6)) {
      // Into the water, and a little under it.
      below = into;
      lie[lie.length - 1] = y - OVER;
      lie.push(y - OVER - 0.1);
      air.push(0);
      k++;
      break;
    }
    if (h(k) - h(k + 5) > 0.17) {
      rests = 0;
      continue;
    }
    if (!rests++) {
      runs = SEEPS;
      for (let j = 1; j <= RUNS && h(k + j) < ground + 0.1; j++) {
        if (wet(k + j)) {
          runs = RUNS + 1;
          break;
        }
      }
    }
    if (rests > runs) break;
  }
  const foot = lie.at(-1);
  return h(edge) - foot < LEAST ? null : { lie, air, end: k, foot, below };
}

/** The pond or stream behind an edge whose water comes over it, and the step where it begins: `null` and a spring, if there is none. */
export function sourceOf({ h, wet }, edge) {
  for (let j = 0, rim = -Infinity; j <= FEEDS; j++) {
    rim = Math.max(rim, h(edge - j));
    if (wet(edge - j) && rim - h(edge - j) <= RIM) return { above: wet(edge - j), start: edge - j - 1 };
  }
  return { above: null, start: edge - HEAD };
}

/** @param {boolean} rough quicker, for choosing among many places @returns {Strip} */
function strip(look, fall, way, s, rough) {
  const at = (d) => placeOf(fall, way, s, d);
  const beside = (d, side) => (Math.abs(s + side) > fall.width / 2 + 1e-6 ? null : placeOf(fall, way, s + side, d));
  const ground = groundAlong(look, at, fall, { rough, beside });
  const { h } = ground;
  const edge = edgeOf(h);
  const runs = edge === null ? null : pour(ground, edge, fall.bottom);
  if (!runs) return { s, falls: false, edge: 0, start: 0, end: 0, top: h(0), foot: h(0), y: h, air: () => 0, above: null, below: null, shared: false };
  const { above, start } = sourceOf(ground, edge);
  const { lie, air, end, foot, below } = runs;
  const from = (list, step, before) => {
    const j = step - edge;
    if (j < 0) return before(step);
    const i = Math.min(Math.floor(j), list.length - 1);
    return list[i] + (list[Math.min(i + 1, list.length - 1)] - list[i]) * (j - i);
  };
  const behind = (step) => {
    const i = Math.floor(step);
    return h(i) + (h(i + 1) - h(i)) * (step - i) + OVER;
  };
  return { s, falls: true, edge, start, end, top: h(edge), foot, y: (step) => from(lie, step, behind), air: (step) => from(air, step, () => 0), above, below, shared: false };
}

const mean = (list, of) => list.reduce((sum, one) => sum + of(one), 0) / list.length;
/** What most strips say, or `null`. */
function commonest(strips, of) {
  const counts = new Map();
  for (const one of strips) counts.set(of(one), (counts.get(of(one)) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

function courseOf(look, fall, wide = STRIP) {
  const way = heading(fall);
  const n = Math.max(2, Math.ceil(fall.width / wide - 1e-6));
  const strips = Array.from({ length: n + 1 }, (_, i) => strip(look, fall, way, (i / n - 0.5) * fall.width, wide > STRIP));
  const falling = strips.filter((one) => one.falls);
  return {
    fall, way, strips, falling,
    /** How much of its width comes down: 0..1. */
    share: falling.length / strips.length,
    top: falling.length ? mean(falling, (one) => one.top) : null,
    bottom: falling.length ? mean(falling, (one) => one.foot) : null,
    above: commonest(falling, (one) => one.above),
    below: commonest(falling, (one) => one.below),
  };
}

const known = new WeakMap();

/**
 * Where the ground matters to each fall: from behind its edge, where it looks for a pond, to where its water would seep away.
 * @returns {{fall: object, way: [number, number], back: number, far: number, side: number}[]} in units along its way and to each side
 */
function groundsOf(courses) {
  return courses.map(({ fall, way, falling }) => {
    const far = Math.max(3, ...falling.map(({ end }) => end * STEP + 4.2));
    // Falls side by side that turn a corner may run anywhere between their ways.
    const alone = !courses.some(({ fall: other }) => other !== fall && other.yaw !== fall.yaw && Math.hypot(other.x - fall.x, other.z - fall.z) < (fall.width + other.width) / 2 + 4);
    return { fall, way, back: alone ? 7 : far + 7, far, side: fall.width / 2 + (alone ? 1.5 : far) };
  });
}

/** A number for the ground at all those places: another one if it changed anywhere there. */
function signOf(map, surface, grounds) {
  const { heights, cuts } = surface;
  const bits = new Uint32Array(heights.buffer, heights.byteOffset, heights.length);
  const { x0, z0, x1, z1 } = area(map);
  let [a, b] = [0x811c9dc5, 0x1000193];
  const add = (v) => {
    a = Math.imul(a ^ v, 0x01000193);
    b = Math.imul(b ^ (v >>> 7) ^ (v << 3), 0x85ebca6b) ^ (b >>> 13);
  };
  for (const { fall, way, back, far, side } of grounds) {
    const reach = Math.hypot(Math.max(back, far) + 1, side + 1);
    for (let z = Math.max(z0, Math.floor(fall.z - reach)); z < Math.min(z1, fall.z + reach); z++) {
      for (let x = Math.max(x0, Math.floor(fall.x - reach)); x < Math.min(x1, fall.x + reach); x++) {
        const [s, d] = withinOf(fall, way, x + 0.5, z + 0.5);
        if (d < -back - 0.75 || d > far + 0.75 || Math.abs(s) > side + 0.75) continue;
        const i = cellIndex(map, x, z);
        for (let k = 0; k < 4; k++) add(bits[i * 4 + k]);
        if (cuts.has(i)) for (let k = 0; k < 9; k++) add(Math.round(surface.heightIn(i, 0.17 + 0.33 * (k % 3), 0.17 + 0.33 * Math.floor(k / 3)) * 1000));
      }
    }
  }
  return `${a} ${b}`;
}

/**
 * The ways of all falls of a map, in their order. They are kept, the very same objects, till the ground near one of them, the water or a fall
 * changes: while ground is raised somewhere else, nothing about the falls has to be worked out again.
 */
export function fallCourses(map) {
  const surface = surfaceOf(map);
  let wet = 0;
  if (map.falls.length) for (let i = 0; i < map.wet.length; i++) if (map.wet[i]) wet = (Math.imul(wet, 31) + map.wet[i] * 7 + i) | 0;
  const key = JSON.stringify([map.falls, map.water.map((w) => w.level), wet, map.edge, map.edge_depth]);
  const had = known.get(map);
  const same = (list, before) => list.length === before.length && list.every((one, i) => one === before[i]);
  if (had && had.key === key && same(map.falls, had.falls) && same(map.water, had.water)) {
    if (had.surface === surface) return had.courses;
    if (signOf(map, surface, had.grounds) === had.sign) {
      had.surface = surface;
      return had.courses;
    }
  }
  const look = looker(map);
  const courses = map.falls.map((fall) => courseOf(look, fall));
  courses.forEach((course, n) => {
    for (const one of course.falling) one.shared = courses.slice(0, n).some((other) => runsAt(other, course, one));
  });
  const grounds = groundsOf(courses);
  known.set(map, { surface, key, courses, falls: [...map.falls], water: [...map.water], grounds, sign: signOf(map, surface, grounds) });
  return courses;
}

/** Whether a fall already runs over the edge where a strip of another one does. */
function runsAt(other, course, one) {
  if (other.way[0] * course.way[0] + other.way[1] * course.way[1] < 0.6) return false;
  const [s, d] = withinOf(other.fall, other.way, ...placeOf(course.fall, course.way, one.s, one.edge * STEP));
  if (Math.abs(s) > other.fall.width / 2) return false;
  const next = other.strips[Math.round((s / other.fall.width + 0.5) * (other.strips.length - 1))];
  return next.falls && Math.abs(next.edge * STEP - d) < 0.9;
}

/** The way of a fall that doesn't stand on the map, looked at quickly: half as many strips. For choosing among places. */
export const roughCourse = (map, fall) => courseOf(looker(map), { id: "", top: null, bottom: null, ...fall }, STRIP * 2);

/** The way of one fall, which need not stand on the map. */
export function fallCourse(map, fall) {
  const n = map.falls.findIndex((f) => f === fall || (f.id === fall.id && f.x === fall.x && f.z === fall.z && f.yaw === fall.yaw && f.width === fall.width));
  return n >= 0 ? fallCourses(map)[n] : courseOf(looker(map), fall);
}

/** Where a fall starts and lands: heights and the bodies of water there. */
export function fallLevels(map, fall) {
  const course = fallCourse(map, fall);
  const { above, below } = course;
  if (!course.falling.length) {
    const level = fall.top ?? course.strips[0].top;
    return { top: level, bottom: level, above, below };
  }
  return { top: fall.top ?? above?.level ?? course.top, bottom: fall.bottom ?? below?.level ?? course.bottom, above, below };
}

// ---------------------------------------------------------------- where it stands well

/** How good a place is, or -Infinity: water should come over all of its width, off one even edge, from water into water. */
function worth({ fall, strips, falling, share, top, bottom, above, below }) {
  if (share < 0.6 || top - bottom < 0.7) return -Infinity;
  const edges = falling.map((one) => one.edge * STEP);
  const spread = Math.max(...edges) - Math.min(...edges);
  if (spread > fall.width * 0.65) return -Infinity; // it stands askew to the edge
  const deep = falling.map((one) => one.top);
  const uneven = Math.max(...deep) - Math.min(...deep);
  // A soft slope makes a cascade; over a cliff the water flies.
  const flies = falling.filter((one) => one.air(one.edge + 4) > 0.5).length / strips.length;
  return share * 3 - spread - uneven * 0.7 + Math.min(top - bottom, 3) * 0.3 + flies + (above ? 1.2 : 0) + (below ? 1.4 : 0);
}

/**
 * The best place for a waterfall near a point: on an edge, facing the way it drops.
 * @param {{width?: number, reach?: number, yaw?: number | null, wet?: boolean}} [options] `reach`: how far to look; `yaw`: only this
 *   direction; `wet`: only where it lands in water
 * @returns {null | {x: number, z: number, yaw: number, width: number, top: number, bottom: number, above: string | null, below: string | null}}
 *   heights, and the ids of the water it comes from and lands in
 */
export function fallPlace(map, x, z, { width = 3, reach = 2.5, yaw = null, wet = false } = {}) {
  const look = looker(map);
  const inside = (px, pz) => cellIndex(map, Math.floor(px), Math.floor(pz)) >= 0;
  const found = [];
  for (let turn = 0; turn < 8; turn++) {
    const facing = turn * 45;
    if (yaw !== null && ((facing - yaw) % 360 + 360) % 360 !== 0) continue;
    const way = heading({ yaw: facing });
    for (let j = Math.ceil((z - reach) * 2) / 2; j <= z + reach; j += 0.5) {
      for (let i = Math.ceil((x - reach) * 2) / 2; i <= x + reach; i += 0.5) {
        const far = Math.hypot(i - x, j - z);
        if (far > reach || !inside(i - way[0], j - way[1]) || !inside(i + way[0], j + way[1])) continue;
        // A quick look whether the ground drops here at all.
        const drop = look(i - way[0] * 0.3, j - way[1] * 0.3)[0] - look(i + way[0] * 0.5, j + way[1] * 0.5)[0];
        if (drop > 0.5) found.push({ x: i, z: j, yaw: facing, width, far, guess: far - Math.min(drop, 2) * 0.4 + (turn % 2) * 0.1 });
      }
    }
  }
  found.sort((a, b) => a.guess - b.guess);
  let best = null;
  for (const spot of found.slice(0, 40)) {
    const course = courseOf(look, { ...spot, top: null, bottom: null }, 0.5);
    if (wet && !course.below) continue;
    // Slanting falls only where the cliff slants.
    const much = worth(course) - spot.far * 1.1 - (spot.yaw % 90 ? 0.4 : 0);
    if (much === -Infinity || (best && much <= best.much)) continue;
    best = { much, spot, course };
  }
  if (!best) return null;
  const { spot, course } = best;
  // On the edge itself.
  const middle = course.strips[Math.floor(course.strips.length / 2)];
  const off = middle.falls ? middle.edge * STEP : 0;
  const snap = (v) => Math.round(v * 4) / 4 + 0; // + 0: no "-0"
  return {
    x: snap(spot.x + course.way[0] * off), z: snap(spot.z + course.way[1] * off), yaw: spot.yaw, width,
    top: course.above?.level ?? course.top, bottom: course.below?.level ?? course.bottom, above: course.above?.id ?? null, below: course.below?.id ?? null,
  };
}

const SIDES = ["south", "south-east", "east", "north-east", "north", "north-west", "west", "south-west"];
/** A direction in words: 90 is "east". */
const towards = (yaw) => SIDES[((Math.round(yaw / 45) % 8) + 8) % 8];

/**
 * What is wrong with where the falls of a map stand, in plain words, and the nearest place that would do. `checkFalls` in `connect.js` says the rest.
 * @returns {{fall: object, message: string, place: null | {x: number, z: number, yaw: number}, dry?: true}[]} `dry`: it ends on dry ground
 */
export function faultsOf(map) {
  const out = [];
  fallCourses(map).forEach((course, n) => {
    const { fall, falling, share, below, top, bottom } = course;
    const say = (message, options) => {
      let place = null;
      // Rather one that falls the same way.
      for (const reach of options ? [3, 7] : []) for (const yaw of [fall.yaw, null]) place ??= fallPlace(map, fall.x, fall.z, { width: fall.width, reach, yaw, ...options });
      if (place && Math.hypot(place.x - fall.x, place.z - fall.z) < 0.3 && place.yaw === fall.yaw) place = null;
      const where = place ? `. The nearest good place is ${place.x}, ${place.z}, facing ${towards(place.yaw)}` : options ? ". There is no good place near it: raise a cliff first (Ground, Layout)" : "";
      out.push({ fall, message: message + where, place: place && { x: place.x, z: place.z, yaw: place.yaw } });
    };
    if (falling.length < 2 || top - bottom < 0.5) return say("this waterfall has nowhere to fall: the ground doesn't drop in front of it", {});
    if (share < 0.6) return say("only part of this waterfall has an edge to fall over: the rest of it stands on level ground", {});
    const shared = falling.filter((one) => one.shared).length / falling.length;
    if (shared > 0.3) {
      const other = fallCourses(map).slice(0, n).find((c) => falling.some((one) => runsAt(c, course, one)));
      return say(shared > 0.9 ? `this waterfall stands in the same place as another one (${other.fall.id}) and isn't seen: take one of them away` : `this waterfall overlaps another one (${other.fall.id}): one that is wider would do for both`);
    }
    if (!below && !falling.some((one) => one.below)) {
      const place = fallPlace(map, fall.x, fall.z, { width: fall.width, reach: 6, wet: true });
      out.push({
        fall, dry: true, place: place && { x: place.x, z: place.z, yaw: place.yaw },
        message: "this waterfall ends on dry ground: dig a pond at its foot" + (place ? `, or move it to ${place.x}, ${place.z}, facing ${towards(place.yaw)}, where there is water` : ""),
      });
    }
  });
  return out;
}
