/**
 * The ground as it is seen and walked on: the map's own layers with its ramps and raised paths laid over them.
 *
 *     const surface = surfaceOf(map);
 *     surface.heights            // four corners per cell, like map.heights; the same array if nothing lies on the map
 *     surface.thingAt(x, z)      // the raised path or stone ramp there
 *
 * The map's own layers never change through a path or ramp, so those can be moved and taken away again. Everything that draws
 * the map, stands things on it or walks on it asks here; brushes change `map.heights` itself.
 *
 * **Cells.** A built path covers whole cells, or half of one: at 45 degrees its edge runs from corner to corner. Such a
 * **cut** cell has two halves with heights of their own ({@link Surface#cuts}).
 *
 * **Edges.** Where a path is higher or lower than what is beside it stands masonry. The same goes for the map's own cliffs
 * where they are painted with a built rock. {@link Surface#edges} lists those edges, piece by piece, for `masonry.js`.
 *
 * It is worked out anew when the ground, the paint or the paths change (every change makes a `Dirty`, see `dirty.js`). That takes a few milliseconds for a
 * whole map, so while somebody raises the ground, only what lies there is: the rest is taken over from the surface before. What comes out is always the same
 * as if all of it had been worked out. To be sure of that, a surface keeps the map's layers as they were and looks for itself what has changed in them.
 */

import { changes } from "./dirty.js";
import { CORNERS, SUB, area } from "./model.js";
import { layRoads } from "./drawnroads.js";
import { bodyOf, cliffKind, endRegion } from "./raised.js";
import { climbsOf } from "./drawnclimbs.js";
import { NOTHING, applyRamps, asRaised, joined } from "./ramps.js";

/** Heights closer than this are the same. */
const SAME = 0.02;
/** Which two corners a side has, walking with its cell on the left: south, east, north, west (as `SIDES` in `terrain.js`). */
const ENDS = [[2, 3], [3, 1], [1, 0], [0, 2]];
const OUT = [[0, 1], [1, 0], [0, -1], [-1, 0]];
/** Which half of a cut cell each side belongs to: cut from north-west to south-east, or the other way. */
const HALF_OF = { down: [1, 0, 0, 1], up: [1, 1, 0, 0] };
/** The corners of each half. The first two are the ends of the cut, walking with this half on the left. */
const HALF_CORNERS = { down: [[0, 3, 1], [3, 0, 2]], up: [[2, 1, 0], [1, 2, 3]] };
/** Masonry looks at the ground so many cells around it, and the map's own built cliffs, which are made straight, at more. */
const BESIDE = 2;
const AROUND = 4;
/** The middles of a cell's four quarters: north, east, south, west. */
const QUARTERS = [[0.5, 1 / 6], [5 / 6, 0.5], [0.5, 5 / 6], [1 / 6, 0.5]];

/**
 * @typedef {object} Edge a piece of masonry, one cell long at most. Walking from a to b, the higher ground is on the left
 * @property {number} x the higher cell
 * @property {number} z
 * @property {number} ax
 * @property {number} az
 * @property {number} bx
 * @property {number} bz
 * @property {[number, number]} out towards the lower side
 * @property {number} ta height of the higher ground at a
 * @property {number} tb
 * @property {number} la height of the lower ground
 * @property {number} lb
 * @property {string} rock what it is made of
 * @property {string} rail
 * @property {object | null} region the path on top, if it is one
 * @property {object | null} lower the path below, if it is one
 * @property {boolean} across it crosses the way: people step over it if it is low
 */

const known = new WeakMap();
const bare = new WeakMap();
const climbed = new WeakMap();

/** The surface of a map as it is now. @returns {Surface} */
export function surfaceOf(map) {
  const had = known.get(map);
  const layers = had && had.surface.base === map.heights && had.surface.basePaint === map.paint && had.roads === map.roads;
  if (layers && had.any === changes.any) return had.surface;
  const climbs = climbsOf(map);
  if (layers && had.count === changes.count && had.climbs === climbs) {
    had.any = changes.any;
    return had.surface;
  }
  const paths = map.terrain && map.roads?.length;
  const land = climbs.length ? climbedSurfaceOf(map, climbs) : bareSurfaceOf(map);
  const surface = paths ? land.withPaths() : land;
  known.set(map, { surface, climbs, roads: map.roads, count: changes.count, any: changes.any });
  return surface;
}

/** The surface without drawn paths: what their stairs, ramps and bridges are worked out from. @returns {Surface} */
export function bareSurfaceOf(map) {
  const had = bare.get(map);
  if (had && had.land === changes.land && had.base === map.heights && had.basePaint === map.paint) return had;
  const next = new Surface(map, null, had);
  bare.set(map, next);
  return next;
}

/** The same with the stairs and ramps of drawn paths. It stays while the paths are drawn on, and only those are laid over it anew. */
function climbedSurfaceOf(map, climbs) {
  const had = climbed.get(map);
  if (had && had.sign === climbs.sign && had.land === changes.land && had.base === map.heights && had.basePaint === map.paint) return had.surface;
  const surface = new Surface(map, climbs, had?.surface);
  climbed.set(map, { surface, sign: climbs.sign, land: changes.land, base: map.heights, basePaint: map.paint });
  return surface;
}

/** Forgets what was worked out: for whoever changes a map's layers without the operations of `edit.js`. */
export function forgetSurface(map) {
  known.delete(map);
  bare.delete(map);
  climbed.delete(map);
}

/** A layer with every four bytes of it as one number: lists of one kind are compared a lot faster than now these, now those. `null` if that can't be done. */
const inFours = (list) => (list.byteOffset % 4 === 0 && list.byteLength % 4 === 0 ? new Uint32Array(list.buffer, list.byteOffset, list.byteLength / 4) : null);

/**
 * The box around the cells in which two layers of a map differ.
 * @param {number} per how many numbers a cell has in a row @param {number} rows and in how many rows
 */
export function changedCells(a, one, two, per, rows = 1) {
  if (one === two) return NOTHING;
  const [p, q] = [inFours(one), inFours(two)];
  if (p && q) {
    if (nextOther(p, q, 0) === p.length) return NOTHING;
    const four = (per * one.BYTES_PER_ELEMENT) / 4;
    if (four >= 1) [one, two, per] = [p, q, four];
  }
  const wide = a.w * per;
  let [first, last, top, low] = [wide, -1, -1, -1];
  for (let j = 0, at = 0; j < a.d * rows; j++, at += wide) {
    let k = 0;
    while (k < wide && one[at + k] === two[at + k]) k++;
    if (k === wide) continue;
    if (top < 0) top = j;
    low = j;
    if (k < first) first = k;
    for (k = wide - 1; k > last && one[at + k] === two[at + k]; k--);
    if (k > last) last = k;
  }
  return low < 0 ? NOTHING : { x0: a.x0 + Math.floor(first / per), z0: a.z0 + Math.floor(top / rows), x1: a.x0 + Math.floor(last / per) + 1, z1: a.z0 + Math.floor(low / rows) + 1 };
}

/** The next place from `k` on where two lists differ, or their end. */
function nextOther(one, two, k) {
  const n = one.length;
  while (k < n && one[k] === two[k]) k++;
  return k;
}

/** Whether two boxes lie nearer to each other than `reach`. */
export const meet = (one, two, reach = 0) => one.x0 - reach < two.x1 && two.x0 < one.x1 + reach && one.z0 - reach < two.z1 && two.z0 < one.z1 + reach;

/** What a cell's look depends on besides its heights, as something to compare: what lies on it, or on its halves. */
function lookOf(surface, i) {
  if (!surface.owner) return "";
  const cut = surface.cuts.get(i);
  if (cut) return `${cut.down}/${cut.halves.map(({ region, h }) => `${region?.look ?? ""}${h}`).join("/")}`;
  const own = surface.owner[i];
  return own ? surface.regions[own - 1].look : "";
}

/** Whether a cell, by its number, has water or lies beside some: its shore may reach so far. */
export function besideWater({ wet }, { w, d }, i) {
  if (wet[i]) return true;
  const [x, z] = [i % w, Math.floor(i / w)];
  for (let j = Math.max(0, z - 1); j <= Math.min(d - 1, z + 1); j++) for (let k = Math.max(0, x - 1); k <= Math.min(w - 1, x + 1); k++) if (wet[j * w + k]) return true;
  return false;
}

/**
 * The cells in which two surfaces of one map differ, for drawing only those anew.
 * @param {import("./dirty.js").Dirty | null} [known] what an edit says it changed: that is drawn anew as it is, and left out here
 * @returns {null | {cells: Uint8Array, shape: boolean, paint: boolean, x0: number, z0: number, x1: number, z1: number}} the sum of what changed per
 *   cell, 1: its shape or paving, 2: what is painted there, 4: how deep the water is, or how high its shore. `null` if nothing differs
 */
export function differences(before, now, known) {
  const a = now.area;
  const n = a.w * a.d;
  const cells = new Uint8Array(n);
  const [h, g] = [before.heights, now.heights];
  const [p, q] = [before.paint, now.paint];
  const out = { cells, shape: false, paint: false, x0: Infinity, z0: Infinity, x1: -Infinity, z1: -Infinity };
  const laid = before.owner !== now.owner || before.cuts !== now.cuts;
  const shaped = h !== g || laid;
  const [hh, gg] = [inFours(h), inFours(g)];
  for (let i = 0, k = 0; shaped && i < n; i++, k += 4) {
    if (!laid && hh && gg) {
      i = nextOther(hh, gg, k) >> 2;
      if (i >= n) break;
      k = i * 4;
    }
    const same = h[k] === g[k] && h[k + 1] === g[k + 1] && h[k + 2] === g[k + 2] && h[k + 3] === g[k + 3];
    if (same && (!laid || (!before.owner?.[i] && !now.owner?.[i] && !before.cuts.size && !now.cuts.size) || lookOf(before, i) === lookOf(now, i))) continue;
    cells[i] = 1;
  }
  if (before.ground !== now.ground) {
    // Under water and at its shore the picture depends on how deep it is.
    const [e, f] = [before.ground, now.ground];
    const [ee, ff] = [inFours(e), inFours(f)];
    for (let i = 0, k = 0; i < n; i++, k += 4) {
      if (ee && ff) {
        i = nextOther(ee, ff, k) >> 2;
        if (i >= n) break;
        k = i * 4;
      }
      if ((e[k] === f[k] && e[k + 1] === f[k + 1] && e[k + 2] === f[k + 2] && e[k + 3] === f[k + 3]) || !besideWater(now.map, a, i)) continue;
      cells[i] |= 4;
      out.paint = true;
    }
  }
  if (p !== q) {
    const width = a.w * SUB;
    const same = before.grounds.length === now.grounds.length && before.grounds.every((id, i) => id === now.grounds[i]);
    const [r, s] = same ? [inFours(p), inFours(q)] : [null, null];
    // For each number of the one what it is in the other, so that this long loop only compares numbers.
    const other = Uint16Array.from(before.grounds, (id) => (same ? 0 : now.grounds.indexOf(id) & 0xffff));
    if (same) before.grounds.forEach((_, i) => (other[i] = i));
    for (let k = 0, n = p.length; k < n; k++) {
      if (r && s && !(k & 3)) {
        k = nextOther(r, s, k >> 2) * 4;
        if (k >= n) break;
      }
      if (other[p[k]] === q[k]) continue;
      if (before.grounds[p[k]] === now.grounds[q[k]]) continue;
      cells[(Math.floor(k / width) >> 2) * a.w + ((k % width) >> 2)] |= 2;
      out.paint = true;
    }
  }
  // A ramp's shade and the stones beside it depend on all of it: where it is, how long and how wide.
  for (const [list, other] of [[before.trails, now.trails], [now.trails, before.trails]]) {
    for (const trail of list) {
      if (other.some(({ look }) => look === trail.look)) continue;
      const { x, z, ux, uz, long, half } = trail;
      const reach = half + 1;
      const [ex, ez] = [x + ux * long, z + uz * long];
      for (let j = Math.max(0, Math.floor(Math.min(z, ez) - reach) - a.z0); j < Math.min(a.d, Math.ceil(Math.max(z, ez) + reach) - a.z0); j++) {
        for (let i = Math.max(0, Math.floor(Math.min(x, ex) - reach) - a.x0); i < Math.min(a.w, Math.ceil(Math.max(x, ex) + reach) - a.x0); i++) {
          const [px, pz] = [i + a.x0 + 0.5 - x, j + a.z0 + 0.5 - z];
          const t = px * ux + pz * uz;
          if (t > -1.5 && t < long + 1.5 && Math.abs(px * -uz + pz * ux) < reach + 0.5) cells[j * a.w + i] |= 1;
        }
      }
    }
  }
  for (let i = 0; i < n; i++) {
    if (!cells[i]) continue;
    const [x, z] = [a.x0 + (i % a.w), a.z0 + Math.floor(i / a.w)];
    if (known && x >= known.x0 && x < known.x1 && z >= known.z0 && z < known.z1) {
      cells[i] &= (known.paint ? 1 : 7) & (known.heights ? 6 : 7);
      if (!cells[i]) continue;
    }
    if (cells[i] & 5) out.shape = true;
    if (x < out.x0) out.x0 = x;
    if (x >= out.x1) out.x1 = x + 1;
    if (z < out.z0) out.z0 = z;
    out.z1 = z + 1;
  }
  return out.x1 > out.x0 ? out : null;
}

/** The height at a point (0..1) of the first or second half of a cut cell, from the heights at its corners. */
export function halfHeight(h, down, n, fx, fz) {
  if (down) return n === 0 ? h[0] + (h[1] - h[0]) * fx + (h[3] - h[1]) * fz : h[0] + (h[2] - h[0]) * fz + (h[3] - h[2]) * fx;
  return n === 0 ? h[0] + (h[1] - h[0]) * fx + (h[2] - h[0]) * fz : h[3] + (h[2] - h[3]) * (1 - fx) + (h[1] - h[3]) * (1 - fz);
}

export class Surface {
  /**
   * @param {null | object[]} climbs what drawn paths add to the map's own ramps. The paths themselves are laid over it by {@link withPaths}
   * @param {Surface} [before] the map's surface as it was, without paths: what is still the same is taken over from it
   */
  constructor(map, climbs, before) {
    this.map = map;
    this.land = changes.land;
    this.base = map.heights;
    this.basePaint = map.paint;
    this.area = area(map);
    /** The ground without masonry: the map's own heights and its earth ramps. */
    this.ground = map.heights;
    this.heights = map.heights;
    this.paint = map.paint;
    this.grounds = map.grounds;
    /** Cells that are halved: index → {down, halves: [{region, h}, {region, h}], drop}. */
    this.cuts = new Map();
    /** @type {Edge[]} */
    this.edges = [];
    /** What a tool may want to know about each path and ramp, by id. */
    this.infos = new Map();
    /** The cells each path and ramp changes, by id. */
    this.boxes = new Map();
    this.regions = [];
    this.things = [];
    /** Where masonry lies or its ends have looked at the ground. */
    this.looked = [];
    /** Which region covers a cell whole: its number + 1, 0 for the map's own ground. */
    this.owner = null;
    /** The sides of cells where masonry stands, a bit for each. */
    this.walled = null;
    /** Cells of rock ramps: beside them is rock wherever the ground drops. */
    this.rocky = null;
    /** @type {import("./ramps.js").Trail[]} painted ramps, for their shade and the stones beside them */
    this.trails = [];
    /** Cells beside a low parapet: nobody steps over it. */
    this.railed = null;
    this.kinds = map.cliffs.map(cliffKind);
    const built = this.kinds.map((k) => k.built);
    const { raised = [] } = map;
    const ramps = climbs?.length ? [...(map.ramps ?? []), ...climbs] : map.ramps ?? [];
    if (!map.terrain) return;
    if (!raised.length && !ramps.length && !(built.some(Boolean) && map.rock.some((r) => built[r]))) return;
    const { area: a } = this;
    /** What this was worked out from, for the next one to compare: brushes change the map's layers in place. */
    this.sign = JSON.stringify([a, map.cliffs, map.grounds, map.seed, map.max_step, map.edge, map.edge_depth]);
    const old = before?.sign === this.sign ? before : null;
    const box = old && [[old.own.heights, map.heights, 4], [old.own.paint, map.paint, SUB, SUB], [old.own.rock, map.rock, 1]].map((two) => changedCells(a, ...two)).reduce(joined);
    this.own = box && box.x1 <= box.x0 ? old.own : { heights: map.heights.slice(), paint: map.paint.slice(), rock: map.rock.slice() };
    if (ramps.length) applyRamps(this, ramps, old && { surface: old, box });
    this.built = built;
    for (const r of raised) this.things.push({ list: "raised", id: r.id, key: r.id, record: r, raised: r });
    // Those of a drawn path are a part of it.
    for (const r of ramps) if (r.kind === "stone") this.things.push({ list: r.by ? "roads" : "ramps", id: r.by ?? r.id, key: r.id, record: r, raised: asRaised(this, r) });
    this.thingSigns = this.things.map(({ record }) => JSON.stringify(record)).join();
    if (old && this.takeOver(old)) return;
    const n = this.area.w * this.area.d;
    this.owner = new Uint16Array(n);
    this.walled = new Uint8Array(n);
    this.cover();
    if (built.some(Boolean)) this.straighten();
    this.findEdges();
  }

  /**
   * Takes over the masonry of the surface before, if the ground has changed nowhere near any.
   * @returns {boolean} whether it did
   */
  takeOver(old) {
    const { area: a, map, built } = this;
    if (old.thingSigns !== this.thingSigns || old.things.some(({ record }, i) => record !== this.things[i].record)) return false;
    const ground = changedCells(a, old.ground === old.base ? old.own.heights : old.ground, this.ground, 4);
    const box = joined(ground, changedCells(a, old.own.rock, map.rock, 1));
    if (box.x1 > box.x0) {
      if (old.looked.some((one) => meet(one, box, BESIDE))) return false;
      if (built.some(Boolean)) {
        for (let z = Math.max(a.z0, box.z0 - AROUND); z < Math.min(a.z1, box.z1 + AROUND); z++) {
          for (let x = Math.max(a.x0, box.x0 - AROUND); x < Math.min(a.x1, box.x1 + AROUND); x++) {
            const i = (z - a.z0) * a.w + x - a.x0;
            if (built[map.rock[i]] || built[old.own.rock[i]]) return false;
          }
        }
      }
    }
    for (const key of ["owner", "walled", "railed", "cuts", "edges", "regions", "things", "looked"]) this[key] = old[key];
    for (const { key } of old.things) {
      this.infos.set(key, old.infos.get(key));
      this.boxes.set(key, old.boxes.get(key));
    }
    if (ground.x1 <= ground.x0) {
      // The same lists again, so that whoever compares the two sees it at once.
      if (old.ground !== old.base) this.ground = old.ground;
      this.heights = old.heights;
      return true;
    }
    this.heights = old.heights.slice();
    for (let z = ground.z0; z < ground.z1; z++) {
      const [first, last] = [ground.x0, ground.x1].map((x) => ((z - a.z0) * a.w + x - a.x0) * 4);
      this.heights.set(this.ground.subarray(first, last), first);
    }
    return true;
  }

  /** The same with the map's drawn paths, where those only change what is painted. */
  withPaths() {
    const next = Object.assign(Object.create(Surface.prototype), this);
    next.paint = this.paint.slice();
    next.grounds = [...this.grounds];
    next.boxes = new Map(this.boxes);
    layRoads(next, this.map.roads);
    return next;
  }

  /** Whether there is nothing but the map's own ground. */
  get plain() {
    return !this.owner;
  }

  index(x, z) {
    const { x0, z0, w, d } = this.area;
    const [i, j] = [x - x0, z - z0];
    return i >= 0 && j >= 0 && i < w && j < d ? j * w + i : -1;
  }

  /** The region at a point, or `null`. */
  regionAt(x, z) {
    if (!this.owner) return null;
    const [cx, cz] = [Math.floor(x), Math.floor(z)];
    const i = this.index(cx, cz);
    if (i < 0) return null;
    if (this.owner[i]) return this.regions[this.owner[i] - 1];
    return this.halfAt(i, x - cx, z - cz)?.region ?? null;
  }

  /** The raised path or stone ramp at a point: `{list, id, record}`, or `null`. For stairs that a drawn path makes, `list` and `id` are that path's. */
  thingAt(x, z) {
    const region = this.regionAt(x, z);
    return region ? this.things[region.owner] : null;
  }

  /** The half of a cut cell that a point (0..1) lies in. */
  halfAt(i, fx, fz) {
    const cut = this.cuts.get(i);
    if (!cut) return null;
    return cut.halves[cut.down ? (fx > fz ? 0 : 1) : fx + fz < 1 ? 0 : 1];
  }

  /** The height at a point of a cell, blended between its corners; a cut one has two flat or leaning halves. */
  heightIn(i, fx, fz) {
    const half = this.cuts.size ? this.halfAt(i, fx, fz) : null;
    if (half) {
      const { down, halves } = this.cuts.get(i);
      return halfHeight(half.h, down, halves.indexOf(half), fx, fz);
    }
    const h = this.heights;
    const c = i * 4;
    const north = h[c] + (h[c + 1] - h[c]) * fx;
    const south = h[c + 2] + (h[c + 3] - h[c + 2]) * fx;
    return north + (south - north) * fz;
  }

  /** The height of the ground at a point as if no raised path or stone ramp lay on it. */
  ownHeight(x, z) {
    const [cx, cz] = [Math.floor(x), Math.floor(z)];
    const i = this.index(cx, cz) * 4;
    if (i < 0) return 0;
    const h = this.ground;
    const north = h[i] + (h[i + 1] - h[i]) * (x - cx);
    const south = h[i + 2] + (h[i + 3] - h[i + 2]) * (x - cx);
    return north + (south - north) * (z - cz);
  }

  // -------------------------------------------------------------- which path lies where

  cover() {
    const { area: a, ground, things } = this;
    const quarters = new Uint16Array(a.w * a.d * 4);
    const claim = (region) => {
      const number = this.regions.push(region);
      const { climb } = region;
      region.look = `${Object.values(region.style)} ${region.kind} ${region.dir} ${climb ? Object.values(climb) : region.top}`;
      const { box } = region;
      const [x0, x1] = [Math.max(a.x0, Math.floor(box.x0)), Math.min(a.x1, Math.ceil(box.x1))];
      const [z0, z1] = [Math.max(a.z0, Math.floor(box.z0)), Math.min(a.z1, Math.ceil(box.z1))];
      for (let z = z0; z < z1; z++) {
        for (let x = x0; x < x1; x++) {
          const i = ((z - a.z0) * a.w + x - a.x0) * 4;
          for (let q = 0; q < 4; q++) {
            const [px, pz] = [x + QUARTERS[q][0], z + QUARTERS[q][1]];
            if (!region.holds(px, pz)) continue;
            // Where paths cross, the higher one is on top.
            const there = quarters[i + q];
            if (!there || region.y(px, pz) > this.regions[there - 1].y(px, pz) + 1e-3) quarters[i + q] = number;
          }
        }
      }
    };
    const ends = [];
    things.forEach((thing, n) => {
      const { regions, ends: open, stretches } = bodyOf(thing.raised, n);
      regions.forEach(claim);
      this.looked.push(...regions.map(({ box }) => box));
      this.infos.set(thing.key, { stretches: stretches ?? [], feet: {} });
      ends.push(...open);
    });
    /** The height at a point as far as it is known: what is laid, or the ground. */
    let far = NOTHING;
    const at = (x, z) => {
      const [cx, cz] = [Math.floor(x), Math.floor(z)];
      const i = this.index(cx, cz);
      if (i < 0) return null;
      far = joined(far, { x0: cx, z0: cz, x1: cx + 1, z1: cz + 1 });
      const [fx, fz] = [x - cx, z - cz];
      const there = quarters[i * 4 + (fz < fx ? (fz < 1 - fx ? 0 : 1) : fz < 1 - fx ? 3 : 2)];
      if (there) return this.regions[there - 1].y(x, z);
      const h = ground.subarray(i * 4, i * 4 + 4);
      const north = h[0] + (h[1] - h[0]) * fx;
      return north + (h[2] + (h[3] - h[2]) * fx - north) * fz;
    };
    for (const end of ends) {
      far = NOTHING;
      const { region, foot } = endRegion(end, at);
      this.looked.push(far);
      if (region) {
        claim(region);
        this.looked.push(region.box);
      }
      this.infos.get(things[end.owner].key).feet[end.which] = foot;
    }

    // ---- quarters into cells and halves
    const { regions, cuts, owner } = this;
    this.heights = ground.slice();
    things.forEach((thing) => (thing.box = { x0: Infinity, z0: Infinity, x1: -Infinity, z1: -Infinity }));
    const mark = (region, x, z) => {
      const { box } = things[region.owner];
      if (x < box.x0) box.x0 = x;
      if (z < box.z0) box.z0 = z;
      if (x >= box.x1) box.x1 = x + 1;
      if (z >= box.z1) box.z1 = z + 1;
    };
    /** Two quarters as one, or `undefined` if they don't fit: the numbers of the regions, 0 for the ground. */
    const join = (one, two, x, z) => {
      if (one === two) return one;
      if (!one || !two) return undefined;
      const [a1, b1] = [regions[one - 1], regions[two - 1]];
      if (a1.kind === "flat" && b1.kind === "flat") return Math.abs(a1.top - b1.top) < SAME && a1.style.paving === b1.style.paving ? Math.min(one, two) : undefined;
      if (a1.owner !== b1.owner || (a1.kind !== "flat" && b1.kind !== "flat")) return undefined;
      const [flat, climb, number] = a1.kind === "flat" ? [a1, b1, two] : [b1, a1, one];
      // Climbing ground goes on level at both its ends.
      const { t0, t1, y0, y1 } = climb.climb;
      const t = climb.along(x + 0.5, z + 0.5);
      return Math.abs((t < (t0 + t1) / 2 ? y0 : y1) - flat.top) < SAME ? number : undefined;
    };
    for (let i = 0; i < owner.length; i++) {
      const [n, e, s, w] = [quarters[i * 4], quarters[i * 4 + 1], quarters[i * 4 + 2], quarters[i * 4 + 3]];
      if (!n && !e && !s && !w) continue;
      const [x, z] = [a.x0 + (i % a.w), a.z0 + Math.floor(i / a.w)];
      const [ne, sw, nw, se] = [join(n, e, x, z), join(s, w, x, z), join(n, w, x, z), join(s, e, x, z)];
      let whole = ne !== undefined && sw !== undefined ? join(ne, sw, x, z) : undefined;
      if (whole === undefined && !(ne !== undefined && sw !== undefined) && !(nw !== undefined && se !== undefined)) whole = Math.max(n, e, s, w);
      if (whole) {
        this.fill(i, x, z, regions[whole - 1], whole);
        mark(regions[whole - 1], x, z);
        continue;
      }
      const down = ne !== undefined && sw !== undefined;
      const halves = (down ? [ne, sw] : [nw, se]).map((number, k) => {
        const region = number ? regions[number - 1] : null;
        if (region) mark(region, x, z);
        const h = [NaN, NaN, NaN, NaN];
        for (const c of HALF_CORNERS[down ? "down" : "up"][k]) h[c] = region ? region.y(x + CORNERS[c][0], z + CORNERS[c][1]) : ground[i * 4 + c];
        return { region, h };
      });
      this.cut(i, down, halves);
    }
    for (const thing of things) this.boxes.set(thing.key, thing.box);
  }

  /** A cell that a path covers whole. */
  fill(i, x, z, region, number) {
    this.owner[i] = number;
    for (let c = 0; c < 4; c++) this.heights[i * 4 + c] = region.y(x + CORNERS[c][0], z + CORNERS[c][1]);
  }

  /** A cell of two halves. The game reads the higher ground along the cut, and so do the heights. */
  cut(i, down, halves) {
    const corners = HALF_CORNERS[down ? "down" : "up"];
    const [p, q] = corners[0];
    const drop = Math.max(Math.abs(halves[0].h[p] - halves[1].h[p]), Math.abs(halves[0].h[q] - halves[1].h[q]));
    this.cuts.set(i, { down, halves, drop });
    const h = this.heights;
    h[i * 4 + p] = Math.max(halves[0].h[p], halves[1].h[p]);
    h[i * 4 + q] = Math.max(halves[0].h[q], halves[1].h[q]);
    h[i * 4 + corners[0][2]] = halves[0].h[corners[0][2]];
    h[i * 4 + corners[1][2]] = halves[1].h[corners[1][2]];
  }

  /**
   * Built cliffs that run down a staircase of single cells are meant to be slanted: the low corners between them are filled
   * up to half, so the wall is straight.
   */
  straighten() {
    const { map, built, area: a, owner, cuts } = this;
    const h = this.heights;
    if (!this.regions.length) this.heights = this.ground.slice();
    const level = (i) => (Math.abs(h[i * 4] - h[i * 4 + 3]) < SAME && Math.abs(h[i * 4 + 1] - h[i * 4 + 2]) < SAME && Math.abs(h[i * 4] - h[i * 4 + 1]) < SAME ? h[i * 4] : null);
    const wall = (i) => i >= 0 && !owner[i] && !cuts.has(i) && built[map.rock[i]];
    const found = new Map();
    for (let z = a.z0 + 1; z < a.z1 - 1; z++) {
      for (let x = a.x0 + 1; x < a.x1 - 1; x++) {
        const i = this.index(x, z);
        if (owner[i] || cuts.has(i)) continue;
        const low = level(i);
        if (low === null) continue;
        // The two high neighbours, and which corner of this cell lies between them.
        for (const [dx, dz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
          const [one, two] = [this.index(x + dx, z), this.index(x, z + dz)];
          if (!wall(one) || !wall(two)) continue;
          const [top, other] = [level(one), level(two)];
          if (top === null || other === null || Math.abs(top - other) > SAME || top < low + 0.2) continue;
          const beyond = [this.index(x - dx, z), this.index(x, z - dz)].map(level);
          if (beyond.some((b) => b === null || Math.abs(b - low) > SAME)) continue;
          found.set(i, { x, z, dx, dz, top });
          break;
        }
      }
    }
    for (const [i, { x, z, dx, dz, top }] of found) {
      // One corner alone stays a corner: only a row of them is a slope.
      const near = [[dx, -dz], [-dx, dz]].some(([sx, sz]) => {
        const other = found.get(this.index(x + sx, z + sz));
        return other && other.dx === dx && other.dz === dz && Math.abs(other.top - top) < SAME;
      });
      if (!near) continue;
      const own = [0, 1, 2, 3].map((c) => h[i * 4 + c]);
      const down = dx !== dz; // the cut runs across the corner that is filled
      const filled = dz < 0 ? 0 : 1;
      const halves = [0, 1].map((k) => ({ region: null, h: k === filled ? [top, top, top, top] : own, rock: map.rock[this.index(x + dx, z)], filled: k === filled }));
      this.cut(i, down, halves);
    }
  }

  // -------------------------------------------------------------- where masonry stands

  /** What a side of a cell is like: `{region, a, b, filled}`, a and b at its two ends. Beyond the map, a drop or level ground. */
  side(x, z, side, ta, tb) {
    const i = this.index(x, z);
    if (i < 0) {
      const { map } = this;
      if (map.edge !== "drop") return { region: null, a: tb, b: ta, rock: 0 };
      return { region: null, a: Math.min(-map.edge_depth, tb - 2), b: Math.min(-map.edge_depth, ta - 2), rock: 0 };
    }
    const [p, q] = ENDS[side];
    const cut = this.cuts.get(i);
    if (cut) {
      const half = cut.halves[HALF_OF[cut.down ? "down" : "up"][side]];
      return { region: half.region, a: half.h[p], b: half.h[q], rock: half.rock ?? this.map.rock[i] };
    }
    const h = this.heights;
    return { region: this.owner[i] ? this.regions[this.owner[i] - 1] : null, a: h[i * 4 + p], b: h[i * 4 + q], rock: this.map.rock[i] };
  }

  findEdges() {
    const { area: a, owner, cuts, built, map } = this;
    const natural = built.some(Boolean);
    for (let i = 0; i < owner.length; i++) {
      const cut = cuts.get(i);
      if (!owner[i] && !cut && !(natural && built[map.rock[i]])) continue;
      const [x, z] = [a.x0 + (i % a.w), a.z0 + Math.floor(i / a.w)];
      for (let side = 0; side < 4; side++) {
        const me = this.side(x, z, side);
        const [ox, oz] = OUT[side];
        const other = this.side(x + ox, z + oz, side ^ 2, me.a, me.b);
        if (!me.region && other.region) continue; // seen from the path
        if (!me.region && !built[me.rock]) continue;
        const [p, q] = ENDS[side];
        const line = [x + CORNERS[p][0], z + CORNERS[p][1], x + CORNERS[q][0], z + CORNERS[q][1]];
        // `other` was seen from its own side, so its ends are the other way round.
        this.between(me, { ...other, a: other.b, b: other.a }, x, z, line, [ox, oz], side, [x + ox, z + oz, side ^ 2]);
      }
      if (!cut) continue;
      const name = cut.down ? "down" : "up";
      // From the higher half, or the path if they are level.
      const at = cut.halves.map(({ region, h }) => {
        const [p, q] = HALF_CORNERS[name][0];
        return h[p] + h[q] + (region ? SAME : 0);
      });
      const high = at[0] >= at[1] ? 0 : 1;
      const [p, q] = HALF_CORNERS[name][high];
      const s = high ? -Math.SQRT1_2 : Math.SQRT1_2;
      const as = (half) => ({ region: half.region, a: half.h[p], b: half.h[q], rock: half.rock ?? map.rock[i] });
      this.between(as(cut.halves[high]), as(cut.halves[1 - high]), x, z, [x + CORNERS[p][0], z + CORNERS[p][1], x + CORNERS[q][0], z + CORNERS[q][1]], cut.down ? [-s, s] : [s, s], -1, null);
    }
    this.rails();
  }

  /**
   * The masonry between two pieces of ground along a line: none, one piece, or two where they cross.
   * @param {number} side the higher cell's side, -1 for a cut
   */
  between(me, other, x, z, [ax, az, bx, bz], out, side, there) {
    const [da, db] = [me.a - other.a, me.b - other.b];
    const same = Math.abs(da) < SAME && Math.abs(db) < SAME;
    if (same && (me.region ? Boolean(other.region) : true)) return;
    const add = (high, low, cell, line, normal, ta, tb, la, lb, bit) => {
      const style = (high.region ?? low.region)?.style;
      const dir = (high.region ?? low.region)?.dir;
      this.edges.push({
        x: cell[0], z: cell[1], ax: line[0], az: line[1], bx: line[2], bz: line[3], out: normal, ta, tb, la, lb,
        rock: style?.edge ?? this.kinds[high.rock].rock, rail: high.region ? style.rail : low.region ? "none" : this.kinds[high.rock].rail, region: high.region, lower: low.region,
        across: Boolean(dir) && Math.abs(dir[0] * normal[0] + dir[1] * normal[1]) > 0.9, level: false,
      });
      if (bit >= 0 && this.index(cell[0], cell[1]) >= 0) this.walled[this.index(cell[0], cell[1])] |= 1 << bit;
    };
    const mine = (line, ta, tb, la, lb) => add(me, other, [x, z], line, out, ta, tb, la, lb, side);
    const theirs = (line, ta, tb, la, lb) => {
      if (there && (other.region || !me.region)) return; // they see it themselves
      add(other, me, there ?? [x, z], [line[2], line[3], line[0], line[1]], [-out[0], -out[1]], tb, ta, lb, la, there ? there[2] : -1);
    };
    if (same) {
      mine([ax, az, bx, bz], me.a, me.b, me.a, me.b);
      this.edges.at(-1).level = true;
      return;
    }
    if (da > -SAME && db > -SAME) mine([ax, az, bx, bz], me.a, me.b, Math.min(other.a, me.a), Math.min(other.b, me.b));
    else if (da < SAME && db < SAME) theirs([ax, az, bx, bz], other.a, other.b, Math.min(me.a, other.a), Math.min(me.b, other.b));
    else {
      const t = da / (da - db);
      const [mx, mz, my] = [ax + (bx - ax) * t, az + (bz - az) * t, me.a + (me.b - me.a) * t];
      if (da > 0) {
        mine([ax, az, mx, mz], me.a, my, other.a, my);
        theirs([mx, mz, bx, bz], my, other.b, my, me.b);
      } else {
        theirs([ax, az, mx, mz], other.a, my, me.a, my);
        mine([mx, mz, bx, bz], my, me.b, my, other.b);
      }
    }
  }

  /** Which edges carry a rail, and the cells where a low one keeps people from stepping over. */
  rails() {
    const { edges, map } = this;
    for (const edge of edges) {
      if (edge.rail === "none") continue;
      const drop = Math.max(edge.ta - edge.la, edge.tb - edge.lb);
      const climbs = edge.region ? edge.region.kind !== "flat" : Math.abs(edge.ta - edge.tb) > 0.05;
      // Nothing stands in the way where people walk on: at a foot, at a step down to another path, on level ground.
      if (edge.across && drop <= map.max_step) edge.rail = "none";
      else if (edge.lower && drop <= map.max_step) edge.rail = "none";
      else if (!climbs && drop < 0.2) edge.rail = "none";
      if (edge.rail !== "parapet" && edge.rail !== "battlements") continue;
      if (Math.min(edge.ta - edge.la, edge.tb - edge.lb) > map.max_step) continue;
      const beside = this.index(Math.floor((edge.ax + edge.bx) / 2 + edge.out[0] * 0.3), Math.floor((edge.az + edge.bz) / 2 + edge.out[1] * 0.3));
      if (beside < 0) continue;
      this.railed ??= new Uint8Array(this.owner.length);
      this.railed[beside] = 1;
    }
  }

  // -------------------------------------------------------------- paint

  /** What lies on the ground at a point: the paving of a path, or what's painted there. `null` outside the map. */
  groundAt(x, z) {
    const region = this.regionAt(x, z);
    if (region) return region.style.paving;
    const a = this.area;
    const [i, j] = [Math.floor((x - a.x0) * SUB), Math.floor((z - a.z0) * SUB)];
    return i < 0 || j < 0 || i >= a.w * SUB || j >= a.d * SUB ? null : this.grounds[this.paint[j * a.w * SUB + i]];
  }
}
