/**
 * Water that belongs together is led to each other: a waterfall and the pond behind its edge, or the one near its foot.
 *
 *     const { dirty, above, below, pool } = connectFall(map, fall.id);   // digs channels at the ponds' level, and a pool if there is no water below
 *     joinFalls(map, water.id);                                          // the same for the falls near water that has just been dug
 *     checkFalls(map);                                                   // [{fall, message, place?: {x, z, yaw}, connect?: true}]
 *
 * Nothing here happens by itself: maps that exist stay as they are, and only `checkFalls` says what could be connected.
 */

import { Touched, mergeDirty } from "./dirty.js";
import { setCorners } from "./edit.js";
import { STEP, fallCourse, faultsOf, placeOf, roughCourse, withinOf } from "./falls.js";
import { CORNERS, area, cellIndex } from "./model.js";
import { band, clamp, curve, union } from "./shapes.js";
import { surfaceOf } from "./surface.js";
import { digPond, shoreLevel, widenWater } from "./water.js";

/** Water so far from a fall is led to it, if it doesn't lie deeper under the ground there than this. */
const REACH = 6;
const LOWER = 1.4;
/** A channel is so much wider than its fall: its shores slope and wander. */
const WIDER = 1.2;
const DEPTH = 1.2;
/** No channel is dug through ground so much higher than its water, nor over ground so much lower. */
const HILL = 1.7;
const HOLLOW = 0.25;
/** Water comes over an edge if it stands so near to it, behind a bank no higher than this over it. It would also run farther over the grass, but not well. */
const CLOSE = 1.8;
const BANK = 0.2;
/** So high a bank stands over the water where it runs along a cliff. */
const SHORE = 0.3;
/** So much of a fall has water above and below when it's connected. */
const ENOUGH = 0.8;
/** It's worth a warning if it is less than this above, and it ends on dry ground if it's less than this below. */
const HALF = 0.5;
const HARDLY = 0.34;

const between = (p, q, t) => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];

/** The water near a line, on one side of it: `{x, z, far, deep, water}` for each cell, the nearest ones first. */
function waterNear(map, [a, b], way, height, id) {
  const { heights: h } = surfaceOf(map);
  const { x0, z0, x1, z1 } = area(map);
  const out = [];
  const [dx, dz] = [b[0] - a[0], b[1] - a[1]];
  const long = dx * dx + dz * dz || 1;
  for (let z = Math.max(z0, Math.floor(Math.min(a[1], b[1]) - REACH)); z < Math.min(z1, Math.max(a[1], b[1]) + REACH); z++) {
    for (let x = Math.max(x0, Math.floor(Math.min(a[0], b[0]) - REACH)); x < Math.min(x1, Math.max(a[0], b[0]) + REACH); x++) {
      const i = cellIndex(map, x, z);
      const water = map.wet[i] ? map.water[map.wet[i] - 1] : null;
      if (!water || (id && water.id !== id) || water.level > height + 0.1 || water.level < height - LOWER) continue;
      const deep = water.level - Math.min(h[i * 4], h[i * 4 + 1], h[i * 4 + 2], h[i * 4 + 3]);
      if (deep < 0.15) continue;
      const [px, pz] = [x + 0.5 - a[0], z + 0.5 - a[1]];
      const t = clamp((px * dx + pz * dz) / long, 0, 1);
      const [ox, oz] = [px - dx * t, pz - dz * t];
      const [far, before] = [Math.hypot(ox, oz), ox * way[0] + oz * way[1]];
      if (before > 0.2 && far <= REACH + 0.5) out.push({ x: x + 0.5, z: z + 0.5, far, deep, water });
    }
  }
  return out.sort((p, q) => p.far - q.far);
}

/** The way from a line to water near it: the middle of a channel. `null`: there is no water, or a hill or a hollow between. */
function wayTo(map, line, way, height, { width, id = null }) {
  const cells = waterNear(map, line, way, height, id);
  const surface = surfaceOf(map);
  const from = between(...line, 0.5);
  const tried = [];
  for (const near of cells) {
    if (tried.length > 7) break;
    if (tried.some((one) => one.water === near.water && Math.hypot(one.x - near.x, one.z - near.z) < 1.6)) continue;
    tried.push(near);
    // Right into it, not only to its shore.
    const good = (one) => one.deep - 0.2 * Math.hypot(one.x - near.x, one.z - near.z);
    const inside = cells.filter((one) => one.water === near.water && Math.hypot(one.x - near.x, one.z - near.z) < 2.3).reduce((best, one) => (good(one) > good(best) ? one : best), near);
    const straight = Math.min(1.4, near.far * 0.5);
    const points = [from, ...(near.far > 1 ? [[from[0] + way[0] * straight, from[1] + way[1] * straight]] : []), [near.x, near.z]];
    if (inside !== near) points.push([inside.x, inside.z]);
    const { level } = near.water;
    const middle = curve(points);
    let dry = 0;
    const open = middle.every(([x, z], i) => {
      const [px, pz] = middle[Math.max(0, i - 1)];
      const [qx, qz] = middle[Math.min(middle.length - 1, i + 1)];
      const long = Math.hypot(qx - px, qz - pz) || 1;
      return [-0.35, 0, 0.35].every((side) => {
        const [sx, sz] = [x - ((qz - pz) / long) * width * side, z + ((qx - px) / long) * width * side];
        if ((sx - from[0]) * way[0] + (sz - from[1]) * way[1] < 0.5) return true; // the edge itself
        const c = cellIndex(map, Math.floor(sx), Math.floor(sz));
        if (c < 0) return false;
        const other = map.wet[c] ? map.water[map.wet[c] - 1] : null;
        const ground = surface.ownHeight(sx, sz);
        if (other && ground < level - 0.1) return Math.abs(other.level - level) < 0.1;
        dry++;
        return ground > level - HOLLOW && ground < level + HILL;
      });
    });
    // If there's water all the way, digging again wouldn't help.
    if (open && dry > middle.length * 0.3) return { water: near.water, points, far: near.far };
  }
  return null;
}

/** Whether water comes over the edge in a strip of a fall. */
const isFed = (one) => one.falls && one.above && (one.edge - one.start) * STEP <= CLOSE && one.top <= one.above.level + BANK;

/**
 * The same place for a fall, as wide as the water that comes over the edge there, and facing straight away from that edge: a pond that reaches
 * a cliff falls over it in one sheet. Without water behind the edge it stays as it is.
 * @template {{x: number, z: number, yaw: number, width: number}} T
 * @param {T} place @param {{least?: number}} [options] it isn't made narrower than that @returns {T}
 */
export function fitFall(map, place, { least = 1 } = {}) {
  let best = fitFacing(map, place, least);
  if (!best) return place;
  // A small part of an edge with steps faces another way than all of it.
  for (const turn of [-45, 45]) {
    const other = fitFacing(map, { ...place, yaw: (place.yaw + turn + 360) % 360 }, least);
    if (other && other.width > best.width * 1.3 + 0.5) best = other;
  }
  return best;
}

function fitFacing(map, place, least) {
  let best = null;
  let at = place;
  for (let round = 0; round < 3; round++) {
    const { strips, way } = roughCourse(map, { x: at.x, z: at.z, yaw: at.yaw, width: WIDEST * 2 });
    const reach = Math.max(1, at.width / 2);
    const start = strips.filter((one) => isFed(one) && Math.abs(one.s) <= reach).sort((a, b) => Math.abs(a.s) - Math.abs(b.s))[0];
    if (!start) break;
    const same = (one) => isFed(one) && Math.abs(one.above.level - start.above.level) < 0.1;
    const first = strips.indexOf(start);
    const [from, to] = [-1, 1].map((side) => {
      let [last, dry] = [first, 0];
      for (let i = first + side; strips[i] && dry <= GAP; i += side) {
        const gone = Math.abs(strips[i].s - strips[last].s);
        // On along the same edge, not at one farther back.
        if (same(strips[i]) && Math.abs(strips[i].edge - strips[last].edge) * STEP <= 1 + gone) [last, dry] = [i, 0];
        else dry += Math.abs(strips[i].s - strips[i - side].s);
      }
      return last;
    });
    const [a, b] = [strips[from].s, strips[to].s];
    // Over its shores as well, or they'd stand there bare.
    const width = clamp(Math.round((b - a + SHORES) * 2) / 2, Math.min(least, WIDEST), WIDEST);
    // All that water, and otherwise as near to where it was as can be.
    const [left, right] = [b - width / 2, a + width / 2];
    const s = left < right ? clamp(0, left, right) : clamp(start.s, right, left);
    const mine = strips.slice(from, to + 1).filter((one) => one.falls && Math.abs(one.s - s) <= width / 2);
    // How its edge runs: aslant to this fall, or not.
    const [ms, md] = [mean(mine, (one) => one.s), mean(mine, (one) => one.edge * STEP)];
    const slant = b - a < 2 ? 0 : mean(mine, (one) => (one.s - ms) * (one.edge * STEP - md)) / mean(mine, (one) => (one.s - ms) ** 2);
    const [x, z] = placeOf(at, way, s, md + slant * (s - ms)).map((v) => Math.round(v * 4) / 4 + 0);
    const next = { ...place, x, z, yaw: facing(way[0] - slant * way[1], way[1] + slant * way[0]), width };
    if (roughCourse(map, { x, z, yaw: next.yaw, width }).share < 0.75) break;
    const done = best && next.x === best.x && next.z === best.z && next.width === best.width && next.yaw === best.yaw;
    if (!best || next.width >= best.width) best = next;
    if (done) break;
    at = next;
  }
  return best;
}
const mean = (list, of) => list.reduce((sum, one) => sum + of(one), 0) / list.length;
/** A direction in steps of five degrees; straight or diagonal if it's nearly that. */
function facing(x, z) {
  const yaw = (Math.atan2(x, z) * 180) / Math.PI;
  const plain = Math.round(yaw / 45) * 45;
  return ((Math.abs(yaw - plain) < 6 ? plain : Math.round(yaw / 5) * 5) + 360) % 360;
}
/** No fall is made wider than this by itself; a dry bit this long in the water at the edge doesn't end it. */
const WIDEST = 14;
const GAP = 0.8;
const SHORES = 0.8;

/** The edge of a fall, or where its water lands, as a line. */
const lineOf = ({ fall, way, falling }, step) => [falling[0], falling.at(-1)].map((one) => placeOf(fall, way, one.s, step(one) * STEP));
/** A line behind all of its edge, however that runs. */
const behind = (course) => {
  const first = Math.min(...course.falling.map((one) => one.edge));
  return lineOf(course, () => first);
};

/**
 * The water a fall doesn't have, or not in all its width, though it's near.
 * @param {string | null} [id] only this water
 * @returns {{above: null | object, below: null | object, dry: boolean, apart: boolean}} `dry`: there is none below, and none near either; `apart`: hardly any
 *   comes from the water above
 */
export function fallLacks(map, fall, id = null) {
  const course = fallCourse(map, fall);
  const { way, falling, share } = course;
  if (falling.length < 2 || share < 0.5) return { above: null, below: null, dry: false, apart: false };
  const part = (test) => falling.filter(test).length / falling.length;
  const fed = part(isFed);
  const lands = part((one) => one.below);
  const options = { width: fall.width, id };
  const above = fed < ENOUGH ? wayTo(map, behind(course), way.map((v) => -v), course.top, options) : null;
  const foot = Math.max(...falling.map((one) => one.foot));
  const below = lands < ENOUGH ? wayTo(map, lineOf(course, (one) => Math.min(one.end, one.edge + 14)), way, foot, options) : null;
  return { above, below, dry: !below && lands < HARDLY && fall.bottom === null, apart: Boolean(above) && fed < HALF };
}

/** Digs from the edge of a fall back to the water behind it, right up to the edge in its full width. */
function leadAbove(map, { fall, way, falling }, { water, points }) {
  const [x, z] = points[0];
  const width = fall.width + WIDER;
  const over = [[x - way[0], z - way[1]], [x + way[0] * width, z + way[1] * width]];
  const dirty = widenWater(map, water.id, union(band(points, width), band(over, width)), around([...curve(points), ...over], width), { depth: DEPTH });
  return mergeDirty(dirty, holdIn(map, fall, way, water, Math.min(...falling.map((one) => one.edge)) * STEP));
}

/** Where a channel runs along a cliff beside its fall, a bank keeps the water in: over the edge it goes only where it falls. */
function holdIn(map, fall, way, water, edge) {
  const touched = new Touched();
  const atCliff = (x, z) => CORNERS.some(([i, j], k) => {
    const cell = cellIndex(map, x - i, z - j);
    return cell >= 0 && map.water[map.wet[cell] - 1] !== water && map.heights[cell * 4 + k] < water.level - 0.45;
  });
  const reach = fall.width / 2 + 3;
  for (let z = Math.floor(fall.z - reach); z <= fall.z + reach; z++) {
    for (let x = Math.floor(fall.x - reach); x <= fall.x + reach; x++) {
      const cell = cellIndex(map, x, z);
      if (cell < 0 || map.water[map.wet[cell] - 1] !== water) continue;
      const h = Array.from(map.heights.subarray(cell * 4, cell * 4 + 4));
      const next = h.map((v, k) => {
        const [cx, cz] = [x + CORNERS[k][0], z + CORNERS[k][1]];
        const [s, d] = withinOf(fall, way, cx, cz);
        const beside = Math.abs(s) > fall.width / 2 - 0.1 && d < edge - 0.4;
        return beside && v < water.level + SHORE && atCliff(cx, cz) ? water.level + SHORE : v;
      });
      if (setCorners(map, cell, ...next)) touched.cell(x, z);
    }
  }
  return touched.dirty("heights", "water");
}

/** The high ground and the water that a fall comes from: 1 for its cells. What is dug at its foot spares them. */
export function aboveFoot(map, { falling }) {
  const foot = Math.max(...falling.map((one) => one.foot));
  const { heights: h } = surfaceOf(map);
  return Uint8Array.from(map.wet, (wet, i) => (Math.max(h[i * 4], h[i * 4 + 1], h[i * 4 + 2], h[i * 4 + 3]) > foot + 1.2 || (wet && map.water[wet - 1].level > foot + 0.4) ? 1 : 0));
}

/** A shape at the foot of a fall. It doesn't go on behind the cliff, if that is only a wall. */
function atFoot(map, course, shape) {
  const { way } = course;
  const [mx, mz] = between(...lineOf(course, (one) => one.edge), 0.5);
  return (x, z) => Math.max(shape(x, z), -((x - mx) * way[0] + (z - mz) * way[1]) - 1.5);
}

function leadBelow(map, course, { water, points }) {
  const { fall, way } = course;
  const width = fall.width + WIDER;
  const line = [[points[0][0] - way[0] * 0.8, points[0][1] - way[1] * 0.8], ...points];
  // As wide as the fall where that lands, not round.
  const side = (fall.width - 1.4) / 2;
  const landing = [-side, side].map((s) => [points[0][0] + way[1] * s + way[0] * 0.2, points[0][1] - way[0] * s + way[1] * 0.2]);
  const shape = union(band(line, width), ...(side > 0.3 ? [band(landing, 2.6)] : []));
  return widenWater(map, water.id, atFoot(map, course, shape), around([...curve(line), ...landing], width), { depth: DEPTH, spared: aboveFoot(map, course) });
}

/** A small pool where a fall comes down on dry ground. */
function digPool(map, course) {
  const { fall, way } = course;
  const [mx, mz] = between(...lineOf(course, (one) => one.edge + 11), 0.5);
  const [x, z] = [mx + way[0] * 0.4, mz + way[1] * 0.4];
  const side = Math.max(0.2, fall.width / 2 - 0.7);
  const line = [-side, side].map((s) => [x + way[1] * s, z - way[0] * s]);
  return digPond(map, atFoot(map, course, band(line, 3.2)), { level: shoreLevel(map, x, z, 1.4), depth: DEPTH, name: "Pool", box: around(line, 3), spared: aboveFoot(map, course) });
}

const around = (points, reach) => ({
  x0: Math.min(...points.map((p) => p[0])) - reach, x1: Math.max(...points.map((p) => p[0])) + reach,
  z0: Math.min(...points.map((p) => p[1])) - reach, z1: Math.max(...points.map((p) => p[1])) + reach,
});

/**
 * Leads the water near a fall to it, above and below. If there is none below, a small pool is dug there.
 * @param {{pool?: boolean, water?: string | null}} [options] `water`: only this one
 * @returns {null | {dirty: import("./dirty.js").Dirty, above: object | null, below: object | null, pool: object | null}} the water it was
 *   connected to; `null`: nothing was lacking
 */
export function connectFall(map, id, { pool = true, water = null } = {}) {
  const fall = map.falls.find((f) => f.id === id);
  if (!fall) return null;
  const out = { dirty: null, above: null, below: null, pool: null };
  const { above } = fallLacks(map, fall, water);
  if (above) {
    out.above = above.water;
    out.dirty = leadAbove(map, fallCourse(map, fall), above);
  }
  // What is dug above changes how the water comes down.
  const { below, dry } = fallLacks(map, fall, water);
  if (below) {
    out.below = below.water;
    out.dirty = mergeDirty(out.dirty, leadBelow(map, fallCourse(map, fall), below));
  } else if (dry && pool && !water) {
    const made = digPool(map, fallCourse(map, fall));
    out.pool = made.water;
    out.dirty = mergeDirty(out.dirty, made.dirty);
  }
  return out.above || out.below || out.pool ? out : null;
}

/** Leads water that was just dug to the falls near it. @returns {import("./dirty.js").Dirty | null} */
export function joinFalls(map, water) {
  return mergeDirty(...map.falls.map((fall) => connectFall(map, fall.id, { pool: false, water })?.dirty ?? null));
}

const kindOf = (water) => (water.flow ? "stream" : "pond");

/**
 * What is wrong with the falls of a map, in plain words.
 * @returns {{fall: object, message: string, place: null | {x: number, z: number, yaw: number}, connect?: true}[]} `place`: the nearest one that
 *   would do; `connect`: {@link connectFall} puts it right
 */
export function checkFalls(map) {
  const out = faultsOf(map);
  for (const fall of map.falls) {
    const said = out.find((one) => one.fall === fall);
    if (said && !said.dry) continue;
    const { above, below, dry, apart } = fallLacks(map, fall);
    if (apart) out.push({ fall, place: null, connect: true, message: `this waterfall isn't connected to the ${kindOf(above.water)} behind it` });
    if (!said) continue;
    if (below) said.message = `this waterfall isn't connected to the ${kindOf(below.water)} near its foot`;
    if (below || dry) said.connect = true;
  }
  return out;
}
