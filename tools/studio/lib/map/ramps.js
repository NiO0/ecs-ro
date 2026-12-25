/**
 * Ramps that stay objects: they can be moved, widened or taken away, and the ground under them is as it was.
 *
 *     const { ramp, dirty } = addRamp(map, { kind: "earth", from: [2, 6], to: [2, -2], width: 3, ground: "dirt" });
 *     updateRamp(map, ramp.id, { width: 4 });
 *     removeRamp(map, ramp.id);
 *
 * | Kind | Looks like | Lies |
 * |---|---|---|
 * | `earth` | a worn way with stones beside it; its banks blend into the hill, its foot and top ease in and out | anywhere, in any direction |
 * | `rock` | cut into a cliff, with rock at its sides all the way down | over whole cells |
 * | `stone` | paved, between masonry walls: a short raised path (`raised.js`), with a slope or stairs | along the grid or at 45 degrees |
 *
 * `from` is the low end and `to` the high one (nothing breaks the other way round). Their heights are the ground's own there, and follow it, unless
 * `low` and `high` say otherwise. RAISED.md has more examples.
 */

import { CLIFF, SUB, freshId, round } from "./model.js";
import { hash, wander } from "./noise.js";
import { STEEP, changeCovered, snapRaised, tidyRaised } from "./raised.js";
import { clamp, smooth } from "./shapes.js";
import { surfaceOf } from "./surface.js";

/** @typedef {import("./dirty.js").Dirty} Dirty */
/**
 * @typedef {object} Ramp
 * @property {string} id
 * @property {string} name
 * @property {"earth" | "rock" | "stone"} kind
 * @property {[number, number]} from
 * @property {[number, number]} to
 * @property {number | null} low height at `from`; `null`: the ground's
 * @property {number | null} high height at `to`; `null`: the ground's
 * @property {number} width
 * @property {string | null} ground earth and rock: what it is painted with; `null`: as painted below
 * @property {string} paving stone: one of the kit's grounds
 * @property {string} edge stone: see `raised.js`
 * @property {string} rail stone: see `raised.js`
 * @property {"stairs" | "ramp"} climb stone: a slope or stairs
 */

export const RAMP_KINDS = ["earth", "rock", "stone"];
/** How steep the banks beside an earth ramp are. */
const BANK = 0.9;
/** How much of each end of a ramp eases in, at most. */
const EASE = 1.5;
/** How deep feet have worn the middle of a painted ramp. */
const HOLLOW = 0.14;
/** How far a ramp's paint runs out over the grass at both ends, about. */
const RUN = 1.3;
/** What it runs out over. On cobbles, planks and the like it ends where it ends. */
const SOFT = new Set(["grass", "grass_lush", "grass_dry", "straw", "dirt", "mud", "sand", "soil"]);
/** A piece of cliff that ramps leave over is taken away if its rock would be shorter than this, and no higher than SCRAP_HIGH. */
const SCRAP = 2.3;
const SCRAP_HIGH = 2.7;
/** What the ground may rise per cell where such a piece stood. */
const SCRAP_STEEP = 0.95;

/** A ramp with everything it needs. */
export function tidyRamp(raw) {
  const kind = RAMP_KINDS.includes(raw.kind) ? raw.kind : "earth";
  const width = clamp(raw.width ?? 3, 1, 24);
  const point = ([x, z]) => (kind === "stone" ? snapRaised(Math.round(width), x, z) : [x, z].map((v) => Math.round(v * 100) / 100 + 0));
  const height = (h) => (h === null || h === undefined ? null : round(h));
  const built = tidyRaised({ ...raw, points: [], climb: raw.climb ?? "ramp" });
  return {
    id: raw.id, name: raw.name ?? "", kind, from: point(raw.from), to: point(raw.to), low: height(raw.low), high: height(raw.high),
    width: kind === "stone" ? Math.round(width) : Math.round(width * 100) / 100, ground: raw.ground ?? null,
    paving: built.paving, edge: built.edge, rail: built.rail, climb: built.climb,
  };
}

/** The height of the ground (without paths) at a point, or beyond the map its nearest. */
function groundOf(surface, x, z) {
  const { area: a, ground: h } = surface;
  const [px, pz] = [clamp(x, a.x0, a.x1 - 1e-4), clamp(z, a.z0, a.z1 - 1e-4)];
  const [cx, cz] = [Math.floor(px), Math.floor(pz)];
  const i = ((cz - a.z0) * a.w + cx - a.x0) * 4;
  const [fx, fz] = [px - cx, pz - cz];
  const north = h[i] + (h[i + 1] - h[i]) * fx;
  return north + (h[i + 2] + (h[i + 3] - h[i + 2]) * fx - north) * fz;
}

/**
 * Where a ramp starts and ends, and how high.
 * @param {(end: "y0" | "y1", x: number, z: number) => number} [heightAt] the height of the ground at one of its ends
 */
function lineOf(surface, { from, to, low, high }, heightAt = (_, x, z) => round(groundOf(surface, x, z))) {
  const long = Math.hypot(to[0] - from[0], to[1] - from[1]);
  if (long < 0.5) return null;
  const [ux, uz] = [(to[0] - from[0]) / long, (to[1] - from[1]) / long];
  return {
    x: from[0], z: from[1], ux, uz, long,
    y0: low ?? heightAt("y0", from[0] - ux * 0.25, from[1] - uz * 0.25),
    y1: high ?? heightAt("y1", to[0] + ux * 0.25, to[1] + uz * 0.25),
  };
}

/**
 * How far up a ramp is at a share of its way, both 0..1: straight in the middle, eased at both ends.
 * @param {number} ease how much of its length each end takes to get from level to its slope
 */
export function easedClimb(t, ease) {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  if (ease <= 0) return t;
  const slope = 1 / (1 - ease);
  if (t < ease) return (slope * t * t) / (2 * ease);
  if (t > 1 - ease) return 1 - (slope * (1 - t) ** 2) / (2 * ease);
  return slope * (t - ease / 2);
}
/** What share of a ramp each end eases, for one that long. */
export const easeOf = (long) => Math.min(EASE, long * 0.25) / long;

/**
 * @typedef {object} Trail a painted ramp, for whoever draws it: it starts at (x, z), runs `long` units along (ux, uz) and is `2 * half` wide
 * @property {string} id
 * @property {"earth" | "rock"} kind
 * @property {number} x
 * @property {number} z
 * @property {number} ux
 * @property {number} uz
 * @property {number} long
 * @property {number} half
 * @property {number} rise
 * @property {string} look the same for ramps that look the same
 */

/** @typedef {{x0: number, z0: number, x1: number, z1: number}} Box */
/**
 * @typedef {object} Laid an earth or rock ramp as it was laid, so that a part of it can be laid again
 * @property {string} sign the ramp itself, as something to compare
 * @property {ReturnType<typeof lineOf>} line
 * @property {Box} box the cells whose height it may change
 * @property {Box} all the same with those it may paint
 * @property {Uint8Array} hit those of `box` that it did change
 * @property {boolean} shaped whether there are any
 * @property {Box} seen the box around what it changed and painted
 * @property {Trail | null} trail
 */

export const joined = (one, two) => ({ x0: Math.min(one.x0, two.x0), z0: Math.min(one.z0, two.z0), x1: Math.max(one.x1, two.x1), z1: Math.max(one.z1, two.z1) });
const within = (one, two) => ({ x0: Math.max(one.x0, two.x0), z0: Math.max(one.z0, two.z0), x1: Math.min(one.x1, two.x1), z1: Math.min(one.z1, two.z1) });
const isEmpty = ({ x0, z0, x1, z1 }) => x1 <= x0 || z1 <= z0;
const holds = (box, other) => isEmpty(other) || (other.x0 >= box.x0 && other.z0 >= box.z0 && other.x1 <= box.x1 && other.z1 <= box.z1);
export const NOTHING = { x0: Infinity, z0: Infinity, x1: -Infinity, z1: -Infinity };

/** The cells that a ramp may change: `box` their height, `all` also their paint. */
function boxesOf(a, ramp, { x, z, ux, uz, long }) {
  const half = ramp.width / 2;
  const [ex, ez] = [x + ux * long, z + uz * long];
  const around = (reach) => within(a, {
    x0: Math.floor(Math.min(x, ex) - reach), z0: Math.floor(Math.min(z, ez) - reach), x1: Math.ceil(Math.max(x, ex) + reach), z1: Math.ceil(Math.max(z, ez) + reach),
  });
  // Banks reach as far as the highest or lowest ground beside it needs.
  const box = around(ramp.kind === "earth" ? half + 12 : half + 1);
  return { box, all: ramp.ground ? joined(box, around(paintReach(ramp))) : box };
}

/**
 * Lays earth and rock ramps into a surface's ground, and their paint over its paint.
 *
 * What a ramp makes of a cell depends only on that cell and on how high the ramp's two ends are. So while the ground is raised somewhere, the ramps are laid
 * anew only in the cells that changed; one whose end came up or down is laid anew all over.
 * @param {import("./surface.js").Surface} surface
 * @param {null | {surface: import("./surface.js").Surface, box: Box}} [before] the same map's surface from before, and where the map itself changed since then
 */
export function applyRamps(surface, ramps, before = null) {
  const a = surface.area;
  const whole = { x0: a.x0, z0: a.z0, x1: a.x1, z1: a.z1 };
  const all = ramps.filter((ramp) => ramp.kind !== "stone" && Math.hypot(ramp.to[0] - ramp.from[0], ramp.to[1] - ramp.from[1]) >= 0.5);
  const painted = all.filter((ramp) => ramp.ground);
  if (painted.length) surface.grounds = [...surface.grounds];
  for (const { ground } of painted) if (!surface.grounds.includes(ground)) surface.grounds.push(ground);
  const signs = all.map((ramp) => JSON.stringify(ramp));
  let laid = [];
  if (all.length) {
    const old = before?.surface;
    const alike = old?.laid?.length && old.grounds.join() === surface.grounds.join() && (old.paint !== old.basePaint) === (painted.length > 0);
    const known = alike ? old.laid : null;
    let redo = known ? before.box : whole;
    const had = new Map();
    if (known) {
      // Ramps that are new, gone or changed: there the ground is worked out from the bottom up. The others have to follow each other as they did.
      const same = known.filter((one) => signs.includes(one.sign));
      let k = 0;
      signs.forEach((sign, n) => {
        if (same[k]?.sign === sign) had.set(n, same[k++]);
      });
      for (const one of known) if (![...had.values()].includes(one)) redo = joined(redo, one.all);
    }
    // An end that came up or down makes more to do, which may lie under the end of the next one.
    for (let more = redo; more; ) {
      redo = joined(redo, more);
      [laid, more] = layAll(surface, all, signs, had, known ? before.surface : null, within(redo, whole));
    }
  }
  let n = 0;
  for (const ramp of ramps) {
    if (ramp.kind === "stone") {
      surface.infos.set(ramp.id, {}); // `surface.js` says more about it
      continue;
    }
    if (all[n] !== ramp) continue;
    const { line: { x, z, ux, uz, long, y0, y1 }, seen, trail } = laid[n++];
    const rise = y1 - y0;
    const stretch = { rise, long, steep: Math.abs(rise) / long / (1 - easeOf(long)), x: x + (ux * long) / 2, z: z + (uz * long) / 2 };
    surface.infos.set(ramp.id, { stretches: [stretch], feet: {}, low: y0, high: y1 });
    if (trail) surface.trails.push(trail);
    surface.boxes.set(ramp.id, seen);
  }
  surface.laid = laid;
  const soft = laid.filter(({ shaped }, i) => shaped && all[i].kind === "earth").map(({ seen }) => seen);
  if (!soft.length) return;
  // The ground before that is kept, for the next time.
  surface.ground = surface.heights = surface.raw.slice();
  settleCliffs(surface, soft);
}

/**
 * Lays ramps one after the other, only in the cells of `redo`; the others stay as they were in `before`.
 * @param {Map<number, Laid>} had those of them that lay there before, by their number
 * @returns {[Laid[], null] | [null, Box]} what was laid, or what else has to be laid anew
 */
function layAll(surface, ramps, signs, had, before, redo) {
  const { area: a, base, basePaint } = surface;
  const rows = (to, from, per, fine) => {
    for (let z = (redo.z0 - a.z0) * fine; z < (redo.z1 - a.z0) * fine; z++) {
      const [first, last] = [(z * a.w + redo.x0 - a.x0) * per, (z * a.w + redo.x1 - a.x0) * per];
      if (from) to.set(from.subarray(first, last), first);
      else to.fill(0, first, last);
    }
    return to;
  };
  const h = before ? rows(before.raw.slice(), base, 4, 1) : base.slice();
  surface.raw = surface.ground = surface.heights = h;
  if (ramps.some((ramp) => ramp.ground)) surface.paint = before ? rows(before.paint.slice(), basePaint, SUB, SUB) : basePaint.slice();
  surface.rocky = !ramps.some((ramp) => ramp.kind === "rock") ? null : before?.rocky ? rows(before.rocky.slice(), null, 1, 1) : new Uint8Array(a.w * a.d);
  const isIn = (x, z) => {
    const [cx, cz] = [Math.floor(clamp(x, a.x0, a.x1 - 1e-4)), Math.floor(clamp(z, a.z0, a.z1 - 1e-4))];
    return cx >= redo.x0 && cx < redo.x1 && cz >= redo.z0 && cz < redo.z1;
  };
  const out = [];
  for (const [n, ramp] of ramps.entries()) {
    const was = had.get(n);
    // Outside `redo` later ramps lie on the ground already. But there it is as high as it was, too.
    const line = lineOf(surface, ramp, (end, x, z) => (was && !isIn(x, z) ? was.line[end] : round(groundOf(surface, x, z))));
    const boxes = was ?? boxesOf(a, ramp, line);
    if ((!was || was.line.y0 !== line.y0 || was.line.y1 !== line.y1) && !holds(redo, boxes.all)) return [null, boxes.all];
    const part = within(redo, boxes.all);
    out.push(was && isEmpty(part) ? was : layRamp(surface, ramp, signs[n], line, boxes, was, redo));
  }
  return [out, null];
}

/** Lays one ramp in the cells of `redo`. @returns {Laid} */
function layRamp(surface, ramp, sign, line, { box, all }, was, redo) {
  const { area: a, ground: h, rocky } = surface;
  const { x: ox, z: oz, ux, uz, long, y0, y1 } = line;
  const rise = y1 - y0;
  const ease = easeOf(long);
  const profile = (t) => y0 + rise * easedClimb(t / long, ease);
  const half = ramp.width / 2;
  const earth = ramp.kind === "earth";
  const hollow = ramp.ground && ramp.width >= 2 && long > 2 ? HOLLOW : 0;
  const wide = Math.max(0, box.x1 - box.x0);
  const hit = was ? was.hit.slice() : new Uint8Array(wide * Math.max(0, box.z1 - box.z0));
  const part = within(redo, box);
  for (let z = part.z0; z < part.z1; z++) {
    for (let x = part.x0; x < part.x1; x++) {
      const i = ((z - a.z0) * a.w + x - a.x0) * 4;
      const at = (z - box.z0) * wide + x - box.x0;
      hit[at] = 0;
      if (!earth) {
        const t = (x + 0.5 - ox) * ux + (z + 0.5 - oz) * uz;
        if (t < 0 || t > long || Math.abs((x + 0.5 - ox) * -uz + (z + 0.5 - oz) * ux) > half) continue;
        rocky[i / 4] = 1;
      }
      for (let k = 0; k < 4; k++) {
        const [px, pz] = [x + (k & 1) - ox, z + (k >> 1) - oz];
        const t = px * ux + pz * uz;
        const across = Math.abs(px * -uz + pz * ux);
        let next = profile(t);
        if (hollow && across < half) next -= hollow * smooth(1.4 * (1 - across / half)) * smooth(Math.min(t, long - t) / 1.5);
        if (earth) {
          const aside = Math.max(0, across - half);
          const beyond = Math.max(0, -t, t - long);
          const free = BANK * Math.hypot(aside, beyond);
          next = clamp(h[i + k], next - free, next + free);
        }
        next = Math.fround(round(next));
        if (h[i + k] !== next) [h[i + k], hit[at]] = [next, 1];
      }
    }
  }
  const seen = { ...NOTHING };
  hit.forEach((yes, i) => {
    if (!yes) return;
    const [x, z] = [box.x0 + (i % wide), box.z0 + Math.floor(i / wide)];
    seen.x0 = Math.min(seen.x0, x);
    seen.z0 = Math.min(seen.z0, z);
    seen.x1 = Math.max(seen.x1, x + 1);
    seen.z1 = Math.max(seen.z1, z + 1);
  });
  const shaped = seen.x1 > seen.x0;
  let trail = null;
  if (ramp.ground) {
    paintRamp(surface, ramp, line, seen, redo);
    trail = { id: ramp.id, kind: ramp.kind, x: ox, z: oz, ux, uz, long, half, rise, ground: ramp.ground };
    // One of rock is as wide as the cells it covers, wherever in them its line runs.
    const side = Math.abs(ux) < 1e-6 ? "x" : Math.abs(uz) < 1e-6 ? "z" : null;
    if (!earth && side) {
      const [first, last] = [Math.ceil(trail[side] - half - 0.5), Math.floor(trail[side] + half - 0.5)];
      if (last >= first) [trail[side], trail.half] = [(first + last + 1) / 2, (last + 1 - first) / 2];
    }
    trail = { ...trail, look: JSON.stringify(trail) };
  }
  return { sign, line, box, all, hit, shaped, seen, trail };
}

/** The four corners that meet at a grid point: how far their cell is from it, and which of its corners it is. */
const MEET = [[-1, -1, 3], [0, -1, 2], [-1, 0, 1], [0, 0, 0]];
/** The four edges that leave a grid point: where they lead, and the two corners on either side of them there and here. */
const LEAVE = [[1, 0, 1, 3], [-1, 0, 0, 2], [0, 1, 2, 3], [0, -1, 0, 1]];

/**
 * Tidies what earth ramps leave of the cliffs they run through. Right beside a ramp the cliff is only a small step: that becomes ground
 * without a step. And of a cliff between two ramps, or a ramp and a slope, may be left so little that it would stand in the grass
 * like a stray lump: that becomes a slope too.
 * @param {{x0: number, z0: number, x1: number, z1: number}[]} boxes the cells that ramps changed
 */
function settleCliffs(surface, boxes) {
  const { area: a, base, ground: h, rocky } = surface;
  /** Where the corners at a grid point are in `h`; none beyond the map. */
  const corners = (px, pz) => {
    const out = [];
    for (const [i, j, k] of MEET) {
      const [x, z] = [px + i, pz + j];
      out.push(x < a.x0 || z < a.z0 || x >= a.x1 || z >= a.z1 ? -1 : ((z - a.z0) * a.w + x - a.x0) * 4 + k);
    }
    return out;
  };
  const points = new Map();
  const key = (px, pz) => (pz - a.z0) * (a.w + 1) + px - a.x0;
  const look = (px, pz) => {
    const at = key(px, pz);
    let point = points.get(at);
    if (point) return point;
    const all = corners(px, pz);
    const list = all.filter((i) => i >= 0);
    let [lo, hi, changed, rock] = [Infinity, -Infinity, false, false];
    for (const i of list) {
      lo = Math.min(lo, h[i]);
      hi = Math.max(hi, h[i]);
      if (h[i] !== base[i]) changed = true;
      if (rocky?.[i >> 2]) rock = true;
    }
    point = { px, pz, all, list, lo, hi, gap: hi - lo, changed, rock, seen: false };
    points.set(at, point);
    return point;
  };
  const join = (point, y) => {
    const v = Math.fround(round(y));
    for (const i of point.list) h[i] = v;
    [point.lo, point.hi, point.gap] = [v, v, 0];
  };
  const touched = [];
  for (const { x0, z0, x1, z1 } of boxes) {
    for (let pz = z0; pz <= z1; pz++) {
      for (let px = x0; px <= x1; px++) {
        const point = look(px, pz);
        if (!point.changed || point.rock || point.gap < 0.005 || point.listed) continue;
        point.listed = true;
        if (point.gap >= CLIFF) touched.push(point);
        else {
          // The side that the ramp left alone stays as it is.
          const kept = point.list.filter((i) => h[i] === base[i]).map((i) => h[i]);
          join(point, kept.length && Math.max(...kept) - Math.min(...kept) < 0.005 ? kept[0] : (point.lo + point.hi) / 2);
        }
      }
    }
  }
  // Which way the cliff goes on from a point, and how much of that is rock.
  const next = (point) => {
    const out = [];
    LEAVE.forEach(([dx, dz, one, two]) => {
      if (point.all[one] < 0 || point.all[two] < 0) return;
      const other = look(point.px + dx, point.pz + dz);
      // Seen from there the same two cells are the ones behind.
      const [far1, far2] = dx ? [other.all[one - dx], other.all[two - dx]] : [other.all[one - 2 * dz], other.all[two - 2 * dz]];
      const [here, there] = [Math.abs(h[point.all[one]] - h[point.all[two]]), Math.abs(h[far1] - h[far2])];
      const most = Math.max(here, there);
      if (most < CLIFF) return;
      const least = Math.min(here, there);
      out.push({ other, long: least >= CLIFF ? 1 : (most - CLIFF) / (most - least) });
    });
    return out;
  };
  for (const start of touched) {
    if (start.seen || start.gap < CLIFF) continue;
    const found = [start];
    start.seen = true;
    let [long, small] = [0, true];
    for (let n = 0; n < found.length && small; n++) {
      if (found[n].gap > SCRAP_HIGH || found[n].rock) small = false;
      for (const { other, long: rock } of next(found[n])) {
        long += found.includes(other) && other !== found[n] && found.indexOf(other) < n ? 0 : rock;
        if (!found.includes(other)) {
          if (other.gap >= CLIFF) {
            other.seen = true;
            found.push(other);
          }
        }
      }
      if (long > SCRAP) small = false;
    }
    if (!small) continue;
    for (const point of found) join(point, (point.lo + point.hi) / 2);
    for (const point of found) {
      for (const [dx, dz] of LEAVE) {
        const [px, pz] = [point.px + dx, point.pz + dz];
        if (px <= a.x0 || pz <= a.z0 || px >= a.x1 || pz >= a.z1) continue;
        const beside = look(px, pz);
        if (beside.gap < 0.005 && !beside.rock && !found.includes(beside)) join(beside, clamp(beside.lo, point.lo - SCRAP_STEEP, point.lo + SCRAP_STEEP));
      }
    }
  }
}

const paintHalf = (width) => Math.max(0.5, width / 2 - 0.2);
const paintReach = ({ width }) => Math.max(paintHalf(width) + 0.7, RUN * 1.4) + 1;

/** Paints a ramp in the cells of `redo`: its sides wander a little, and at both ends it runs out into the grass in a ragged tongue with a few crumbs before it. */
function paintRamp(surface, ramp, { x: ox, z: oz, ux, uz, long, y0, y1 }, seen, redo) {
  const { ground, width, kind } = ramp;
  const a = surface.area;
  const { map, ground: h } = surface;
  const noise = wander(map.seed + 3);
  const rock = kind === "rock";
  const value = surface.grounds.indexOf(ground);
  const half = paintHalf(width);
  const [ex, ez] = [ox + ux * long, oz + uz * long];
  const reach = paintReach(ramp);
  const [x0, x1] = [Math.max(a.x0, Math.floor(Math.min(ox, ex) - reach)), Math.min(a.x1, Math.ceil(Math.max(ox, ex) + reach))];
  const [z0, z1] = [Math.max(a.z0, Math.floor(Math.min(oz, ez) - reach)), Math.min(a.z1, Math.ceil(Math.max(oz, ez) + reach))];
  const part = within(redo, { x0, z0, x1, z1 });
  for (let j = (part.z0 - a.z0) * SUB; j < (part.z1 - a.z0) * SUB; j++) {
    for (let i = (part.x0 - a.x0) * SUB; i < (part.x1 - a.x0) * SUB; i++) {
      const [px, pz] = [a.x0 + (i + 0.5) / SUB - ox, a.z0 + (j + 0.5) / SUB - oz];
      const t = px * ux + pz * uz;
      const across = Math.abs(px * -uz + pz * ux);
      const beyond = Math.max(0, -t, t - long);
      const at = j * a.w * SUB + i;
      if (beyond > 0) {
        if (across > half + 0.3 || beyond > RUN * 1.8 || !SOFT.has(surface.grounds[surface.paint[at]])) continue;
        const [wx, wz] = [px + ox, pz + oz];
        // Narrower and narrower, here a little further and there less far.
        const run = RUN * (1 + 0.45 * noise(wx * 1.7 + 11, wz * 1.7 + 50));
        const inside = 1 - (across / half) ** 2 - (beyond / run) ** 2;
        const crumbs = beyond < run + 0.8 && hash(Math.floor(wx * SUB), Math.floor(wz * SUB), map.seed + 7) % 100 < 9;
        if (inside < 0.1 && !(crumbs && across < half * 0.8)) continue;
      } else if (rock) {
        // Up to the rock at both sides. What wanders over the edge lies under the foot of the rock, where the ground is lower.
        const cell = Math.floor(j / SUB) * a.w + Math.floor(i / SUB);
        if (!surface.rocky[cell]) {
          if (across > width / 2 + 0.55 || t < 0.3) continue;
          const y = (h[cell * 4] + h[cell * 4 + 1] + h[cell * 4 + 2] + h[cell * 4 + 3]) / 4;
          if (y > y0 + ((y1 - y0) * t) / long - 0.15) continue;
        }
      } else if (across > half + 0.14 * noise(px + ox + 90, pz + oz)) continue;
      surface.paint[at] = value;
    }
  }
  seen.x0 = Math.min(seen.x0, x0);
  seen.z0 = Math.min(seen.z0, z0);
  seen.x1 = Math.max(seen.x1, x1);
  seen.z1 = Math.max(seen.z1, z1);
}

/** A stone ramp as the raised path it is: level for half a cell at both ends, climbing between. */
export function asRaised(surface, ramp) {
  const line = lineOf(surface, ramp);
  const [y0, y1] = line ? [line.y0, line.y1] : [0, 0];
  return tidyRaised({
    ...ramp, points: [[...ramp.from, y0], [...ramp.to, y1]], steep: ramp.climb === "stairs" ? STEEP.stairs : null, start: { kind: "join" }, end: { kind: "join" },
  });
}

/**
 * Adds a ramp.
 * @param {Partial<Ramp> & {from: [number, number], to: [number, number]}} fields
 * @returns {{ramp: Ramp, dirty: Dirty}}
 */
export function addRamp(map, fields) {
  const ramp = tidyRamp({ ...fields, id: freshId(map.ramps, "ramp") });
  return { ramp, dirty: changeCovered(map, ramp.id, () => map.ramps.push(ramp)) };
}

/** Changes any of a ramp's fields, its kind too. @returns {Dirty | null} */
export function updateRamp(map, id, fields) {
  const at = map.ramps.findIndex((r) => r.id === id);
  if (at < 0) return null;
  const old = map.ramps[at];
  const next = tidyRamp({ ...old, ...fields, id });
  if (JSON.stringify(old) === JSON.stringify(next)) return null;
  return changeCovered(map, id, () => (map.ramps[at] = next));
}

/** @returns {Dirty | null} */
export function removeRamp(map, id) {
  if (!map.ramps.some((r) => r.id === id)) return null;
  return changeCovered(map, id, () => (map.ramps = map.ramps.filter((r) => r.id !== id)));
}

/** How steep a ramp is where it is steepest, per cell, and its heights: `{steep, low, high, long}`. */
export function rampInfo(map, id) {
  const info = surfaceOf(map).infos.get(id);
  const [stretch] = info?.stretches ?? [];
  return stretch ? { steep: stretch.steep, long: stretch.long, low: Math.min(info.low, info.high), high: Math.max(info.low, info.high) } : null;
}
