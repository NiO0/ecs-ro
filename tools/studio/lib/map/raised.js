/**
 * Raised paths: a paved way on masonry, with stairs or a ramp at its ends. Like a pond it stays one thing that can be
 * changed: the map's own ground below is never touched, so whatever happens to the path, the ground is as it was.
 *
 *     const { raised, dirty } = addRaised(map, { points: [[-6, 4], [-6, -4], [2, -4]], height: 1.5, width: 3 });
 *     updateRaised(map, raised.id, { points, rail: "parapet", end: { kind: "ramp" } });
 *     removeRaised(map, raised.id);
 *
 * This file knows what they are and which ground they cover; `surface.js` lays them over the map, `masonry.js` draws
 * them. RAISED.md explains it for whoever builds tools on it.
 *
 * **Where they lie.** Runs go along x, z or at 45 degrees, and their edges on lines of the grid or straight through
 * cells from corner to corner. So a path of an odd width has its points in the middle of cells, one of an even width on
 * the grid's crossings ({@link snapRaised}). Points that aren't in line get a bend between them.
 */

import { dirty, mergeDirty } from "./dirty.js";
import { area, freshId, groundHeight, round } from "./model.js";
import { clamp } from "./shapes.js";
import { surfaceOf } from "./surface.js";

/** @typedef {import("./dirty.js").Dirty} Dirty */
/**
 * @typedef {object} RaisedPoint
 * @property {number} x
 * @property {number} z
 * @property {number} y how high the path is here
 * @property {[number, number]} [pad] a platform around the point: its size in cells, along x and z
 */
/**
 * @typedef {object} RaisedEnd
 * @property {"stairs" | "ramp" | "wall" | "join"} kind `join`: what is there has the same height
 * @property {number | null} [length] how far stairs or a ramp reach, in cells; `null`: as far as they need
 */
/**
 * @typedef {object} Raised
 * @property {string} id
 * @property {string} name
 * @property {RaisedPoint[]} points
 * @property {number} width in cells, whole
 * @property {string} paving one of the kit's grounds
 * @property {string} edge what its walls are made of: one of the built `cliffs` of the kit ({@link BUILT})
 * @property {"none" | "kerb" | "parapet" | "battlements"} rail what stands on the edge
 * @property {"stairs" | "ramp"} climb how it gets from one height to another between its points
 * @property {number | null} steep how much stairs climb per cell; `null`: {@link STEEP}. Ramps between points then take all the room there is
 * @property {RaisedEnd} start
 * @property {RaisedEnd} end
 */

/** The walls a raised path can have. */
export const BUILT = ["castle_stone", "rubble_stone"];
export const RAILS = ["none", "kerb", "parapet", "battlements"];
/**
 * What a cliff painted with `paintRock` is: its rock, and for a built one what stands on its edge. In the map's list of cliffs that is
 * `castle_stone:parapet`.
 * @returns {{rock: string, rail: string, built: boolean}}
 */
export function cliffKind(id = "") {
  const [rock, rail = "none"] = id.split(":");
  const built = BUILT.includes(rock);
  return { rock, rail: built && RAILS.includes(rail) ? rail : "none", built };
}
export const ENDS = ["stairs", "ramp", "wall", "join"];
/** How much stairs and ramps climb per cell, if nothing else is said. */
export const STEEP = { stairs: 0.5, ramp: 0.34 };
const MAX_WIDTH = 24;
const HALF = Math.SQRT1_2;

const FIELDS = {
  name: "", width: 3, paving: "paving", edge: "castle_stone", rail: "none", climb: "stairs", steep: null,
  start: { kind: "stairs", length: null }, end: { kind: "stairs", length: null },
};

/** A raised path with everything it needs, from whatever a file or a tool says. */
export function tidyRaised(raw) {
  const width = clamp(Math.round(raw.width ?? FIELDS.width), 1, MAX_WIDTH);
  const end = (e) => ({ kind: ENDS.includes(e?.kind) ? e.kind : "stairs", length: e?.length > 0 ? Math.max(1, Math.round(e.length)) : null });
  let y = 0;
  const points = (raw.points ?? []).map((p) => {
    const [px, pz, py, pad] = Array.isArray(p) ? p : [p.x, p.z, p.y, p.pad];
    const [x, z] = snapRaised(width, px, pz);
    y = round(py ?? y);
    return { x, z, y, ...(pad ? { pad: pad.map((v) => padSize(width, v)) } : {}) };
  });
  return {
    id: raw.id, name: raw.name ?? "", points, width,
    paving: raw.paving ?? FIELDS.paving, edge: BUILT.includes(raw.edge) ? raw.edge : FIELDS.edge, rail: RAILS.includes(raw.rail) ? raw.rail : "none",
    climb: raw.climb === "ramp" ? "ramp" : "stairs", steep: raw.steep > 0 ? raw.steep : null, start: end(raw.start), end: end(raw.end),
  };
}

/** Where a point of a path belongs: the middle of a cell for odd widths, a crossing of the grid for even ones. */
export const snapRaised = (width, x, z) => (width % 2 ? [Math.floor(x) + 0.5, Math.floor(z) + 0.5] : [Math.round(x) + 0, Math.round(z) + 0]);

/** A platform's side: even or odd as the path is wide, so that it too lies on the grid. */
const padSize = (width, v) => {
  const size = clamp(Math.round(v), 1, 64);
  return (size - width) % 2 ? size + 1 : size;
};

// ---------------------------------------------------------------- the way it takes

const turnBetween = (a, b) => (a && b ? Math.abs(Math.atan2(a[0] * b[1] - a[1] * b[0], a[0] * b[0] + a[1] * b[1])) : 0);

/**
 * The points a path really goes through: its own, and the bends between those that aren't in line.
 * @returns {{x: number, z: number, y: number, pad?: [number, number], own: number}[]} `own`: which of its points, -1 for a bend
 */
export function routeOf({ points }) {
  const out = [];
  points.forEach((p, i) => {
    const last = out.at(-1);
    if (last) {
      const [dx, dz] = [p.x - last.x, p.z - last.z];
      const [ax, az] = [Math.abs(dx), Math.abs(dz)];
      if (!ax && !az && !p.pad) return;
      if (ax && az && ax !== az) {
        const both = Math.min(ax, az);
        const slant = [Math.sign(dx) * both, Math.sign(dz) * both];
        const straight = [dx - slant[0], dz - slant[1]];
        // The bend comes where the path turns less.
        const before = out.at(-2);
        const came = before ? [last.x - before.x, last.z - before.z] : null;
        const first = came && turnBetween(came, slant) < turnBetween(came, straight) ? slant : straight;
        // It climbs on the longer of the two.
        const longer = Math.hypot(...first) >= Math.hypot(dx - first[0], dz - first[1]);
        out.push({ x: last.x + first[0], z: last.z + first[1], y: longer ? p.y : last.y, own: -1 });
      }
    }
    out.push({ ...p, own: i });
  });
  return out;
}

/** Half a path's width, across a run in a direction. Slanted runs are as wide as the grid allows, never too narrow to walk. */
export const halfWidth = (width, slanted) => (slanted ? Math.max(2, Math.round(width * HALF)) * HALF : width / 2);

/**
 * The parts of the ground a path covers. Each is `{owner, style, dir, kind, box, holds(x, z), y(x, z)}`; climbing ones also have
 * `climb`: where it starts and how it is divided into steps.
 * @param {Raised} raised
 * @param {number} owner its place among all the things that cover ground
 */
export function bodyOf(raised, owner) {
  const { width, points } = raised;
  const style = { edge: raised.edge, rail: raised.rail, paving: raised.paving };
  const out = [];
  if (!points.length) return { regions: out, ends: [], stretches: [] };
  const flat = (y, box, holds, dir = null) => out.push({ owner, style, dir, kind: "flat", box, holds, y: () => y, top: y });
  const pad = (p, [w, d]) => flat(p.y, { x0: p.x - w / 2, z0: p.z - d / 2, x1: p.x + w / 2, z1: p.z + d / 2 }, (x, z) => Math.abs(x - p.x) < w / 2 && Math.abs(z - p.z) < d / 2);

  const route = routeOf(raised);
  for (const p of route) if (p.pad) pad(p, p.pad);
  if (route.length === 1) {
    if (!route[0].pad) pad(route[0], [width, width]);
    return { regions: out, ends: [], stretches: [] };
  }

  const odd = width % 2;
  const runs = [];
  for (let i = 0; i + 1 < route.length; i++) {
    const [a, b] = [route[i], route[i + 1]];
    const long = Math.hypot(b.x - a.x, b.z - a.z);
    if (long < 0.1) continue;
    const [ux, uz] = [(b.x - a.x) / long, (b.z - a.z) / long];
    const slanted = Math.abs(ux * uz) > 0.1;
    runs.push({ a, b, long, ux, uz, half: halfWidth(width, slanted), unit: slanted ? HALF : 1, cap: odd ? (slanted ? HALF : 0.5) : 0 });
  }
  /** How two runs meet: the line from the inner to the outer corner, through the point; and how far along each it reaches. */
  const mitre = (one, two) => {
    const cross = one.ux * two.uz - one.uz * two.ux;
    if (Math.abs(cross) < 0.01) return { mx: -one.uz * one.half, mz: one.ux * one.half, one: 0, two: 0 };
    // The point that is as far out as both edges.
    const [ax, az, bx, bz] = [-one.uz, one.ux, -two.uz, two.ux];
    const det = ax * bz - az * bx;
    const [mx, mz] = [(one.half * bz - two.half * az) / det, (ax * two.half - bx * one.half) / det];
    return { mx, mz, one: Math.abs(mx * one.ux + mz * one.uz), two: Math.abs(mx * two.ux + mz * two.uz) };
  };
  /** How far a platform reaches from its middle, along a run. */
  const reach = (p, run) => (!p.pad ? 0 : run.unit === 1 ? Math.abs(run.ux) * (p.pad[0] / 2) + Math.abs(run.uz) * (p.pad[1] / 2) : ((p.pad[0] + p.pad[1]) / 2) * HALF);

  const stretches = [];
  runs.forEach((run, i) => {
    const [before, after] = [runs[i - 1], runs[i + 1]];
    const [from, to] = [before && mitre(before, run), after && mitre(run, after)];
    const { a, b, ux, uz, long, half } = run;
    const along = (x, z) => (x - a.x) * ux + (z - a.z) * uz;
    const inside = (x, z) => {
      if (Math.abs((x - a.x) * -uz + (z - a.z) * ux) >= half) return false;
      if (from) {
        if ((from.mx * (z - a.z) - from.mz * (x - a.x)) * (from.mx * uz - from.mz * ux) < 0) return false;
      } else if (along(x, z) <= -run.cap) return false;
      if (to) {
        if ((to.mx * (z - b.z) - to.mz * (x - b.x)) * (to.mx * uz - to.mz * ux) > 0) return false;
      } else if (along(x, z) >= long + run.cap) return false;
      return true;
    };
    const edge = half + 1;
    const box = { x0: Math.min(a.x, b.x) - edge, z0: Math.min(a.z, b.z) - edge, x1: Math.max(a.x, b.x) + edge, z1: Math.max(a.z, b.z) + edge };
    if (Math.abs(a.y - b.y) < 0.011) {
      flat(a.y, box, inside, [ux, uz]);
      return;
    }
    // It climbs between the corners and platforms at both ends, where it's level.
    const first = Math.max(from?.two ?? 0, from ? (run.unit === 1 && !from.two ? run.cap : 0) : run.cap, reach(a, run));
    const last = long - Math.max(to?.one ?? 0, to ? (run.unit === 1 && !to.one ? run.cap : 0) : run.cap, reach(b, run));
    const room = last - first;
    const rise = b.y - a.y;
    const steep = raised.steep ?? (raised.climb === "stairs" ? STEEP.stairs : null);
    let [t0, t1] = [first, last];
    if (steep && room > 0) {
      const need = Math.max(1, Math.ceil(Math.abs(rise) / steep / run.unit - 1e-6)) * run.unit;
      if (need < room - 1e-6) {
        t0 = first + Math.floor((room - need) / 2 / run.unit + 1e-6) * run.unit;
        t1 = t0 + need;
      }
    }
    const own = [a.own, b.own];
    if (room < run.unit - 1e-6) {
      // No room: a wall across the way. `problems` says so.
      const middle = long / 2;
      stretches.push({ from: own, rise, long: 0, steep: Infinity, x: a.x + ux * middle, z: a.z + uz * middle });
      flat(a.y, box, (x, z) => inside(x, z) && along(x, z) < middle, [ux, uz]);
      flat(b.y, box, (x, z) => inside(x, z) && along(x, z) >= middle, [ux, uz]);
      return;
    }
    stretches.push({ from: own, rise, long: t1 - t0, steep: Math.abs(rise) / (t1 - t0), x: a.x + ux * ((t0 + t1) / 2), z: a.z + uz * ((t0 + t1) / 2) });
    flat(a.y, box, (x, z) => inside(x, z) && along(x, z) < t0, [ux, uz]);
    out.push(climbing({ owner, style, box }, raised.climb, { x: a.x, z: a.z, ux, uz, t0, t1, y0: a.y, y1: b.y, unit: run.unit }, inside));
    flat(b.y, box, (x, z) => inside(x, z) && along(x, z) >= t1, [ux, uz]);
  });

  const ends = [];
  const [head, tail] = [runs[0], runs.at(-1)];
  if (head) {
    const endOf = (which, p, run, way) => {
      let [ux, uz] = [run.ux * way, run.uz * way];
      let { half, unit, cap } = run;
      if (p.pad) {
        // Stairs leave a platform square to its side.
        if (unit !== 1) [ux, uz, half, unit] = [Math.sign(ux), 0, width / 2, 1];
        cap = Math.abs(ux) * (p.pad[0] / 2) + Math.abs(uz) * (p.pad[1] / 2);
      }
      ends.push({ which, owner, style, ...raised[which], steepest: raised.steep, x: p.x, z: p.z, y: p.y, ux, uz, half, unit, cap });
    };
    endOf("start", head.a, head, -1);
    endOf("end", tail.b, tail, 1);
  }
  return { regions: out, ends, stretches };
}

/** A region that climbs from `y0` at `t0` to `y1` at `t1` along (ux, uz), measured from (x, z). */
export function climbing(base, kind, climb, inside) {
  const { x: ox, z: oz, ux, uz, t0, t1, y0, y1, unit } = climb;
  const slope = (y1 - y0) / (t1 - t0);
  const along = (x, z) => (x - ox) * ux + (z - oz) * uz;
  // About a quarter of a unit a step, and one of them always in the middle of a grid line: the game reads heights there.
  const steps = Math.max(1, Math.ceil((Math.abs(slope) * unit) / 0.29));
  return {
    ...base, kind, along, dir: [ux, uz], climb: { ...climb, slope, tread: unit / steps, riser: (Math.abs(slope) * unit) / steps },
    holds: (x, z) => {
      const t = along(x, z);
      return t >= t0 && t < t1 && inside(x, z);
    },
    y: (x, z) => y0 + slope * (clamp(along(x, z), t0, t1) - t0),
    top: Math.max(y0, y1),
  };
}

/** How high the steps of a stair are at a point: whole steps, unlike `y`. */
export function stepHeight({ climb }, x, z) {
  const { x: ox, z: oz, ux, uz, t0, t1, y0, slope, tread } = climb;
  const t = clamp((x - ox) * ux + (z - oz) * uz, t0, t1) - t0;
  return y0 + slope * Math.round(t / tread) * tread;
}

/**
 * What an end of a path adds: the stairs or ramp down (or up) to the ground there.
 * @param {(x: number, z: number) => number | null} ground the ground without it, `null` beyond the map
 * @returns {{region: object | null, foot: object}} `foot`: where it arrives and what is there
 */
export function endRegion(end, ground) {
  const { x, z, ux, uz, half, unit, cap, y, kind } = end;
  const at = (t) => {
    let [sum, n] = [0, 0];
    for (const side of [-0.6, 0, 0.6]) {
      const h = ground(x + ux * t - uz * half * side, z + uz * t + ux * half * side);
      if (h !== null) [sum, n] = [sum + h, n + 1];
    }
    return n ? sum / n : null;
  };
  const place = (t) => ({ x: x + ux * t, z: z + uz * t, ux, uz });
  if (kind === "wall" || kind === "join") {
    const there = at(cap + 0.3);
    return { region: null, foot: { ...place(cap + 0.5), y, there, steep: 0, long: 0 } };
  }
  const steep = kind === "stairs" ? end.steepest ?? STEEP.stairs : Math.min(end.steepest ?? STEEP.ramp, 1);
  let long = 0;
  let low = null;
  if (end.length) {
    long = Math.max(1, Math.round(end.length / unit)) * unit;
    low = at(cap + long + 0.25 * unit);
  } else {
    for (let k = 1; k <= 96; k++) {
      const h = at(cap + k * unit + 0.25 * unit);
      if (h === null) break;
      [long, low] = [k * unit, h];
      if (Math.abs(y - h) <= steep * long + 0.02) break;
    }
  }
  if (low === null) return { region: null, foot: { ...place(cap + 0.5), y, there: null, steep: 0, long: 0 } };
  low = round(low);
  const foot = { ...place(cap + long + 0.5 * unit), y: low, there: low, steep: Math.abs(y - low) / long, long };
  if (Math.abs(y - low) < 0.06 && !end.length) return { region: null, foot: { ...place(cap + 0.5), y, there: low, steep: 0, long: 0 } };
  const edge = half + 1;
  const far = place(cap + long);
  const box = { x0: Math.min(x, far.x) - edge, z0: Math.min(z, far.z) - edge, x1: Math.max(x, far.x) + edge, z1: Math.max(z, far.z) + edge };
  const inside = (px, pz) => Math.abs((px - x) * -uz + (pz - z) * ux) < half;
  return { region: climbing({ owner: end.owner, style: end.style, box }, kind, { x, z, ux, uz, t0: cap, t1: cap + long, y0: y, y1: low, unit }, inside), foot };
}

// ---------------------------------------------------------------- changing them

/** The cells a path or ramp changes, as a Dirty. */
export function coveredBox(map, id) {
  const box = surfaceOf(map).boxes.get(id);
  if (!box) return null;
  const a = area(map);
  const [x0, z0, x1, z1] = [clamp(box.x0, a.x0, a.x1), clamp(box.z0, a.z0, a.z1), clamp(box.x1, a.x0, a.x1), clamp(box.z1, a.z0, a.z1)];
  return x1 > x0 && z1 > z0 ? dirty(x0, z0, x1, z1, "raised") : null;
}

/** Runs a change of a list and returns where the ground looks different: what the thing covered before, and after. */
export function changeCovered(map, id, change) {
  const before = coveredBox(map, id);
  change();
  dirty(0, 0, 0, 0, "raised"); // whatever was worked out from the old one no longer holds
  const after = coveredBox(map, id);
  return mergeDirty(before, after) ?? dirty(map.grid.min[0], map.grid.min[1], map.grid.min[0], map.grid.min[1], "raised");
}

/**
 * Adds a raised path. Heights: `level` for all of it, or `height` above the ground at its first point (1.5 if neither is
 * given); or each point says its own `y`.
 * @param {Partial<Raised> & {points: (RaisedPoint | [number, number, number?])[], level?: number, height?: number}} fields
 * @returns {{raised: Raised, dirty: Dirty}}
 */
export function addRaised(map, { level, height = 1.5, ...fields }) {
  const [first] = fields.points;
  const [fx, fz] = snapRaised(clamp(Math.round(fields.width ?? FIELDS.width), 1, MAX_WIDTH), ...(Array.isArray(first) ? first : [first.x, first.z]));
  const y = level ?? round(groundHeight(map, fx, fz) + height);
  const points = fields.points.map((p) => (Array.isArray(p) ? { x: p[0], z: p[1], y: p[2] ?? y } : { ...p, y: p.y ?? y }));
  const raised = tidyRaised({ ...fields, points, id: freshId(map.raised, "r") });
  return { raised, dirty: changeCovered(map, raised.id, () => map.raised.push(raised)) };
}

/** Changes any of a raised path's fields. `start` and `end` may say only what's new. @returns {Dirty | null} */
export function updateRaised(map, id, fields) {
  const at = map.raised.findIndex((r) => r.id === id);
  if (at < 0) return null;
  const old = map.raised[at];
  const next = tidyRaised({ ...old, ...fields, id, start: { ...old.start, ...fields.start }, end: { ...old.end, ...fields.end } });
  if (JSON.stringify(old) === JSON.stringify(next)) return null;
  return changeCovered(map, id, () => (map.raised[at] = next));
}

/** @returns {Dirty | null} */
export function removeRaised(map, id) {
  if (!map.raised.some((r) => r.id === id)) return null;
  return changeCovered(map, id, () => (map.raised = map.raised.filter((r) => r.id !== id)));
}

/** The raised path or ramp at a place: `{list: "raised" | "ramps", id}` or `null`. */
export function raisedAt(map, x, z) {
  const thing = surfaceOf(map).thingAt(x, z);
  return thing ? { list: thing.list, id: thing.id } : null;
}

/**
 * Where a path of some width joins another one if it begins or ends at a place: the nearest level spot on the other's middle line. The
 * place needn't lie on the other path: it's enough that the new one, as wide as it is, would reach into it.
 * @param {number} [width] of the new path
 * @param {string} [skip] a path that doesn't count: the new one itself, if it's on the map already
 * @returns {null | {x: number, z: number, y: number, on: {list: "raised", id: string}}} `null`: there is none
 */
export function joinAt(map, x, z, width = 1, skip = null) {
  const surface = surfaceOf(map);
  if (surface.plain) return null;
  // The path right here, or else the nearest one under the new one's end.
  let [best, on] = [Infinity, null];
  const half = width / 2;
  for (let j = -half + 0.25; j < half; j += 0.25) {
    for (let i = -half + 0.25; i < half; i += 0.25) {
      const far = Math.hypot(i, j);
      if (far >= best || far >= half) continue;
      const thing = surface.thingAt(x + i, z + j);
      if (thing?.list === "raised" && thing.id !== skip) [best, on] = [far, thing];
    }
  }
  const here = surface.thingAt(x, z);
  if (here?.list === "raised" && here.id !== skip) on = here;
  if (!on) return null;

  let place = null;
  const offer = (px, pz, y, more = 0) => {
    const far = Math.hypot(px - x, pz - z) + more;
    if (!place || far < place.far) place = { x: px, z: pz, y, far };
  };
  const route = routeOf(on.record);
  route.forEach((a, i) => {
    // On a platform every place will do.
    if (a.pad && Math.abs(x - a.x) < a.pad[0] / 2 && Math.abs(z - a.z) < a.pad[1] / 2) offer(x, z, a.y, -1);
    offer(a.x, a.z, a.y);
    const b = route[i + 1];
    if (!b || Math.abs(a.y - b.y) > 0.011) return;
    const [dx, dz] = [b.x - a.x, b.z - a.z];
    const t = clamp(((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz || 1), 0, 1);
    offer(a.x + dx * t, a.z + dz * t, a.y);
  });
  return { x: round(place.x), z: round(place.z), y: place.y, on: { list: on.list, id: on.id } };
}

/** The ground a raised path or ramp covers, as a shape: below 0 inside. For clearing what's in the way, or showing it. */
export const raisedShape = (map, id) => {
  const surface = surfaceOf(map);
  return (x, z) => (surface.thingAt(x, z)?.id === id ? -1 : 1);
};

/**
 * What a tool may want to say about a path: where it climbs, how steeply, and where its ends arrive.
 * @returns {null | {climbs: {rise: number, long: number, steep: number, x: number, z: number}[],
 *   start: null | {x: number, z: number, y: number, there: number | null, steep: number, long: number}, end: null | object}}
 */
export function raisedInfo(map, id) {
  const info = surfaceOf(map).infos.get(id);
  return info ? { climbs: info.stretches, start: info.feet.start ?? null, end: info.feet.end ?? null } : null;
}
