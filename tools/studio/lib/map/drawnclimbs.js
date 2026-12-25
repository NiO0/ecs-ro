/**
 * Stairs and ramps that drawn paths make by themselves, wherever the ground steps up or down under them: stone stairs for paved paths, an earth ramp for the
 * others. They're ramps like those of `ramps.js`, but the map doesn't keep them: `surface.js` lays them into the ground beside the map's own ones.
 *
 *     const climbs = climbsOf(map);
 *     climbs                          // [{id: "path1 step1", by: "path1", kind: "earth", from, to, width, ground, ...}]
 *     climbs.spans.get("path1")       // [{from, to, a, b}]: between these lengths of the path it leads straight from `a` to `b`
 *     climbs.missed                   // [{by, x, z, rise}]: steps there was no room for
 *     layOf(map, road).places()       // where a path really leads: along its course, but straight over its ramps
 *
 * They're worked out from the ground without paths (`bareSurfaceOf`), so nothing here depends on itself.
 *
 * While somebody raises the ground, only the paths that have looked at the cells that changed are worked out anew: each remembers how far it has looked.
 */

import { changes } from "./dirty.js";
import { courseFor } from "./drawncourse.js";
import { PAVED, bridgesOf, depthsOf, isOver } from "./drawnwater.js";
import { theKit } from "./kit.js";
import { snapRaised } from "./raised.js";
import { tidyRamp } from "./ramps.js";
import { clamp } from "./shapes.js";
import { bareSurfaceOf, changedCells, meet } from "./surface.js";

/** @typedef {{from: number, to: number, a: [number, number], b: [number, number]}} Span */
/** @typedef {{sign: string, places: (step?: number) => {x: number, z: number, s: number}[]}} Lay `sign`: the same for paths that lead the same way */

/** The ground is looked at so often along a path. */
const EVERY = 0.25;
/** What it may rise or sink in between before that is a step: people walk over less (`map.max_step`). */
const STEP = 0.45;
/** So long is a ramp for each unit of height; if there's no room for that it also goes into the hill, until it's as long as `FAIR`. */
const EASY = 2.8;
const FAIR = 2.2;
/** At the very least a ramp is so long that it's no steeper than this part of what one can walk. */
const WALKABLE = 0.75;
/**
 * Ramps begin and end on a grid as fine as this. Pulling one end of a path moves all of it by a hair, and wherever a ramp moves the ground, its rock and what
 * grows there have to be built anew.
 */
const FINE = 0.25;
const onGrid = ({ x, z }) => [x, z].map((v) => Math.round(v / FINE) * FINE + 0);
/** How far behind the edge a ramp ends. */
const BEHIND = 0.5;
/** A path that goes up and down again within so many cells runs along the edge. */
const RAGGED = 1.5;
/** Two steps up in a row are one if there's no more room between them than the second one needs, and this. */
const LEDGE = 1;
/** How much stairs rise per cell, and what they may if there's little room. */
const STAIRS = [0.5, 0.67, 1];
/** Stairs lie along the grid or at 45 degrees. A paved path that leads up at another angle has a ramp, unless it's off by less than this. */
const SQUARE = Math.tan((13 * Math.PI) / 180);
/** The path swings over to the end of its stairs within so many cells. */
const SWING = 3;
/** What the walls beside stairs are made of. */
const WALLS = { cobble: "rubble_stone", paving: "castle_stone" };

const noSpans = new Map();
const none = Object.assign([], { spans: noSpans, missed: [], sign: "[]" });
const known = new WeakMap();

/**
 * The stairs and ramps that a map's drawn paths need. It stays the same list as long as nothing about it changes.
 * @returns {import("./ramps.js").Ramp[] & {spans: Map<string, Span[]>, missed: {by: string, x: number, z: number, rise: number}[], sign: string}} `sign`: what
 *   the ramps are, as something to compare
 */
export function climbsOf(map) {
  const had = known.get(map);
  if (!map.terrain || !map.roads?.length) {
    if (had?.list.length) changes.high++;
    known.delete(map);
    return none;
  }
  if (had && had.any === changes.any && had.roads === map.roads && had.heights === map.heights) return had.list;
  const { list, seen } = workOut(map, had?.seen);
  // Mostly only the path beside them is another one, while somebody draws on: then they stay what they are, and so does the ground they make.
  const ramps = JSON.stringify(list);
  if (had?.ramps === ramps) list.splice(0, list.length, ...had.list);
  // What stands beside them stands on other ground now.
  else if (had?.list.length || list.length) changes.high++;
  list.sign = ramps;
  const sign = JSON.stringify([ramps, [...list.spans], list.missed]);
  const same = had?.sign === sign;
  known.set(map, { any: changes.any, roads: map.roads, heights: map.heights, seen, ramps, sign, list: same ? had.list : list });
  return same ? had.list : list;
}

/** @typedef {{x0: number, z0: number, x1: number, z1: number}} Box */
/**
 * @typedef {object} Made what one path needs, and what that depends on
 * @property {import("./drawn.js").Road} road
 * @property {Box} box how far around it has looked at the ground, the water and what others lead over it
 * @property {import("./ramps.js").Ramp[]} ramps
 * @property {Span[]} spans
 * @property {{by: string, x: number, z: number, rise: number}[]} missed
 */

const around = ({ from, to, width }) => {
  const reach = width / 2 + 1;
  return { x0: Math.min(from[0], to[0]) - reach, z0: Math.min(from[1], to[1]) - reach, x1: Math.max(from[0], to[0]) + reach, z1: Math.max(from[1], to[1]) + reach };
};

/**
 * What all paths look at, as it is now. The layers are copies: brushes change those of the map in place.
 * @returns the same with `moved`: the boxes in which it isn't what it was before; `null` if that can be anywhere
 */
function lookAt(map, surface, kit, bridges, before) {
  const { area: a, ground, owner } = surface;
  const water = JSON.stringify([a, map.max_slope, map.water]);
  // Pieces are changed in place too, so what counts of them is written down.
  const over = JSON.stringify(bridges.map(({ piece, x, z, yaw, scale }) => [piece, x, z, yaw, scale, kit.piece(piece)?.cells]));
  const now = { owner, water, over };
  const near = before && before.water === water && before.over === over && before.owner === owner;
  const moved = near ? [changedCells(a, before.ground, ground, 4), changedCells(a, before.wet, map.wet, 1)].filter((box) => box.x1 > box.x0) : null;
  if (moved && !moved.length) return { ...now, ground: before.ground, wet: before.wet, moved };
  return { ...now, ground: ground.slice(), wet: map.wet.slice(), moved };
}

/** @param {{made: Made[]} & ReturnType<typeof lookAt>} [before] what was seen and made the last time */
function workOut(map, before) {
  const out = Object.assign([], { spans: new Map(), missed: [] });
  const surface = bareSurfaceOf(map);
  const { x0, z0, x1, z1 } = surface.area;
  const kit = theKit();
  const bridges = kit ? [...bridgesOf(map, kit), ...map.pieces.filter((p) => kit.piece(p.piece)?.floor)] : [];
  const deep = depthsOf(map, surface);
  const seen = lookAt(map, surface, kit, bridges, before);
  let box = null;
  const look = (x, z) => {
    if (x < box.x0) box.x0 = x;
    if (x > box.x1) box.x1 = x;
    if (z < box.z0) box.z0 = z;
    if (z > box.z1) box.z1 = z;
  };
  const land = {
    map,
    /** The height of the ground, `null` beyond the map. */
    ground: (x, z) => {
      look(x, z);
      return x < x0 || z < z0 || x >= x1 || z >= z1 ? null : surface.ownHeight(x, z);
    },
    wet: (x, z) => {
      look(x, z);
      return deep !== null && deep(x, z) > 0;
    },
    /** Whether somebody or something else leads over a step there: a bridge, stairs that are a piece, a raised path, the ramp of another path. */
    taken: (x, z) => {
      look(x, z);
      return bridges.some((piece) => isOver(kit, piece, x, z, 0.2)) || surface.regionAt(x, z) !== null || out.some((ramp) => ramp.by !== land.by && isOn(ramp, x, z));
    },
    by: null,
  };
  /** @returns {Made} */
  const make = (road) => {
    box = { x0: Infinity, z0: Infinity, x1: -Infinity, z1: -Infinity };
    const made = { road, box, ramps: [], spans: [], missed: [] };
    const course = courseFor(road);
    if (course.empty) return made;
    land.by = road.id;
    for (const step of stepsOf(course, road.width / 2, land)) {
      const one = (PAVED.has(road.ground) && stairsFor(road, course, step, land)) || rampFor(road, course, step, land);
      if (!one) {
        const { x, z } = course.at(step.top);
        made.missed.push({ by: road.id, x, z, rise: step.rise });
        continue;
      }
      made.ramps.push({ ...tidyRamp({ ...one.ramp, id: `${road.id} step${made.ramps.length + 1}` }), by: road.id });
      made.spans.push(one.span);
    }
    made.spans.sort((a, b) => a.from - b.from);
    return made;
  };
  const { moved } = seen;
  const had = moved && before.made;
  seen.made = map.roads.map((road, i) => {
    const old = had?.[i];
    const stays = old?.road === road && !moved.some((one) => meet(old.box, one, 1));
    const made = stays ? old : make(road);
    // A path goes around the ramps of those before it in the list, so where those are others something moved as well.
    if (old && !stays && JSON.stringify(old.ramps) !== JSON.stringify(made.ramps)) moved.push(...[...old.ramps, ...made.ramps].map(around));
    out.push(...made.ramps);
    out.missed.push(...made.missed);
    if (made.spans.length) out.spans.set(road.id, made.spans);
    return made;
  });
  return { list: out, seen };
}

/** Whether a place lies on a ramp. */
function isOn({ from, to, width }, x, z) {
  const [dx, dz] = [to[0] - from[0], to[1] - from[1]];
  const long = Math.hypot(dx, dz) || 1;
  const t = ((x - from[0]) * dx + (z - from[1]) * dz) / long;
  return t > -0.5 && t < long + 0.5 && Math.abs((x - from[0]) * dz - (z - from[1]) * dx) / long < width / 2;
}

// ---------------------------------------------------------------- where the ground steps up

/**
 * @typedef {object} Step
 * @property {number} foot where it begins, as a length along the path
 * @property {number} top where it ends; with the foot before it, the path leads up
 * @property {1 | -1} way 1: up, going along the path
 * @property {number} rise
 * @property {number} low how much of the path before the foot is free for a ramp
 * @property {number} high how much of it behind the top
 */

/** The steps a path meets, in its order. @param {number} half half the path's width @returns {Step[]} */
function stepsOf(course, half, land) {
  const { long, closed } = course;
  const places = course.places();
  const n = places.length - 1;
  const heights = places.map(({ x, z }) => land.ground(x, z));
  const height = (s) => {
    const { x, z } = course.at(s);
    return land.ground(x, z);
  };
  /** How the ground goes on behind a place: 1 up, -1 down, 0 so that one can walk. */
  const wayAt = (i) => {
    const [a, b] = [heights[i], heights[i + 1]];
    if (a === null || b === null) return 0;
    if (Math.abs(b - a) > STEP) return Math.sign(b - a);
    // A slope that nobody can walk.
    const [p, q] = [Math.max(0, i - 1), Math.min(n, i + 2)];
    if (heights[p] === null || heights[q] === null) return 0;
    const steep = Math.abs(heights[q] - heights[p]) > land.map.max_slope * (places[q].s - places[p].s);
    return steep && Math.abs(b - a) > STEP / 3 && Math.sign(b - a) === Math.sign(heights[q] - heights[p]) ? Math.sign(b - a) : 0;
  };
  let steps = [];
  for (let i = 0; i < n; i++) {
    const way = wayAt(i);
    if (!way) continue;
    const last = steps.at(-1);
    if (last && last.way === way && places[i].s - last.s1 < EVERY * 1.5) {
      [last.s1, last.many] = [places[i + 1].s, true];
      continue;
    }
    steps.push({ s0: places[i].s, s1: places[i + 1].s, way, many: false });
  }
  for (const step of steps) {
    if (step.many) continue;
    // Right where the edge is, so that nothing jerks while the path is pulled.
    for (let k = 0; k < 12; k++) {
      const mid = (step.s0 + step.s1) / 2;
      const [a, m, b] = [step.s0, mid, step.s1].map(height);
      if (m === null) break;
      if (Math.abs(m - a) > Math.abs(b - m)) step.s1 = mid;
      else step.s0 = mid;
    }
    step.s0 = step.s1 = (step.s0 + step.s1) / 2;
  }
  for (const step of steps) {
    const [a, b] = [height(step.s0 - 0.05), height(step.s1 + 0.05)];
    step.rise = a === null || b === null ? 0 : Math.abs(b - a);
  }
  // Something else leads over it, or it lies at a shore.
  steps = steps.filter(({ s0, s1, way, rise }) => {
    if (rise <= STEP) return false;
    const [before, middle, behind] = [s0 - 0.3, (s0 + s1) / 2, s1 + 0.3].map((s) => course.at(s));
    if ([before, middle, behind].some(({ x, z }) => land.taken(x, z))) return false;
    const foot = way > 0 ? before : behind;
    return !land.wet(foot.x, foot.z);
  });
  // Up and down again at once is only the ragged edge of a cliff it runs along.
  for (let i = 1; i < steps.length; i++) {
    if (steps[i].way === steps[i - 1].way || steps[i].s0 - steps[i - 1].s1 >= RAGGED) continue;
    steps.splice(i - 1, 2);
    i = Math.max(0, i - 2);
  }
  // Nor does it lead up where only a part of its width does.
  steps = steps.filter(({ s0, s1, way }, i, all) => {
    const middle = (height(s0 - 0.05) + height(s1 + 0.05)) / 2;
    const gaps = [i && all[i - 1].way !== way ? s0 - all[i - 1].s1 : Infinity, i + 1 < all.length && all[i + 1].way !== way ? all[i + 1].s0 - s1 : Infinity];
    const [before, behind] = gaps.map((gap) => Math.min(gap / 2, 1 + half * 2));
    return [[s0 - before, -way], [s1 + behind, way]].every(([s, up]) => {
      const p = course.at(s);
      return [-0.7, 0.7].every((side) => {
        const y = land.ground(p.x - p.dz * half * side, p.z + p.dx * half * side);
        return y === null || (y - middle) * up > 0;
      });
    });
  });
  const least = (rise) => rise / (WALKABLE * land.map.max_slope);
  for (let i = 1; i < steps.length; i++) {
    const [one, two] = [steps[i - 1], steps[i]];
    // The one that is higher up has its ramp on the ledge between them.
    if (one.way !== two.way || two.s0 - one.s1 > least(one.way > 0 ? two.rise : one.rise) + LEDGE) continue;
    const [a, b] = [height(one.s0 - 0.05), height(two.s1 + 0.05)];
    steps.splice(i-- - 1, 2, { s0: one.s0, s1: two.s1, way: one.way, rise: Math.abs(b - a) });
  }
  return steps.map((step, i) => {
    const { s0, s1, way, rise } = step;
    /** How far the path is free from here on, going `dir`: to its end, the next step, a bridge or the water. */
    const free = (from, dir) => {
      const other = steps[i + dir] ?? (closed && steps.length > 1 ? steps.at(dir > 0 ? 0 : -1) : null);
      let far = closed ? long / 2 : dir > 0 ? long - from : from;
      if (other) {
        let gap = dir > 0 ? other.s0 - from : from - other.s1;
        if (gap < 0) gap += long;
        // It has the ground between them for itself only if the other one has its ramp on its other side.
        const [mine, its] = [dir === way ? BEHIND : rise * EASY, other.way === dir ? other.rise * EASY : BEHIND];
        far = Math.min(far, mine + its < gap ? gap - its : (gap * mine) / (mine + its));
      }
      let t = 0;
      while (t < Math.min(far, rise * EASY + 2)) {
        const { x, z } = course.at(from + dir * (t + EVERY));
        if (land.ground(x, z) === null || land.wet(x, z) || land.taken(x, z)) return t;
        t += EVERY;
      }
      return Math.max(0, far);
    };
    const [foot, top] = way > 0 ? [s0, s1] : [s1, s0];
    return { foot, top, way, rise, low: free(foot, -way), high: free(top, way) };
  });
}

// ---------------------------------------------------------------- what it needs there

/** The place on a path so far off from another one as the crow flies, looking along the path from `s` on; the farthest there is within `room` if none is. */
function offBy(course, s, dir, room, { x, z }, far) {
  const away = (t) => {
    const p = course.at(s + dir * t);
    return Math.hypot(p.x - x, p.z - z);
  };
  let [best, most] = [0, away(0)];
  if (most >= far) return 0;
  for (let t = Math.min(EVERY, room); t <= room; t = t < room ? Math.min(room, t + EVERY) : Infinity) {
    const now = away(t);
    if (now >= far) {
      let [lo, hi] = [Math.max(0, t - EVERY), t];
      for (let k = 0; k < 14; k++) {
        const mid = (lo + hi) / 2;
        if (away(mid) >= far) hi = mid;
        else lo = mid;
      }
      return hi;
    }
    if (now > most) [best, most] = [t, now];
  }
  return best;
}

/** An earth ramp from the path in front of a step to the path behind its edge. @returns {null | {ramp: object, span: Span}} `null`: there's no room for one */
function rampFor(road, course, { foot, top, way, rise, low, high }, land) {
  const least = rise / (WALKABLE * land.map.max_slope);
  let back = BEHIND;
  for (let tries = 0; tries < 4; tries++) {
    const to = course.at(top + way * back);
    const t = offBy(course, foot, -way, low, to, Math.max(EASY * rise, 1));
    const from = course.at(foot - way * t);
    const long = Math.hypot(to.x - from.x, to.z - from.z);
    // Too little room in front of it: then it begins as a hollow way farther up.
    if (long < FAIR * rise - 1e-3 && back < high - 1e-3) {
      back = Math.min(high, back + Math.max(FAIR * rise - long, 0.1));
      continue;
    }
    if (long < least) return null;
    const [a, b] = [onGrid(from), onGrid(to)];
    const [s, e] = [foot - way * t, top + way * back];
    return { ramp: { kind: "earth", from: a, to: b, width: road.width, ground: road.ground }, span: way > 0 ? { from: s, to: e, a, b } : { from: e, to: s, a: b, b: a } };
  }
  return null;
}

/** Stone stairs, if the path leads up about square to the grid or at 45 degrees and there's room. @returns {null | {ramp: object, span: Span}} */
function stairsFor(road, course, { foot, top, way, rise, low }, land) {
  const width = Math.max(2, Math.ceil(road.width + 0.25));
  const up = course.at(top + way * BEHIND);
  const down = course.at(foot - way * Math.min(low, rise / STAIRS[0] + 1));
  const long = Math.hypot(up.x - down.x, up.z - down.z);
  if (long < 1e-6) return null;
  const turn = Math.round((Math.atan2(up.z - down.z, up.x - down.x) / Math.PI) * 4);
  const [dx, dz] = [Math.round(Math.cos((turn * Math.PI) / 4)), Math.round(Math.sin((turn * Math.PI) / 4))];
  /** From one place where stairs can begin to the next, and how much of that is a cell or half one across. */
  const unit = Math.hypot(dx, dz);
  const [ux, uz] = [dx / unit, dz / unit];
  const aside = (up.x - down.x) * -uz + (up.z - down.z) * ux;
  if (Math.abs(aside) > SQUARE * Math.sqrt(long * long - aside * aside)) return null;
  const fine = unit > 1 ? Math.SQRT1_2 : 1;
  // Of an odd number of cells they're level for half a cell at both ends.
  const cap = width % 2 ? fine / (unit > 1 ? 1 : 2) : 0;

  // The line through the middles or corners of the cells that is nearest to the path, half way up.
  const middle = { x: (up.x + down.x) / 2, z: (up.z + down.z) / 2 };
  let [px, pz, best] = [0, 0, Infinity];
  const [sx, sz] = snapRaised(width, middle.x, middle.z);
  for (const i of [-1, 0, 1]) for (const j of [-1, 0, 1]) {
    const [x, z] = [sx + i, sz + j];
    const off = Math.abs((x - middle.x) * -uz + (z - middle.z) * ux) + 0.01 * Math.hypot(x - middle.x, z - middle.z);
    if (off < best - 1e-6) [px, pz, best] = [x, z, off];
  }
  const at = (t, side = 0) => [px + ux * t - uz * side, pz + uz * t + ux * side];
  const edge = course.at(top);
  const start = (edge.x - px) * ux + (edge.z - pz) * uz;
  const height = land.ground(...at(start + 1.2));
  if (height === null) return null;
  // They come up to where all of them has reached the edge.
  let end = null;
  for (let k = Math.floor((start - cap - 1) / unit); k * unit + cap < start + 3; k++) {
    const t = k * unit + cap + 0.1;
    if (t < start - 0.2) continue;
    if ([-1, -0.5, 0, 0.5, 1].every((o) => {
      const y = land.ground(...at(t, o * (width / 2 - 0.2)));
      return y !== null && Math.abs(y - height) < STEP;
    })) {
      end = k * unit;
      break;
    }
  }
  if (end === null) return null;
  const highest = land.ground(...at(end + cap + 0.15));
  for (const steep of STAIRS) {
    for (let k = 1; k < 60; k++) {
      const begin = end - k * unit;
      const lowest = land.ground(...at(begin - cap - 0.15));
      if (lowest === null) break;
      const need = Math.ceil((highest - lowest) / steep / fine - 1e-6) * fine;
      if (k * unit - 2 * cap < need - 1e-6) continue;
      const [a, b] = [at(begin - cap), at(end + cap)];
      if (start - (begin - cap) > low + 0.5) break;
      const [s, e] = [a, b].map(([x, z]) => course.near(x, z).s);
      return {
        ramp: { kind: "stone", climb: "stairs", from: at(begin), to: at(end), low: lowest, high: highest, width, paving: road.ground, edge: WALLS[road.ground] },
        span: way > 0 ? { from: s, to: e, a, b } : { from: e, to: s, a: b, b: a },
      };
    }
  }
  return null;
}

// ---------------------------------------------------------------- where the path leads then

const lays = new WeakMap();

/** Where a path really leads: along its course, but straight over its stairs and ramps, and it swings over to their ends. @returns {Lay} */
export function layOf(map, road) {
  const spans = climbsOf(map).spans.get(road.id);
  const sign = spans ? JSON.stringify(spans) : "";
  const had = lays.get(road);
  if (had?.sign === sign) return had;
  const course = courseFor(road);
  const lay = { sign, places: (step = EVERY) => (spans ? along(course, spans, step) : course.places(step)) };
  lays.set(road, lay);
  return lay;
}

function along(course, spans, step) {
  const { closed, long } = course;
  // One that goes round may have a ramp where it begins.
  const all = closed ? [-long, 0, long].flatMap((round) => spans.map((one) => ({ ...one, from: one.from + round, to: one.to + round }))) : spans;
  const ends = all.flatMap(({ from, to, a, b }, i) => [[from, a, -1, all[i - 1]?.to], [to, b, 1, all[i + 1]?.from]].map(([s, [x, z], way, next]) => {
    const p = course.at(s);
    return { s, way, dx: x - p.x, dz: z - p.z, far: next === undefined ? SWING : clamp(Math.abs(next - s) / 2, 0.01, SWING) };
  }));
  return course.places(step).map((place) => {
    const { s } = place;
    const span = all.find(({ from, to }) => s >= from && s <= to);
    if (span) {
      const t = (s - span.from) / (span.to - span.from || 1);
      return { ...place, x: span.a[0] + (span.b[0] - span.a[0]) * t, z: span.a[1] + (span.b[1] - span.a[1]) * t };
    }
    let { x, z } = place;
    for (const end of ends) {
      const t = 1 - ((s - end.s) * end.way) / end.far;
      if (t <= 0 || t > 1) continue;
      const part = t * t * (3 - 2 * t);
      [x, z] = [x + end.dx * part, z + end.dz * part];
    }
    return { ...place, x, z };
  });
}
